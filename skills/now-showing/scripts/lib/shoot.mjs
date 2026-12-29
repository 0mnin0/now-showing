// Films every scene of a plan, picture by picture, and can pick up where it was interrupted.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describeRenderer, launchBrowser } from './browser.mjs';
import { cardOpacity, checkCardTexts, setCard, showCard } from './cards.mjs';
import { NsError } from './errors.mjs';
import { directMove, goToStart } from './moves.mjs';
import { createGate } from './net.mjs';
import { frameName, sha256 } from './out.mjs';
import { openStage } from './stage.mjs';

const CAPTURE = 1;            // raise when the way pictures are taken changes, so old ones are not mixed in
const PREVIEW_FPS = 10;

export const formatFolder = (plan, preview = false) => join(plan.format.replace(':', 'x'), ...(preview ? ['preview'] : []));

// The preview goes through the same steps as the real shoot, but keeps only every third picture, at half size.
export function shootingSettings(plan, preview) {
  const stride = preview ? Math.max(1, Math.round(plan.fps / PREVIEW_FPS)) : 1;
  return {
    stride, fps: plan.fps / stride, scale: preview ? plan.scale / 2 : plan.scale,
    width: preview ? plan.width / 2 : plan.width, height: preview ? plan.height / 2 : plan.height,
  };
}

// The pictures a scene or card must end up with: [{ k: position in the scene, file: 'frames/id/00001.jpg' }]
export function framesOf(entry, stride) {
  const list = [];
  for (let k = 0; k < entry.frames; k += stride) list.push({ k, file: `frames/${entry.id}/${frameName(list.length + 1)}` });
  return list;
}

// Which pictures were really taken, with the checksum noted at that moment.
export function readLog(out, folder, id) {
  const taken = new Map();
  const path = out.path(folder, 'frames', id, 'taken.jsonl');
  if (!existsSync(path)) return taken;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    try { const entry = JSON.parse(line); taken.set(entry.file, entry.sha256); } catch { /* cut off by a crash, or the empty last line */ }
  }
  return taken;
}

export async function shoot(plan, out, { gpu = false, local = false, jobs = 2, preview = false, estimateOnly = false, more = false, what = 'shoot', say = () => {} } = {}) {
  const folder = formatFolder(plan, preview);
  const settings = shootingSettings(plan, preview);
  const release = out.lock(folder);
  const started = Date.now();
  const gate = createGate({ local });
  await gate.assert(plan.plan.url);

  const statePath = join(folder, 'shoot.json');
  const state = out.read(statePath, { date: Date.now(), seconds: 0 });
  const common = {
    capture: CAPTURE, url: plan.plan.url, hide: plan.hide, locale: plan.locale, fps: plan.fps, view: plan.view, ...settings, gpu,
  };
  const keyOf = (entry) => {
    const { first, note, ...rest } = entry;
    const own = entry.kind === 'card' ? { cardStyle: plan.plan.cardStyle } : { ready: { ...plan.ready, ...entry.ready } };
    return sha256(JSON.stringify([common, rest, own]));
  };

  // What is there already, and what is missing?
  const work = plan.timeline.map((entry) => {
    const key = keyOf(entry);
    const home = join(folder, 'frames', entry.id);
    if (out.read(join(home, 'scene.json'))?.key !== key) out.remove(home);
    out.folder(home);
    const taken = readLog(out, folder, entry.id);
    const list = framesOf(entry, settings.stride);
    const missing = list.filter(({ file }) => !taken.has(file) || !existsSync(out.path(folder, file)));
    return { entry, key, home, list, missing };
  });
  const total = work.reduce((sum, job) => sum + job.list.length, 0);
  let done = total - work.reduce((sum, job) => sum + job.missing.length, 0);
  const already = done;
  const progress = {
    state: 'running', pid: process.pid, what, step: 'filming', done, total, scene: null, startedAt: new Date(started).toISOString(), secondsLeft: null,
  };
  let lastWrite = 0;
  const report = (force) => {
    if (!force && Date.now() - lastWrite < 1000) return;
    lastWrite = Date.now();
    out.json(join(folder, 'progress.json'), { ...progress, done, updatedAt: new Date().toISOString() });
  };
  report(true);

  const cards = work.filter((job) => job.entry.kind === 'card' && job.missing.length);
  const scenes = work.filter((job) => job.entry.kind === 'website' && job.missing.length);
  const queue = [...(cards.length ? [{ cards }] : []), ...scenes];
  const lanes = Math.max(1, Math.min(jobs, queue.length));
  if (already) say(`${already} of ${total} pictures are already there, continuing with the rest.`);

  // Three pictures are measured in every scene; the way to the start of a scene costs time too.
  const measured = [];
  const stepsToStart = ({ entry }) => {
    const { wheel = 0, every = 0.35, wait = 0 } = entry.start ?? {};
    return ({ ...plan.ready, ...entry.ready }.wait + Math.abs(wheel) * every + wait) * plan.fps;
  };
  const estimate = () => {
    if (!measured.length) return null;
    const mean = (key) => measured.reduce((sum, m) => sum + m[key], 0) / measured.length;
    const costs = scenes.map((job) => (job.filming ? 0 : Math.max(0, stepsToStart(job) - (job.steps ?? 0)) * mean('perStep')) + job.missing.filter((f) => !f.done).length * mean('perFrame'));
    const together = costs.reduce((a, b) => a + b, 0) / Math.max(1, Math.min(jobs, scenes.length));
    return Math.round(Math.max(together, ...costs));
  };
  let announced = false;
  const announce = () => {
    if (announced || measured.length < Math.min(lanes, scenes.length)) return;
    announced = true;
    say(`Measured ${(measured.reduce((s, m) => s + m.perFrame, 0) / measured.length).toFixed(2)} s per picture. About ${readable(estimate())} for the rest.`);
  };

  let renderer = null;
  let stop = false;
  const takeFrame = (job, frame, picture) => {
    out.write(join(folder, frame.file), picture);
    out.append(join(job.home, 'taken.jsonl'), `${JSON.stringify({ file: frame.file, sha256: sha256(picture) })}\n`);
    frame.done = true;
    done++;
    progress.scene = job.entry.id;
    progress.approaching = null;
    progress.secondsLeft = estimate();
    report();
  };
  const stageFor = (browser, scale) => openStage(browser, {
    url: plan.plan.url, ...plan.view, scale, fps: plan.fps, gate, hide: plan.hide, locale: plan.locale, date: state.date,
  });

  const filmCards = async (browser) => {
    const stage = await stageFor(browser, settings.scale);
    try {
      const texts = cards.map((job) => job.entry);
      const heard = out.read('scout.json')?.text ?? [];
      await stage.run(300);
      try { await checkCardTexts(texts, stage, heard); } catch {
        await stage.ready({ ...plan.ready, wait: plan.ready.wait * 1000, timeout: (plan.ready.timeout ?? 30) * 1000 });
        await checkCardTexts(texts, stage, heard);
      }
      for (const job of cards) {
        if (stop) return;
        await setCard(stage, job.entry, plan.plan.cardStyle);
        const drawn = new Map();
        for (const frame of job.missing) {
          const opacity = cardOpacity(frame.k, job.entry.frames, plan.fps);
          if (!drawn.has(opacity)) { await showCard(stage, opacity); drawn.set(opacity, await stage.shot()); }
          takeFrame(job, frame, drawn.get(opacity));
        }
        out.json(join(job.home, 'scene.json'), { key: job.key, id: job.entry.id, kind: 'card', text: job.entry.text, small: job.entry.small, source: job.entry.source, warnings: [], clicks: [] });
      }
    } finally { await stage.close(); }
  };

  const filmScene = async (browser, job) => {
    const { entry } = job;
    const start = Date.now();
    // A push is drawn with more pixels than needed at its widest, never enlarged afterwards.
    const extra = entry.move.type === 'push' ? Math.min(3, Math.ceil(entry.move.zoom ?? 1.5)) : 1;
    const stage = await stageFor(browser, settings.scale * extra);
    // The way to a late scene can take minutes without a single picture. Show that it goes on.
    const watch = setInterval(() => {
      job.steps = stage.elapsed / stage.frameMs;
      progress.approaching = { scene: entry.id, percent: Math.min(99, Math.round((job.steps / Math.max(1, stepsToStart(job))) * 100)) };
      progress.secondsLeft = estimate();
      report();
    }, 2000);
    try {
      const ready = { ...plan.ready, ...entry.ready };
      await stage.ready({ ...ready, wait: ready.wait * 1000, timeout: (ready.timeout ?? 30) * 1000 });
      await goToStart(stage, entry.start);
      const direct = await directMove(stage, entry);
      const before = out.read(join(job.home, 'scene.json'));
      const warnings = new Set(before?.warnings ?? []);
      const clicks = [];
      const hidden = await stage.inMain((selectors) => selectors.map((selector) => ({ selector, found: document.querySelectorAll(selector).length })), plan.hide);
      const save = () => out.json(join(job.home, 'scene.json'), {
        key: job.key, id: entry.id, kind: 'website', move: entry.move.type, renderer: renderer.renderer, chrome: browser.version(), hidden, warnings: [...warnings], clicks,
      });
      save();
      const wanted = new Map(job.missing.map((frame) => [frame.k, frame]));
      const last = job.missing[job.missing.length - 1].k;
      const looks = new Set([job.missing[0].k, job.missing[Math.floor(job.missing.length / 2)].k, last]);
      const perStep = (Date.now() - start) / 1000 / Math.max(1, stepsToStart(job));
      job.filming = true;
      clearInterval(watch);
      const times = [];
      for (let k = 0; k <= last; k++) {
        if (stop) return;
        const begin = Date.now();
        await stage.step(stage.frameMs, { camera: () => direct.before(k) });
        const frame = wanted.get(k);
        if (entry.move.type === 'click' && Math.round((entry.move.at ?? 0.5) * plan.fps) === k) clicks.push({ scene: entry.id, element: entry.move.element, at: entry.move.at ?? 0.5 });
        if (!frame) continue;
        const picture = await stage.shot({ clip: direct.clip(k), pixels: settings.scale });
        takeFrame(job, frame, picture);
        times.push((Date.now() - begin) / 1000);
        if (looks.has(k)) for (const warning of await stage.uncontrolled()) warnings.add(warning);
        if (times.length === Math.min(3, job.missing.length)) {
          measured.push({ perFrame: times.reduce((a, b) => a + b, 0) / times.length + (settings.stride - 1) * perStep, perStep });
          announce();
          if (estimateOnly) { save(); return; }
        }
      }
      for (const { url, reason, main } of stage.refused) if (main) warnings.add(`the page tried to go to ${url} (${reason}); this was stopped`);
      save();
    } finally { clearInterval(watch); await stage.close(); }
  };

  const lane = async () => {
    let browser = await launchBrowser({ gpu });
    try {
      renderer ??= await describeRenderer(browser);
      while (queue.length && !stop) {
        const job = queue.shift();
        try { await (job.cards ? filmCards(browser) : filmScene(browser, job)); } catch (error) {
          // A crashed browser gets one new start; the pictures taken so far stay.
          if (stop || job.retried || !/crash|closed|did not return/i.test(error.message)) throw error;
          say(`Scene "${job.entry?.id ?? 'cards'}" was interrupted (${error.message.split('\n')[0]}), trying once more.`);
          job.retried = true;
          for (const one of job.cards ?? [job]) one.missing = one.missing.filter((frame) => !frame.done);
          await browser.close().catch(() => {});
          browser = await launchBrowser({ gpu });
          queue.unshift(job);
        }
        if (estimateOnly && !job.cards) return;
      }
    } finally { await browser.close().catch(() => {}); }
  };

  try {
    const results = await Promise.allSettled(Array.from({ length: queue.length ? lanes : 0 }, () => lane().catch((error) => { stop = true; throw error; })));
    const failed = results.find((result) => result.status === 'rejected');
    if (failed) throw failed.reason;
    // "more": this process goes on with cutting, so "status" must not call it finished yet.
    progress.state = estimateOnly ? 'estimated' : more ? 'running' : 'done';
    progress.step = more ? 'cutting' : null;
    progress.scene = null;
    progress.approaching = null;
    progress.secondsLeft = estimateOnly ? estimate() : 0;
  } catch (error) {
    progress.state = 'failed';
    progress.error = error.message;
    throw error;
  } finally {
    const seconds = queue.length || done > already ? (Date.now() - started) / 1000 : 0;
    out.json(statePath, {
      ...state, seconds: state.seconds + seconds, chrome: state.chrome, ...(renderer && { gpu: renderer.gpu, renderer: renderer.renderer }), jobs,
    });
    report(true);
    release();
  }
  const seconds = (Date.now() - started) / 1000;
  return {
    folder, taken: done - already, total, already, seconds, secondsLeft: progress.secondsLeft, estimateOnly, warnings: sceneWarnings(plan, out, folder),
    perFrame: measured.length ? measured.reduce((sum, m) => sum + m.perFrame, 0) / measured.length : null,
  };
}

export function sceneWarnings(plan, out, folder) {
  return plan.timeline.flatMap((entry) => (out.read(join(folder, 'frames', entry.id, 'scene.json'))?.warnings ?? []).map((text) => ({ scene: entry.id, text })));
}

export function assertComplete(plan, out, preview = false) {
  const folder = formatFolder(plan, preview);
  const { stride } = shootingSettings(plan, preview);
  const files = plan.timeline.flatMap((entry) => framesOf(entry, stride).map((frame) => ({ ...frame, id: entry.id, kind: entry.kind })));
  const missing = files.filter(({ file }) => !existsSync(out.path(folder, file)));
  if (missing.length) {
    throw new NsError(`${missing.length} of ${files.length} pictures are missing (first: ${missing[0].file}).`, {
      next: `Run "${preview ? 'preview' : 'shoot'}" with the same plan, it takes only what is missing.`,
    });
  }
  return { folder, files };
}

export const readable = (seconds) => {
  if (seconds === null || seconds === undefined) return 'an unknown time';
  if (seconds < 90) return `${Math.max(1, Math.round(seconds))} seconds`;
  const minutes = Math.round(seconds / 60);
  return minutes < 90 ? `${minutes} minutes` : `${(minutes / 60).toFixed(1)} hours`;
};

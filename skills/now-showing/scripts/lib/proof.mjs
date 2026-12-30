// Counts what is in the film. Everything here comes from the files on disk, nothing from a description.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { digestOf } from './cut.mjs';
import { NsError, EXIT } from './errors.mjs';
import { probe } from './ffmpeg.mjs';
import { sha256, sha256File } from './out.mjs';
import { assertComplete, readLog, sceneWarnings } from './shoot.mjs';
import { VERSION } from './version.mjs';

export const STATEMENT = 'Counted by the script from the frames on disk.';

export async function writeProof(plan, out) {
  const { folder, files } = assertComplete(plan, out);
  const logs = new Map(plan.timeline.map((entry) => [entry.id, readLog(out, folder, entry.id)]));
  const frames = files.map(({ file, id, kind }, i) => ({ n: i + 1, kind, scene: id, file, sha256: sha256File(out.path(folder, file)) }));
  const changed = frames.filter((frame) => logs.get(frame.scene).get(frame.file) !== frame.sha256);
  if (changed.length) {
    throw new NsError(`${changed.length} ${changed.length === 1 ? 'picture is not one' : 'pictures are not the ones'} the camera took (first: ${changed[0].file}).`, {
      next: `Delete the folder of that scene ("${changed[0].scene}") in "${out.path(folder, 'frames')}" and run "shoot" again.`,
    });
  }
  const film = out.path(folder, 'trailer.mp4');
  if (!existsSync(film)) throw new NsError('There is no finished film yet.', { next: 'Run "cut" first.' });
  const video = await probe(film);
  if (video.frames !== frames.length) {
    throw new NsError(`The film has ${video.frames} pictures, but ${frames.length} are on disk.`, { next: 'Run "cut" again, then "proof".' });
  }
  const cut = out.read(join(folder, 'cut.json'), {});
  const filmSum = sha256File(film);
  if (cut.film !== filmSum || cut.frames !== digestOf(frames.map((frame) => frame.sha256))) {
    throw new NsError(cut.film === filmSum ? 'The film was cut from other pictures, or in another order.' : 'The film is not the one that "cut" made.', { next: 'Run "cut" again, then "proof".' });
  }
  const state = out.read(join(folder, 'shoot.json'), {});
  const scenes = plan.timeline.map((entry) => ({ entry, record: out.read(join(folder, 'frames', entry.id, 'scene.json'), {}) }));
  const filmed = scenes.filter(({ entry }) => entry.kind === 'website');
  const unique = (values) => [...new Set(values.filter(Boolean))];
  const renderers = unique(filmed.map(({ record }) => record.renderer));
  const count = (kind) => frames.filter((frame) => frame.kind === kind).length;
  const proof = {
    tool: 'now-showing', version: VERSION, statement: STATEMENT,
    url: plan.plan.url, date: new Date().toISOString(),
    chrome: unique(filmed.map(({ record }) => record.chrome)).join(', '),
    gpu: Boolean(state.gpu), renderer: renderers.join(', '),
    format: plan.format, width: video.width, height: video.height, fps: plan.fps,
    frames: { total: frames.length, website: count('website'), cards: count('card') },
    cuts: frames.filter((frame, i) => i && frame.scene !== frames[i - 1].scene).length,
    captureSeconds: Math.round(state.seconds ?? 0), jobs: state.jobs ?? null,
    pageWindow: plan.view, pageScale: plan.scale,
    scenes: filmed.map(({ entry }) => ({ id: entry.id, move: entry.move.type, frames: entry.frames, firstFrame: entry.first + 1 })),
    cards: scenes.filter(({ entry }) => entry.kind === 'card').map(({ entry }) => ({ id: entry.id, text: entry.text, ...(entry.small && { small: entry.small }), source: entry.source, frames: entry.frames })),
    hidden: plan.hide.map((selector) => ({ selector, elements: Math.max(0, ...filmed.map(({ record }) => record.hidden?.find((h) => h.selector === selector)?.found ?? 0)) })),
    clicks: filmed.flatMap(({ record }) => record.clicks ?? []),
    warnings: sceneWarnings(plan, out, folder),
    video: { file: 'trailer.mp4', sha256: filmSum, frames: video.frames, seconds: Number(video.seconds.toFixed(3)), bytes: video.bytes, sound: video.audio },
    frameFiles: frames,
  };
  out.json(join(folder, 'proof.json'), proof);
  out.write(join(folder, 'proof.md'), toMarkdown(proof));
  return { proof, folder, files: { json: out.path(folder, 'proof.json'), markdown: out.path(folder, 'proof.md') } };
}

const cell = (text) => String(text).replaceAll('|', '\\|').replace(/\s+/g, ' ');
const clock = (seconds) => (seconds < 120 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`);

export function toMarkdown(proof) {
  const share = (n) => `${((n / proof.frames.total) * 100).toFixed(1)} %`;
  const rows = [
    ['Address', proof.url],
    ['Date', proof.date.slice(0, 10)],
    ['Browser', `Chrome ${proof.chrome}, ${proof.gpu ? 'with' : 'without'} a graphics card`],
    ['Picture', `${proof.width} x ${proof.height} (${proof.format}), ${proof.fps} frames per second`],
    ['Page window', `${proof.pageWindow.width} x ${proof.pageWindow.height} at ${proof.pageScale}x`],
    ['Length', `${proof.video.seconds} s`],
    ['**Frames in total**', `**${proof.frames.total}**`],
    ['Frames of the website', `${proof.frames.website} (${share(proof.frames.website)})`],
    ['Frames of title cards', `${proof.frames.cards} (${share(proof.frames.cards)})`],
    ['Cuts', proof.cuts],
    ['Capture time', `${clock(proof.captureSeconds)}, ${proof.jobs} at a time`],
    ['Sound', proof.video.sound ? 'added from a file by the user' : 'none'],
  ];
  const list = (items, none) => (items.length ? items.map((item) => `- ${item}`).join('\n') : none);
  return `# Proof

| | |
|---|---|
${rows.map(([a, b]) => `| ${a} | ${cell(b)} |`).join('\n')}

## Scenes from the website

| Scene | Camera move | First frame | Frames |
|---|---|---|---|
${proof.scenes.map((s) => `| ${s.id} | ${s.move} | ${s.firstFrame} | ${s.frames} |`).join('\n')}

## Title cards

${list(proof.cards.map((c) => `"${cell([c.text, c.small].filter(Boolean).join(' / '))}" (${c.frames} frames, ${c.source === 'page' ? 'text found on the page' : 'text given by the user'})`), 'None.')}

## Hidden while filming

${list(proof.hidden.map((h) => `\`${cell(h.selector)}\` (${h.elements} ${h.elements === 1 ? 'element' : 'elements'})`), 'Nothing.')}

## Clicks

${list(proof.clicks.map((c) => `\`${cell(c.element)}\` in scene ${c.scene}, after ${c.at} s`), 'None.')}

## Warnings

${list(proof.warnings.map((w) => `${w.scene ? `Scene ${w.scene}: ` : ''}${cell(w.text)}`), 'None.')}

Film: \`${proof.video.file}\`, SHA-256 \`${proof.video.sha256}\`. The checksum of every frame is in \`proof.json\`.

${proof.statement}
`;
}

// Counts again and compares with an existing proof.json.
export async function verifyProof(file, { videoOnly = false } = {}) {
  let proof;
  try { proof = JSON.parse(readFileSync(file, 'utf8')); } catch (error) {
    throw new NsError(`The proof "${file}" cannot be read (${error.code ?? 'not valid JSON'}).`, { next: 'Give the path to a proof.json, or run "proof" first.', exit: EXIT.usage });
  }
  if (proof.tool !== 'now-showing' || !Array.isArray(proof.frameFiles) || !proof.video || !proof.frames) throw new NsError(`"${file}" is not a proof written by now-showing.`, { next: 'Give the path to a proof.json that "proof" wrote.', exit: EXIT.usage });
  const home = dirname(resolve(file));
  const inside = (name) => {
    const full = resolve(home, String(name));
    if (relative(home, full).startsWith(`..${sep}`)) throw new NsError(`The proof names a file outside its folder: ${name}`, { exit: EXIT.refused });
    return full;
  };
  const problems = [];
  const count = (kind) => proof.frameFiles.filter((frame) => frame.kind === kind).length;
  for (const [name, is, should] of [
    ['frames in total', proof.frameFiles.length, proof.frames.total],
    ['frames of the website', count('website'), proof.frames.website],
    ['frames of title cards', count('card'), proof.frames.cards],
    ['cuts', proof.frameFiles.filter((f, i) => i && f.scene !== proof.frameFiles[i - 1].scene).length, proof.cuts],
  ]) if (is !== should) problems.push(`${name}: the list has ${is}, the proof says ${should}`);
  let checked = 0;
  if (!videoOnly) {
    if (!existsSync(join(home, 'frames'))) {
      throw new NsError('The frames of this film are not in this folder, so they cannot be counted again.', {
        next: 'Run this next to the original "frames" folder, or add --video-only to check just the film.',
      });
    }
    for (const frame of proof.frameFiles) {
      const path = inside(frame.file);
      if (!existsSync(path)) problems.push(`frame ${frame.n} is missing (${frame.file})`);
      else if (sha256(readFileSync(path)) !== frame.sha256) problems.push(`frame ${frame.n} is not the one that was counted (${frame.file})`);
      checked++;
    }
  }
  // People read and share proof.md, so it must say the same.
  const readable = join(home, 'proof.md');
  if (existsSync(readable) && readFileSync(readable, 'utf8').replaceAll('\r\n', '\n') !== toMarkdown(proof)) problems.push('proof.md does not say what proof.json says');
  const film = inside(proof.video.file);
  if (!existsSync(film)) problems.push(`the film is missing (${proof.video.file})`);
  else {
    if (sha256File(film) !== proof.video.sha256) problems.push(`the film is not the one that was counted (${proof.video.file})`);
    const { frames } = await probe(film);
    if (frames !== proof.frames.total) problems.push(`the film has ${frames} frames, the proof says ${proof.frames.total}`);
  }
  if (problems.length) {
    const more = problems.length > 10 ? `\n  ... and ${problems.length - 10} more` : '';
    throw new NsError(`The proof does not match the files:\n  ${problems.slice(0, 10).join('\n  ')}${more}`, { next: 'Run "cut" and "proof" again if the change was yours.', details: problems });
  }
  return { ok: true, framesChecked: checked, total: proof.frames.total, website: proof.frames.website, cards: proof.frames.cards, cuts: proof.cuts };
}

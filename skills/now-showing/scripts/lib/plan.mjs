// Reads trailer.json, says exactly what is wrong with it and where, and turns it into a timeline.
import { readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { NsError, EXIT } from './errors.mjs';
import { parseAddress } from './net.mjs';

export const FORMATS = {
  '16:9': { width: 1920, height: 1080, scale: 1 },
  '4:5': { width: 1080, height: 1350, scale: 2 },
  '9:16': { width: 1080, height: 1920, scale: 2 },
};
export const MAX_CARD_WORDS = 6;

// --- JSON with line numbers ---------------------------------------------------------------------
// JSON.parse does not say where a field stood, and "line 14, scenes[1].move.type" is what helps.
export function parseWithLines(text) {
  const lines = new Map();        // field path -> line
  let at = 0;
  const lineAt = (index) => text.slice(0, index).split('\n').length;
  const fail = (what) => {
    throw new NsError(`trailer.json, line ${lineAt(at)}: ${what}`, { next: 'Correct that line, then run "check" again.', exit: EXIT.usage });
  };
  const space = () => { while (/\s/.test(text[at] ?? '')) at++; };
  const literal = /(?:true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/y;
  const string = () => {
    const start = at++;
    while (at < text.length && text[at] !== '"') { if (text[at] === '\n') { at = start; fail('a text is not closed with a quotation mark'); } at += text[at] === '\\' ? 2 : 1; }
    if (at >= text.length) { at = start; fail('a text is not closed with a quotation mark'); }
    at++;
    try { return JSON.parse(text.slice(start, at)); } catch { at = start; return fail('unreadable text (a backslash must be written as \\\\)'); }
  };
  const value = (path) => {
    space();
    lines.set(path, lineAt(at));
    const char = text[at];
    if (char === '"') return string();
    if (char === '{' || char === '[') {
      const list = char === '[';
      const close = list ? ']' : '}';
      const result = list ? [] : {};
      at++;
      space();
      if (text[at] === close) { at++; return result; }
      for (;;) {
        space();
        if (list) {
          if (text[at] === ']') fail('a comma too many before "]"');
          result.push(value(`${path}[${result.length}]`));
        } else {
          if (text[at] === '}') fail('a comma too many before "}"');
          if (text[at] !== '"') fail('expected a field name in quotation marks');
          const key = string();
          if (Object.hasOwn(result, key)) fail(`the field "${key}" appears twice`);
          space();
          if (text[at] !== ':') fail(`expected ":" after "${key}"`);
          at++;
          Object.defineProperty(result, key, { value: value(path ? `${path}.${key}` : key), enumerable: true, configurable: true, writable: true });
        }
        space();
        if (text[at] === ',') { at++; continue; }
        if (text[at] === close) { at++; return result; }
        fail(`expected "," or "${close}"`);
      }
    }
    literal.lastIndex = at;
    const found = literal.exec(text);
    if (!found) fail(at >= text.length ? 'the file ends too early' : `unexpected "${text[at]}"`);
    at += found[0].length;
    return JSON.parse(found[0]);
  };
  const result = value('');
  space();
  if (at < text.length) fail(`unexpected "${text[at]}" after the end of the plan`);
  return { value: result, lines };
}

// --- checks -------------------------------------------------------------------------------------
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const number = (min, max) => (v) => (typeof v === 'number' && v >= min && v <= max ? null : `must be a number from ${min} to ${max}`);
const text = (v) => (typeof v === 'string' && v.trim() ? null : 'must be a text');
const oneOf = (...list) => (v) => (list.includes(v) ? null : `must be one of ${list.map((x) => JSON.stringify(x)).join(', ')}`);
const bool = (v) => (typeof v === 'boolean' ? null : 'must be true or false');
const object = (v) => (isObject(v) ? null : 'must be an object { ... }');
const listOf = (check) => (v) => (Array.isArray(v) ? v.map((x, i) => [i, check(x)]).filter((e) => e[1]).map(([i, m]) => `entry ${i + 1} ${m}`)[0] ?? null : 'must be a list [ ... ]');
const colour = (v) => (typeof v === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v) ? null : 'must be a colour like "#1a2b3c"');
const position = (v) => {
  if (typeof v === 'number' && v >= 0) return null;
  if (typeof v === 'string' && /^\d+(\.\d+)?%$/.test(v) && parseFloat(v) <= 100) return null;
  return 'must be pixels (1200) or a share of the page ("50%")';
};
const id = (v) => (typeof v === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(v) ? null : 'must be a short name of small letters, digits and "-"');

// '!' marks fields that must be there.
const PLAN = {
  '!url': text, format: oneOf(...Object.keys(FORMATS)), fps: oneOf(24, 25, 30, 50, 60), scale: number(1, 3), locale: text,
  ready: object, hide: listOf(text), '!scenes': listOf(object), cards: listOf(object), '!order': listOf(text),
  cardStyle: object, audio: object, poster: object,
};
const READY = { wait: number(0, 120), expression: text, timeout: number(1, 300) };
const SCENE = { '!id': id, '!seconds': number(0.2, 60), ready: object, start: object, '!move': object, note: text };
const START = { scroll: position, element: text, offset: number(-5000, 5000), wheel: number(-500, 500), every: number(0.05, 10), wait: number(0, 120) };
const CARD = { '!id': id, '!text': text, small: text, '!seconds': number(0.5, 10), '!source': oneOf('page', 'user') };
const STYLE = { background: colour, color: colour, font: text, weight: number(100, 900), uppercase: bool };
const AUDIO = { '!file': text, volume: number(0, 2), fadeOut: number(0, 10) };
const POSTER = { '!scene': id, at: number(0, 60) };
const EASE = oneOf('inOut', 'linear', 'out');
const MOVES = {
  hold: {},
  glide: { to: position, element: text, offset: number(-5000, 5000), ease: EASE },
  push: { '!element': text, zoom: number(1.05, 3), ease: EASE },
  wheel: { '!at': listOf(number(0, 60)), delta: number(-1200, 1200) },
  pointer: { '!path': listOf(object) },
  click: { '!element': text, at: number(0, 60), '!confirmed': bool },
};
const POINT = { '!at': number(0, 60), '!x': number(0, 1), '!y': number(0, 1) };

export function validatePlan(plan, lines = new Map()) {
  const errors = []; const warnings = [];
  const lineOf = (path) => {
    for (let p = path; ; p = p.replace(/(\.[^.[\]]+|\[\d+\]|^[^.[\]]+)$/, '')) if (lines.has(p) || !p) return lines.get(p) ?? null;
  };
  const say = (list, field, message) => list.push({ line: lineOf(field), field, message });
  const check = (value, shape, path) => {
    if (!isObject(value)) return false;
    const fields = Object.fromEntries(Object.entries(shape).map(([key, test]) => [key.replace('!', ''), { test, needed: key.startsWith('!') }]));
    for (const [key, { needed }] of Object.entries(fields)) if (needed && !Object.hasOwn(value, key)) say(errors, path ? `${path}.${key}` : key, 'is missing');
    for (const [key, entry] of Object.entries(value)) {
      const field = path ? `${path}.${key}` : key;
      if (!Object.hasOwn(fields, key)) say(errors, field, `is not a known field here (known: ${Object.keys(fields).join(', ') || 'none'})`);
      else { const problem = fields[key].test(entry); if (problem) say(errors, field, problem); }
    }
    return true;
  };
  if (!check(plan, PLAN, '')) { say(errors, '', 'the plan must be an object { ... }'); return { errors, warnings }; }
  if (typeof plan.url === 'string') { try { parseAddress(plan.url); } catch (error) { say(errors, 'url', error.message); } }
  check(plan.ready, READY, 'ready');
  check(plan.cardStyle, STYLE, 'cardStyle');
  check(plan.audio, AUDIO, 'audio');
  check(plan.poster, POSTER, 'poster');
  const scenes = Array.isArray(plan.scenes) ? plan.scenes : [];
  const cards = Array.isArray(plan.cards) ? plan.cards : [];
  const ids = new Map();
  const unique = (item, field) => {
    if (typeof item?.id !== 'string') return;
    if (ids.has(item.id)) say(errors, `${field}.id`, `"${item.id}" is used twice`);
    ids.set(item.id, item);
  };
  if (Array.isArray(plan.scenes) && !scenes.length) say(errors, 'scenes', 'needs at least one scene');
  scenes.forEach((scene, i) => {
    const at = `scenes[${i}]`;
    if (!check(scene, SCENE, at)) return;
    unique(scene, at);
    check(scene.ready, READY, `${at}.ready`);
    if (check(scene.start, START, `${at}.start`)) {
      const ways = ['scroll', 'element', 'wheel'].filter((key) => key in scene.start);
      if (ways.length > 1) say(errors, `${at}.start`, `can only have one of scroll, element, wheel, not ${ways.join(' and ')}`);
    }
    const { move } = scene;
    if (!isObject(move)) return;
    if (!Object.hasOwn(MOVES, move.type)) { say(errors, `${at}.move.type`, `must be one of ${Object.keys(MOVES).map((m) => `"${m}"`).join(', ')}`); return; }
    check(move, { '!type': text, ...MOVES[move.type] }, `${at}.move`);
    if (move.type === 'glide' && ('to' in move) === ('element' in move)) say(errors, `${at}.move`, 'glide needs either "to" or "element"');
    if (move.type === 'click' && move.confirmed !== true) say(errors, `${at}.move.confirmed`, 'must be true, and only after the user has confirmed this click');
    if (move.type === 'pointer' && Array.isArray(move.path)) {
      if (move.path.length < 2) say(errors, `${at}.move.path`, 'needs at least two points');
      move.path.forEach((point, k) => {
        check(point, POINT, `${at}.move.path[${k}]`);
        if (k && point?.at <= move.path[k - 1]?.at) say(errors, `${at}.move.path[${k}].at`, 'must be later than the point before');
      });
    }
    const late = [move.type === 'wheel' && Array.isArray(move.at) && move.at.length ? Math.max(...move.at) : null, move.type === 'click' ? move.at : null].filter(Number.isFinite);
    if (late.some((t) => t >= scene.seconds)) say(errors, `${at}.move.at`, `lies after the end of the scene (${scene.seconds} s)`);
    if (scene.seconds > 4) say(warnings, `${at}.seconds`, `${scene.seconds} seconds without a cut is long, 1.5 to 4 works better`);
  });
  cards.forEach((card, i) => {
    const at = `cards[${i}]`;
    if (!check(card, CARD, at)) return;
    unique(card, at);
    const words = `${card.text ?? ''} ${card.small ?? ''}`.trim().split(/\s+/).length;
    if (words > MAX_CARD_WORDS) say(errors, `${at}.text`, `has ${words} words, at most ${MAX_CARD_WORDS} fit on a card ("small" counts too)`);
  });
  const order = Array.isArray(plan.order) ? plan.order : [];
  order.forEach((name, i) => {
    if (!ids.has(name)) say(errors, `order[${i}]`, `names "${name}", but there is no scene or card with that id`);
    else if (order.indexOf(name) !== i) say(errors, `order[${i}]`, `names "${name}" a second time; copy the scene under another id instead`);
  });
  for (const name of ids.keys()) if (order.length && !order.includes(name)) say(warnings, 'order', `"${name}" is not used`);
  if (order.length && !order.some((name) => scenes.some((scene) => scene?.id === name))) say(errors, 'order', 'needs at least one scene from the website');
  if (plan.poster && !(scenes.some((s) => s?.id === plan.poster.scene) && order.includes(plan.poster.scene))) say(errors, 'poster.scene', `there is no scene "${plan.poster.scene}" in the order`);
  return { errors, warnings };
}

export function loadPlan(file, { format } = {}) {
  let source;
  try { source = readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); } catch (error) {
    throw new NsError(error.code === 'ENOENT' ? `There is no plan at "${file}".` : `The plan "${file}" cannot be read (${error.code}).`, {
      next: 'Give the path to your trailer.json. To start one, run "scout" first and see references/shot-list.md.', exit: EXIT.usage,
    });
  }
  const { value: plan, lines } = parseWithLines(source);
  const { errors, warnings } = validatePlan(plan, lines);
  if (errors.length) {
    const rows = errors.map(({ line, field, message }) => `  line ${line ?? '?'}, ${field || 'plan'}: ${message}`);
    throw new NsError(`The plan has ${errors.length === 1 ? 'a mistake' : `${errors.length} mistakes`}:\n${rows.join('\n')}`, {
      next: 'Correct trailer.json, then run "check" again. All fields are explained in references/shot-list.md.', exit: EXIT.usage, details: errors,
    });
  }
  if (format !== undefined && !Object.hasOwn(FORMATS, format)) {
    throw new NsError(`"${format}" is not a format.`, { next: `Use one of ${Object.keys(FORMATS).join(', ')}.`, exit: EXIT.usage });
  }
  const ready = prepare({ ...plan, ...(format && { format }) });
  const folder = dirname(resolve(file));
  const wrong = (field, message, next) => { throw new NsError(`The plan has a mistake:\n  line ${lines.get(field) ?? '?'}, ${field}: ${message}`, { next, exit: EXIT.usage }); };
  if (ready.view.width * ready.scale !== ready.width || ready.view.height * ready.scale !== ready.height) {
    const fits = [1, 1.2, 1.25, 1.5, 2, 2.5, 3].filter((s) => Number.isInteger(ready.width / s) && Number.isInteger(ready.height / s));
    wrong('scale', `${ready.scale} does not divide ${ready.width} x ${ready.height} into whole pixels`, `Use one of ${fits.join(', ')} for ${ready.format}.`);
  }
  if (plan.audio) {
    const sound = resolve(folder, plan.audio.file);
    let there = false;
    try { there = statSync(sound).isFile(); } catch { /* not there */ }
    if (!there) wrong('audio.file', `there is no sound file at "${sound}"`, 'Correct the path. It is read relative to the folder of trailer.json.');
  }
  return { ...ready, warnings, folder, file: resolve(file) };
}

// Fills in what was left out and lays scenes and cards on one timeline.
export function prepare(plan) {
  const format = plan.format ?? '16:9';
  const size = FORMATS[format];
  const scale = plan.scale ?? size.scale;
  const fps = plan.fps ?? 30;
  const items = new Map();
  for (const scene of plan.scenes) items.set(scene.id, { kind: 'website', ...scene });
  for (const card of plan.cards ?? []) items.set(card.id, { kind: 'card', ...card });
  let first = 0;
  const timeline = plan.order.map((name) => {
    const item = items.get(name);
    const frames = Math.max(1, Math.round(item.seconds * fps));
    const entry = { ...item, first, frames };
    first += frames;
    return entry;
  });
  return {
    plan, format, fps, scale, timeline, totalFrames: first, seconds: first / fps,
    width: size.width, height: size.height,
    view: { width: Math.round(size.width / scale), height: Math.round(size.height / scale) },
    ready: { wait: 1.5, ...plan.ready }, hide: plan.hide ?? [], locale: plan.locale ?? 'en-US',
  };
}

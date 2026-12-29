// The six camera moves. Each one answers a single question: what has to happen on the page
// before frame k of a scene is taken? Because of that, a scene can be replayed up to any frame.
import { NsError, EXIT } from './errors.mjs';

const EASES = {
  linear: (p) => p,
  out: (p) => 1 - (1 - p) ** 3,
  inOut: (p) => 0.5 - Math.cos(Math.PI * p) / 2,
};

async function scrollTarget(stage, { to, scroll = to, element, offset = 0 }) {
  const { length } = await stage.scroller();
  if (!length) {
    throw new NsError('This page does not scroll, so a scroll position means nothing here.', {
      next: 'Use "start": { "wheel": n } and the move "wheel" instead (scout.json says which kind of page it is).', exit: EXIT.usage,
    });
  }
  let y;
  if (element !== undefined) {
    const box = await stage.box(element);
    const view = stage.size.height;
    y = (await stage.scrollPosition()) + box.y - (box.height < view ? (view - box.height) / 2 : 0);
  } else y = typeof scroll === 'string' ? (parseFloat(scroll) / 100) * length : scroll;
  return Math.min(length, Math.max(0, y + offset));
}

// Brings the page to the place where the scene begins.
export async function goToStart(stage, start = {}) {
  if (start.wheel) {
    for (let i = 0; i < Math.abs(start.wheel); i++) {
      await stage.wheel(120 * Math.sign(start.wheel));
      await stage.run((start.every ?? 0.35) * 1000);
    }
  } else if (start.scroll !== undefined || start.element !== undefined) {
    // Pictures that load on the way can push the target down, so look again until it holds still.
    for (let i = 0, last = -1; i < 4; i++) {
      const y = await scrollTarget(stage, start);
      if (Math.abs(y - last) < 1) break;
      last = y;
      await stage.scrollTo(y);
      await stage.draw(-1);
    }
  }
  await stage.run((start.wait ?? 0) * 1000);
}

// Returns { before(k), clip(k) }: what to do before frame k, and which part of the page to show.
export async function directMove(stage, entry) {
  const { move, frames, seconds } = entry;
  const { width, height } = stage.size;
  const fps = frames / seconds;
  const share = (k) => (frames > 1 ? k / (frames - 1) : 1);
  // Events fall on the frame that contains their moment.
  const due = (at, k) => Math.round(at * fps) === k;
  const plain = { before: async () => {}, clip: () => null };

  switch (move.type) {
    case 'hold': return plain;

    case 'glide': {
      const from = await stage.scrollPosition();
      const to = await scrollTarget(stage, move);
      const ease = EASES[move.ease ?? 'inOut'];
      return { ...plain, before: async (k) => { await stage.scrollTo(from + (to - from) * ease(share(k))); } };
    }

    case 'push': {
      const box = await stage.box(move.element);
      const zoom = move.zoom ?? 1.5;
      const ease = EASES[move.ease ?? 'inOut'];
      const clamp = (v, max) => Math.min(max, Math.max(0, v));
      return {
        ...plain,
        clip(k) {
          const p = ease(share(k));
          const z = zoom ** p;                          // even speed to the eye, not to the ruler
          const q = zoom === 1 ? 0 : (1 - 1 / z) / (1 - 1 / zoom);
          const w = width / z; const h = height / z;
          const endX = clamp(box.x + box.width / 2 - width / zoom / 2, width - width / zoom);
          const endY = clamp(box.y + box.height / 2 - height / zoom / 2, height - height / zoom);
          return { x: endX * q, y: endY * q, width: w, height: h, zoom: z };
        },
      };
    }

    case 'wheel': return {
      ...plain,
      before: async (k) => { for (const at of move.at) if (due(at, k)) await stage.wheel(move.delta ?? 120); },
    };

    case 'pointer': return {
      ...plain,
      before: async (k) => {
        const t = k / fps;
        const { path } = move;
        const next = path.findIndex((point) => point.at > t);
        let point = path[path.length - 1];
        if (next === 0) [point] = path;
        else if (next > 0) {
          const a = path[next - 1]; const b = path[next];
          const p = EASES.inOut((t - a.at) / (b.at - a.at));
          point = { x: a.x + (b.x - a.x) * p, y: a.y + (b.y - a.y) * p };
        }
        await stage.page.mouse.move(point.x * width, point.y * height);
      },
    };

    case 'click': return {
      ...plain,
      before: async (k) => { if (due(move.at ?? 0.5, k)) await click(stage, move.element); },
    };

    default: throw new NsError(`Unknown move "${move.type}".`, { exit: EXIT.usage });
  }
}

async function click(stage, selector) {
  const box = await stage.box(selector);
  const x = box.x + box.width / 2; const y = box.y + box.height / 2;
  const obstacle = await stage.inMain(({ s, px, py }) => {
    const element = document.querySelector(s);
    const control = element.closest('input,textarea,select,[contenteditable=""],[contenteditable="true"]');
    const button = element.closest('button,input');
    if (control) return 'it is a form field';
    if (button && button.form && button.type !== 'button') return 'it would submit a form';
    if (element.closest('a[download]')) return 'it starts a download';
    if (px < 0 || py < 0 || px >= innerWidth || py >= innerHeight) return 'it is outside the picture at that moment';
    const top = document.elementFromPoint(px, py);
    if (!top || !(element.contains(top) || top.contains(element))) return 'something else lies on top of it';
    return null;
  }, { s: selector, px: x, py: y });
  if (obstacle) {
    throw new NsError(`"${selector}" cannot be clicked: ${obstacle}.`, {
      next: 'Choose another element or another start position in trailer.json.', exit: EXIT.refused,
    });
  }
  await stage.page.mouse.move(x, y);
  await stage.page.mouse.down();
  await stage.page.mouse.up();
}

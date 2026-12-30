// Joins scenes and cards with hard cuts into one MP4 and then checks the file that came out.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NsError, EXIT } from './errors.mjs';
import { probe, run } from './ffmpeg.mjs';
import { sha256, sha256File } from './out.mjs';
import { assertComplete, framesOf, shootingSettings } from './shoot.mjs';

// Stands for all pictures of a film in their order.
export const digestOf = (checksums) => sha256(checksums.join('\n'));

export async function cut(plan, out, { preview = false, crf = 18, maxMb = null, say = () => {} } = {}) {
  const { folder, files } = assertComplete(plan, out, preview);
  const { fps, ...size } = shootingSettings(plan, preview);
  // H.264 needs even numbers; half of 1350 is 675, so that preview loses its last row.
  const [width, height] = [size.width, size.height].map((side) => side - (side % 2));
  const seconds = files.length / fps;
  const target = out.path(folder, preview ? 'preview.mp4' : 'trailer.mp4');
  const work = out.path(folder, '.cut.mp4');
  const audio = preview ? null : plan.plan.audio;
  const audioFile = audio && resolve(plan.folder, audio.file);
  if (audio && !existsSync(audioFile)) {
    throw new NsError(`The sound file "${audioFile}" does not exist.`, { next: 'Correct "audio.file" (it is read relative to trailer.json) or remove "audio".', exit: EXIT.usage });
  }
  const encode = async (quality) => {
    const args = ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(fps), '-i', 'pipe:0'];
    if (audio) args.push('-i', audioFile);
    args.push('-map', '0:v:0',
      // Chrome's JPEG files are full range BT.601; video players expect limited range BT.709.
      '-vf', `crop=${width}:${height}:0:0,scale=in_range=full:in_color_matrix=bt601:out_range=limited:out_color_matrix=bt709:flags=accurate_rnd+full_chroma_int,format=yuv420p`,
      '-c:v', 'libx264', '-preset', preview ? 'veryfast' : 'slow', '-crf', String(quality), '-profile:v', 'high',
      '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv');
    if (audio) {
      const fade = Math.min(audio.fadeOut ?? 1.5, seconds);
      args.push('-map', '1:a:0', '-af', `volume=${audio.volume ?? 1},apad,atrim=0:${seconds},afade=t=out:st=${seconds - fade}:d=${fade}`, '-c:a', 'aac', '-b:a', '192k', '-ar', '48000');
    }
    args.push('-t', String(seconds), '-movflags', '+faststart', work);
    const checksums = [];
    const feed = (async function* pictures() {
      for (const { file } of files) { const picture = readFileSync(out.path(folder, file)); checksums.push(sha256(picture)); yield picture; }
    }());
    await run('ffmpeg', args, { feed });
    return digestOf(checksums);
  };
  let quality = crf;
  try {
    let last = null;
    let frames = await encode(quality);
    while (maxMb && statSync(work).size > maxMb * 1e6) {
      if (quality >= 40) throw new NsError(`The film does not fit into ${maxMb} MB.`, { next: 'Allow more with --max-mb or make the trailer shorter.' });
      // At first three steps of crf are taken to halve the file, afterwards what the last try has shown.
      const size = statSync(work).size;
      const halving = last ? (quality - last.quality) / Math.max(0.05, Math.log2(last.size / size)) : 3;
      const step = halving * Math.log2(size / (maxMb * 1e6));
      const next = quality + Math.max(1, last ? Math.ceil(step) : Math.floor(step));
      last = { quality, size };
      quality = Math.min(40, next);
      say(`Larger than ${maxMb} MB, trying again with crf ${quality}.`);
      frames = await encode(quality);
    }
    const film = await probe(work);
    const wrong = checkFilm(film, { frames: files.length, width, height, seconds, fps, audio: Boolean(audio) });
    if (wrong.length) throw new NsError(`The finished file is not what was asked for: ${wrong.join('; ')}.`, { next: 'Run "cut" again. If it stays wrong, update ffmpeg.' });
    out.copy(work, join(folder, preview ? 'preview.mp4' : 'trailer.mp4'));
    if (!preview) {
      out.copy(out.path(folder, posterFrame(plan)), join(folder, 'poster.jpg'));
      out.json(join(folder, 'cut.json'), { film: sha256File(target), frames, crf: quality });   // "proof" checks both
    }
    return { file: target, crf: quality, ...film };
  } finally { out.remove(join(folder, '.cut.mp4')); }
}

export function checkFilm(film, wanted) {
  const wrong = [];
  const expect = (name, is, should) => { if (is !== should) wrong.push(`${name} is ${is}, expected ${should}`); };
  expect('the number of pictures', film.frames, wanted.frames);
  expect('the width', film.width, wanted.width);
  expect('the height', film.height, wanted.height);
  expect('the pixel format', film.pixelFormat, 'yuv420p');
  expect('the codec', film.codec, 'h264');
  expect('the colour space', film.colorSpace, 'bt709');
  if (Math.abs(film.seconds - wanted.seconds) > 1 / wanted.fps) wrong.push(`the length is ${film.seconds} s, expected ${wanted.seconds.toFixed(3)} s`);
  if (wanted.audio !== undefined && Boolean(film.audio) !== wanted.audio) wrong.push(wanted.audio ? 'the sound is missing' : 'there is sound that nobody asked for');
  return wrong;
}

function posterFrame(plan) {
  const { poster } = plan.plan;
  const entry = plan.timeline.find((e) => (poster ? e.id === poster.scene : e.kind === 'website'));
  const list = framesOf(entry, 1);
  const at = poster?.at === undefined ? Math.floor(list.length / 2) : Math.round(poster.at * plan.fps);
  return list[Math.min(list.length - 1, at)].file;
}

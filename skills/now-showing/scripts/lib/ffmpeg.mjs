// ffmpeg and ffprobe come from the system. They are started with argument lists, never through a shell.
import { spawn } from 'node:child_process';
import { NsError, EXIT } from './errors.mjs';

const program = (name) => process.env[name === 'ffmpeg' ? 'FFMPEG_PATH' : 'FFPROBE_PATH'] || name;

const install = {
  win32: 'winget install Gyan.FFmpeg   (then open a new terminal)',
  darwin: 'brew install ffmpeg',
  linux: 'sudo apt-get update && sudo apt-get install -y ffmpeg   (Debian, Ubuntu; use dnf, pacman or apk elsewhere)',
};

export function missingFfmpeg(name, platform = process.platform) {
  return new NsError(`${name} was not found on this computer. It is needed to put the frames together.`, {
    next: `Install it with: ${install[platform] || install.linux}`, exit: EXIT.missing,
  });
}

// `feed` may be an async iterable of buffers that is written to the program's input.
export function run(name, args, { feed } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(program(name), args, { stdio: [feed ? 'pipe' : 'ignore', 'pipe', 'pipe'], windowsHide: true });
    const output = []; let errors = '';
    child.stdout.on('data', (chunk) => output.push(chunk));
    child.stderr.on('data', (chunk) => { errors = (errors + chunk).slice(-8000); });
    child.on('error', (error) => {
      const variable = name === 'ffmpeg' ? 'FFMPEG_PATH' : 'FFPROBE_PATH';
      if (process.env[variable]) reject(new NsError(`${variable} points to "${process.env[variable]}", but that is not a program that can be started (${error.code}).`, { next: `Correct ${variable} or remove it so that the installed ${name} is used.`, exit: EXIT.missing }));
      else reject(error.code === 'ENOENT' ? missingFfmpeg(name) : error);
    });
    child.on('close', (code) => {
      if (code === 0) resolve(Buffer.concat(output));
      else reject(new NsError(`${name} stopped with an error (${code}).`, { next: 'The last lines from the program are shown above.', details: errors.trim().split('\n').slice(-8).join('\n') }));
    });
    if (!feed) return;
    child.stdin.on('error', () => {});            // reported by "close"
    const closed = new Promise((next) => { child.once('close', next); });
    (async () => {
      for await (const chunk of feed) {
        if (child.exitCode !== null || child.stdin.destroyed) return;
        if (!child.stdin.write(chunk)) await Promise.race([new Promise((next) => { child.stdin.once('drain', next); }), closed]);
      }
      child.stdin.end();
    })().catch((error) => { child.kill(); reject(error); });
  });
}

export async function versionOf(name) {
  return (await run(name, ['-version'])).toString().split('\n')[0].replace(/ Copyright.*/, '').trim();
}

export async function probe(file) {
  const text = await run('ffprobe', ['-v', 'error', '-count_frames', '-show_streams', '-show_format', '-of', 'json', file]);
  const { streams, format } = JSON.parse(text.toString());
  const video = streams.find((stream) => stream.codec_type === 'video');
  const audio = streams.find((stream) => stream.codec_type === 'audio');
  if (!video) throw new NsError(`"${file}" contains no picture.`);
  return {
    frames: Number(video.nb_read_frames), width: video.width, height: video.height, pixelFormat: video.pix_fmt,
    codec: video.codec_name, colorSpace: video.color_space, colorRange: video.color_range,
    seconds: Number(video.duration ?? format.duration), bytes: Number(format.size), audio: audio ? audio.codec_name : null,
  };
}

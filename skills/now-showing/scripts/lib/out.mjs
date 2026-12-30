// The output folder. Everything the tool writes goes through here, and it only deletes what it made itself.
import { appendFileSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { NsError, EXIT } from './errors.mjs';

const MARKER = '.now-showing';

export class Output {
  constructor(folder) { this.root = resolve(folder); }

  open() {
    if (existsSync(this.root)) {
      if (!lstatSync(realpathSync(this.root)).isDirectory()) throw new NsError(`"${this.root}" is a file, not a folder.`, { next: 'Choose a folder with --out.', exit: EXIT.usage });
      const entries = readdirSync(this.root);
      if (entries.length && !entries.includes(MARKER)) {
        throw new NsError(`The folder "${this.root}" already holds other files.`, {
          next: 'Choose a new or empty folder with --out.', exit: EXIT.refused,
        });
      }
    } else mkdirSync(this.root, { recursive: true });
    this.root = realpathSync(this.root);
    if (!existsSync(join(this.root, MARKER))) writeFileSync(join(this.root, MARKER), 'Folder made by now-showing. Safe to delete.\n');
    return this;
  }

  exists() { return existsSync(join(this.root, MARKER)); }

  path(...parts) {
    const full = resolve(this.root, ...parts);
    const inside = relative(this.root, full);
    if (inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) throw new NsError(`"${full}" lies outside the output folder.`, { exit: EXIT.refused });
    // A link inside the folder must not lead out of it either.
    const there = (path) => { try { lstatSync(path); return true; } catch { return false; } };
    let known = full;
    while (!there(known)) known = dirname(known);
    let real = '..';                               // also for a link that leads nowhere yet
    try { real = relative(realpathSync(this.root), realpathSync(known)); } catch { /* stays outside */ }
    if (there(this.root) && known.startsWith(this.root) && (real === '..' || real.startsWith(`..${sep}`) || isAbsolute(real))) {
      throw new NsError(`"${known}" is a link that leads out of the output folder.`, { next: 'Delete the link or choose another folder with --out.', exit: EXIT.refused });
    }
    return full;
  }

  folder(...parts) { const full = this.path(...parts); mkdirSync(full, { recursive: true }); return full; }

  // Written next to the target first, so a crash never leaves half a file.
  write(path, data) {
    const full = this.path(path);
    mkdirSync(dirname(full), { recursive: true });
    const temporary = join(dirname(full), `.${basename(full)}.${process.pid}.tmp`);
    writeFileSync(temporary, data);
    for (let attempt = 0; ; attempt++) {
      try { renameSync(temporary, full); break; } catch (error) {
        if (attempt >= 20 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;   // Windows: somebody is reading it
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
      }
    }
    return full;
  }

  json(path, value) { return this.write(path, `${JSON.stringify(value, null, 2)}\n`); }
  append(path, line) { appendFileSync(this.path(path), line); }
  copy(from, to) { mkdirSync(dirname(this.path(to)), { recursive: true }); copyFileSync(from, this.path(to)); }

  read(path, fallback = null) {
    try { return JSON.parse(readFileSync(this.path(path), 'utf8')); } catch (error) {
      if (error instanceof NsError) throw error;
      return fallback;
    }
  }

  remove(path) {
    const full = this.path(path);
    if (full === this.root) throw new NsError('Refusing to delete the whole output folder.', { exit: EXIT.refused });
    rmSync(full, { recursive: true, force: true });
  }

  // --- permission to film, once per address -----------------------------------------------------
  // The folder is noted too, so a permission that came along with somebody else's files does not count.
  permit(url, given) {
    const { origin } = new URL(url);
    const permissions = this.read('permissions.json', {});
    if (permissions[origin]?.folder === this.root) return;
    if (!given) {
      throw new NsError(`Nobody has confirmed yet that ${origin} may be filmed.`, {
        next: 'Film only sites that are yours or that you have permission for. If that is the case, add --i-may-film-this once.',
        exit: EXIT.refused,
      });
    }
    permissions[origin] = { given: new Date().toISOString(), folder: this.root };
    this.json('permissions.json', permissions);
  }

  // --- one writer at a time ---------------------------------------------------------------------
  lock(path) {
    const file = this.path(path, '.lock');
    mkdirSync(dirname(file), { recursive: true });
    const owner = () => { try { return Number(readFileSync(file, 'utf8')); } catch { return 0; } };
    const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        writeFileSync(file, String(process.pid), { flag: 'wx' });
        const release = () => { if (owner() === process.pid) rmSync(file, { force: true }); };
        process.once('exit', release);
        return () => { process.off('exit', release); release(); };
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        const pid = owner();
        if (pid && pid !== process.pid && alive(pid)) {
          throw new NsError(`Another now-showing process (${pid}) is already working in "${dirname(file)}".`, { next: 'Wait for it, or watch it with "status".' });
        }
        rmSync(file, { force: true });
      }
    }
    throw new NsError('The output folder is locked.', { next: `Delete "${file}" if no other now-showing process is running.` });
  }
}

export const sha256 = (data) => createHash('sha256').update(data).digest('hex');
export const sha256File = (path) => sha256(readFileSync(path));
export const frameName = (n) => `${String(n).padStart(5, '0')}.jpg`;

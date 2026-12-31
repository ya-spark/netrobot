import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
  type FileHandle,
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  rm,
  stat,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { PluginFailure } from '@netro-runtime/contracts';
import { readable } from './extract.js';

/** A folder that documents are in. Nothing outside it is ever opened through it. */
export interface Place {
  id: string;
  /** Its real path, with no links in it. */
  root: string;
  /** NetroBot's own folder for a library, which holds what the person adds. */
  own: boolean;
}

export interface Found {
  /** From the place's folder, with "/" between the parts. */
  path: string;
  size: number;
  modified: number;
}

/** One folder, with the names of what is in it. */
export interface Look {
  folders: string[];
  files: Found[];
  /** How many files agents cannot read, by their kind. */
  others: number;
}

export const largestDocument = 25 * 1024 * 1024;
const mostFiles = 5000;
const mostEntries = 100_000;

const missing = () => new PluginFailure('not_found', 'That file does not exist.');
const outside = () => new PluginFailure('not_allowed', 'That is not a file in the library.');

/**
 * A name that means only itself. Hidden files are left out too, because that is where programs
 * keep their keys.
 */
export const plain = (name: string) =>
  name !== '' &&
  !name.startsWith('.') &&
  !/[/\\\p{Cc}]/u.test(name) &&
  // Windows takes these for something else.
  (process.platform !== 'win32' || !/:|[. ]$/.test(name));

/** Which folder this is, whatever name it was reached by. */
export async function identity(path: string): Promise<string | undefined> {
  const found = await stat(path, { bigint: true }).catch(() => undefined);
  return found && `${found.dev}/${found.ino}`;
}

/** Whether a real path is a folder, or anywhere inside it. */
export async function within(path: string, folder: string): Promise<boolean> {
  const wanted = await identity(folder);
  for (let at = path; ; at = dirname(at)) {
    if (at === folder || (wanted !== undefined && (await identity(at)) === wanted)) return true;
    if (at === dirname(at)) return false;
  }
}

/** Opens, lists and writes documents, and nothing else. `secret` is NetroBot's own data. */
export class Places {
  constructor(private readonly secret: string) {}

  /** Where a file is or would be. The folder it is in must be exactly where its name says. */
  private async at(place: Place, path: string): Promise<string> {
    const parts = path.split('/');
    if (!parts.every(plain)) throw outside();
    const root = await realpath(place.root).catch(() => undefined);
    if (root !== place.root) {
      throw new PluginFailure('not_found', `The folder ${place.root} is no longer there.`);
    }
    const full = join(root, ...parts);
    const folder = dirname(full);
    const real = await realpath(folder).catch(() => undefined);
    if (real === undefined) throw missing();
    // Something on the way is a link, so it leads somewhere the person did not choose.
    if (real !== folder) throw outside();
    if (!place.own && (await within(folder, this.secret))) throw outside();
    return full;
  }

  /** Opens a file that is really there, and not a link to another one. */
  private async open(place: Place, path: string): Promise<{ file: FileHandle; full: string }> {
    const full = await this.at(place, path);
    // Not waited for, in case it is a pipe that nothing writes to.
    const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
    const file = await open(full, flags).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ELOOP') throw outside();
      if (error.code === 'ENOENT') throw missing();
      throw new PluginFailure('failed', 'That file could not be opened.');
    });
    try {
      const opened = await file.stat({ bigint: true });
      const same = `${opened.dev}/${opened.ino}` === (await identity(full));
      if (!opened.isFile() || !same || (await realpath(full)) !== full) throw outside();
      return { file, full };
    } catch (error) {
      await file.close();
      throw error;
    }
  }

  async read(place: Place, path: string): Promise<Found & { bytes: Uint8Array | undefined }> {
    const { file } = await this.open(place, path);
    try {
      const { size, mtimeMs } = await file.stat();
      const bytes = size > largestDocument ? undefined : await file.readFile();
      return { path, size, modified: mtimeMs, bytes };
    } finally {
      await file.close();
    }
  }

  /** Makes a new file. One that is there already stays as it is. */
  async create(place: Place, path: string, content: string | Uint8Array): Promise<void> {
    const full = await this.at(place, path);
    const file = await open(full, 'wx', place.own ? 0o600 : 0o666).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'EEXIST') {
          throw new PluginFailure('invalid', 'There is already a file with that name.');
        }
        throw new PluginFailure('failed', `The file could not be saved (${error.code}).`);
      },
    );
    try {
      await file.writeFile(content);
      await file.sync();
    } finally {
      await file.close();
    }
  }

  /** Puts new text in a file that is there. It is never left half written. */
  async replace(place: Place, path: string, change: (text: string) => string): Promise<void> {
    const { file, full } = await this.open(place, path);
    const beside = join(dirname(full), `.netrobot-${randomUUID()}`);
    try {
      const { size, mode } = await file.stat();
      if (size > largestDocument) throw new PluginFailure('invalid', 'That file is too large.');
      let text: string;
      try {
        text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
          await file.readFile(),
        );
      } catch {
        throw new PluginFailure('invalid', 'That file is not plain text, so it was not changed.');
      }
      const changed = change(text);
      const copy = await open(beside, 'wx', mode & 0o777);
      try {
        await copy.writeFile(changed);
        await copy.sync();
      } finally {
        await copy.close();
      }
    } catch (error) {
      await rm(beside, { force: true });
      throw error;
    } finally {
      await file.close();
    }
    await rename(beside, full).catch(async (error: NodeJS.ErrnoException) => {
      await rm(beside, { force: true });
      throw new PluginFailure('failed', `The file could not be saved (${error.code}).`);
    });
  }

  /** Where a folder is, once it is sure to be in the place. */
  async folder(place: Place, folder: string): Promise<string> {
    return dirname(await this.at(place, folder === '' ? 'x' : `${folder}/x`));
  }

  /** What is in one folder, without what is in the folders inside it. */
  async look(place: Place, folder: string): Promise<Look> {
    const full = await this.folder(place, folder);
    const secret = place.own ? undefined : await identity(this.secret);
    const entries = await readdir(full, { withFileTypes: true }).catch(() => {
      throw new PluginFailure('not_allowed', 'NetroBot may not open that folder.');
    });
    const found: Look = { folders: [], files: [], others: 0 };
    for (const entry of entries) {
      if (!plain(entry.name)) continue;
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules') continue;
        if (secret !== undefined && (await identity(join(full, entry.name))) === secret) continue;
        found.folders.push(entry.name);
      } else if (entry.isFile()) {
        const about =
          readable(entry.name) && (await stat(join(full, entry.name)).catch(() => undefined));
        if (!about) found.others++;
        else found.files.push({ path: entry.name, size: about.size, modified: about.mtimeMs });
      }
    }
    return found;
  }

  /** Makes a folder. The one it goes in has to be there. */
  async makeFolder(place: Place, folder: string): Promise<void> {
    const full = await this.at(place, folder);
    await mkdir(full, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'EEXIST') {
        throw new PluginFailure('invalid', 'There is already something with that name.');
      }
      throw new PluginFailure('failed', `The folder could not be made (${error.code}).`);
    });
  }

  /** Deletes a folder with everything in it. */
  async removeFolder(place: Place, folder: string): Promise<void> {
    if (!place.own || folder === '') throw outside();
    await rm(await this.folder(place, folder), { recursive: true });
  }

  /** Every document in a place. Links, hidden files and NetroBot's own data are left out. */
  async list(place: Place): Promise<{ files: Found[]; more: boolean }> {
    if ((await realpath(place.root).catch(() => undefined)) !== place.root) {
      throw new PluginFailure('not_found', `The folder ${place.root} is no longer there.`);
    }
    const secret = place.own ? undefined : await identity(this.secret);
    const files: Found[] = [];
    const folders = [''];
    let entries = 0;
    for (let folder = folders.shift(); folder !== undefined; folder = folders.shift()) {
      const full = join(place.root, ...folder.split('/'));
      if (secret !== undefined && (await identity(full)) === secret) continue;
      // One folder that may not be opened does not hide the others.
      for (const entry of await readdir(full, { withFileTypes: true }).catch(() => [])) {
        if (++entries > mostEntries) return { files, more: true };
        if (!plain(entry.name)) continue;
        const path = folder === '' ? entry.name : `${folder}/${entry.name}`;
        if (entry.isDirectory() && entry.name !== 'node_modules') folders.push(path);
        if (!entry.isFile() || !readable(entry.name)) continue;
        if (files.length === mostFiles) return { files, more: true };
        const found = await stat(join(full, entry.name)).catch(() => undefined);
        if (found) files.push({ path, size: found.size, modified: found.mtimeMs });
      }
    }
    return { files, more: false };
  }
}

import { posix } from 'node:path';
import { unzipSync } from 'fflate';
import { every, readXml, type XmlNode } from './xml.js';

const mostUnpacked = 150 * 1024 * 1024;
const mostText = 40 * 1024 * 1024;

/** With words for the person. */
export const bad = (message: string) => Object.assign(new Error(message), { statusCode: 400 });

export type Files = Record<string, Uint8Array>;

/** Opens an Office file with a limit, so that a small one cannot fill the memory. */
export function unpacked(bytes: Uint8Array, program: string, needs: string): Files {
  const a = `${/^[AEIOU]/.test(program) ? 'an' : 'a'} ${program}`;
  let size = 0;
  let isTooLarge = false;
  let files: Files;
  try {
    files = unzipSync(bytes, {
      filter: ({ name, originalSize }) => {
        size += originalSize;
        isTooLarge ||= size > mostUnpacked || (name.endsWith('.xml') && originalSize > mostText);
        return !isTooLarge;
      },
    });
  } catch {
    throw bad(`It could not be opened as ${a} file. It may have a password.`);
  }
  if (isTooLarge) throw bad('That file is too large.');
  if (!files[needs]) throw bad(`That is not ${a} file.`);
  return files;
}

export const read = (files: Files, path: string): XmlNode | undefined =>
  files[path] && readXml(new TextDecoder().decode(files[path]));

/** What a part of the file points to, by the id it uses for it. */
export function links(files: Files, path: string) {
  const { dir, base } = posix.parse(path);
  const found = read(files, `${dir}/_rels/${base}.rels`);
  return every(found, 'Relationship')
    .filter(({ attrs }) => attrs['TargetMode'] !== 'External')
    .map(({ attrs }) => {
      const target = attrs['Target'] ?? '';
      return {
        id: attrs['Id'] ?? '',
        type: (attrs['Type'] ?? '').replace(/^.*\//, ''),
        path: target.startsWith('/') ? target.slice(1) : posix.join(dir, target),
      };
    });
}

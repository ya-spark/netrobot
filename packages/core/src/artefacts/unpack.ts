import { unzipSync } from 'fflate';

const mostUnpacked = 150 * 1024 * 1024;
const mostText = 40 * 1024 * 1024;

/** With words for the person. */
export const bad = (message: string) => Object.assign(new Error(message), { statusCode: 400 });

/** Opens an Office file with a limit, so that a small one cannot fill the memory. */
export function unpacked(
  bytes: Uint8Array,
  program: string,
  needs: string,
): Record<string, Uint8Array> {
  let size = 0;
  let isTooLarge = false;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter: ({ name, originalSize }) => {
        size += originalSize;
        isTooLarge ||= size > mostUnpacked || (name.endsWith('.xml') && originalSize > mostText);
        return !isTooLarge;
      },
    });
  } catch {
    throw bad(`It could not be opened as a ${program} file. It may have a password.`);
  }
  if (isTooLarge) throw bad('That file is too large.');
  if (!files[needs]) throw bad(`That is not a ${program} file.`);
  return files;
}

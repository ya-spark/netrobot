export interface Picture {
  type: string;
  bytes: Uint8Array;
}

const begins = (bytes: Uint8Array, at: number, text: string) =>
  [...text].every((letter, n) => bytes[at + n] === letter.charCodeAt(0));

/** What kind of picture it is, from what is in it and not from its name. */
export function pictureType(bytes: Uint8Array): string | undefined {
  if (begins(bytes, 0, '\x89PNG\r\n')) return 'image/png';
  if (begins(bytes, 0, '\xff\xd8\xff')) return 'image/jpeg';
  if (begins(bytes, 0, 'GIF8')) return 'image/gif';
  return undefined;
}

/** How wide and high it is, in pixels. */
export function pictureSize({ type, bytes }: Picture): { width: number; height: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const unknown = { width: 600, height: 400 };
  try {
    if (type === 'image/png') return { width: view.getUint32(16), height: view.getUint32(20) };
    if (type === 'image/gif') {
      return { width: view.getUint16(6, true), height: view.getUint16(8, true) };
    }
    if (type === 'image/jpeg') {
      for (let at = 2; at < bytes.length;) {
        const mark = view.getUint8(at + 1);
        // The parts that begin a picture. The others with these numbers are tables.
        if (mark >= 0xc0 && mark <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(mark)) {
          return { height: view.getUint16(at + 5), width: view.getUint16(at + 7) };
        }
        at += 2 + view.getUint16(at + 2);
      }
    }
  } catch {
    // It ends too early.
  }
  return unknown;
}

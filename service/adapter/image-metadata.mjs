// Pure-JS imageMetadataGetter for zca-js (no sharp — native builds are
// fragile on Termux/Android). Parses PNG IHDR and JPEG SOF headers only;
// returns { width, height, size } or null for anything else.
import { readFile, stat } from 'node:fs/promises';

export function parseImageMetadata(bytes, size = bytes?.length ?? 0) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? []);
  // PNG: 8-byte signature, IHDR width/height big-endian at 16/20.
  if (b.length >= 24
    && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47
    && String.fromCharCode(b[12], b[13], b[14], b[15]) === 'IHDR') {
    const u32 = (o) => (b[o] * 2 ** 24 + b[o + 1] * 2 ** 16 + b[o + 2] * 2 ** 8 + b[o + 3]) >>> 0;
    const width = u32(16); const height = u32(20);
    return width && height ? { width, height, size } : null;
  }
  // JPEG: walk markers to a Start-Of-Frame segment (C0-CF except C4/C8/CC).
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let off = 2;
    while (off + 4 <= b.length) {
      if (b[off] !== 0xff) { off += 1; continue; }
      const marker = b[off + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        off += 2; continue; // standalone markers carry no length
      }
      const len = (b[off + 2] << 8) + b[off + 3];
      if (len < 2 || off + 2 + len > b.length) return null;
      const isSof = marker >= 0xc0 && marker <= 0xcf
        && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isSof) {
        if (len < 7) return null;
        const height = (b[off + 5] << 8) + b[off + 6];
        const width = (b[off + 7] << 8) + b[off + 8];
        return width && height ? { width, height, size } : null;
      }
      if (marker === 0xda) return null; // start of scan before any SOF
      off += 2 + len;
    }
    return null;
  }
  // GIF: logical screen size little-endian at 6/8.
  if (b.length >= 10 && String.fromCharCode(...b.slice(0, 4)) === 'GIF8') {
    const width = b[6] + (b[7] << 8);
    const height = b[8] + (b[9] << 8);
    return width && height ? { width, height, size } : null;
  }
  return null;
}

export async function imageMetadataGetter(filePath) {
  try {
    const [bytes, info] = await Promise.all([readFile(filePath), stat(filePath)]);
    return parseImageMetadata(bytes, info.size);
  } catch {
    return null;
  }
}

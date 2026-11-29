import decodeBmp from 'decode-bmp';
import sharp from 'sharp';

export const MAX_ICO_BYTES = 2 * 1024 * 1024;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export function isIcoImage(bytes: Buffer): boolean {
  return bytes.length >= 6 && bytes.readUInt32LE(0) === 0x00010000;
}

export function isIcoMime(mime?: string): boolean {
  return mime === 'image/x-icon' || mime === 'image/vnd.microsoft.icon' || mime === 'image/ico';
}

/** Select the highest-resolution icon frame. Directory dimensions are bounded to 256x256. */
export async function convertIcoToPng(bytes: Buffer): Promise<Buffer> {
  if (!isIcoImage(bytes) || bytes.length > MAX_ICO_BYTES) throw new Error('Invalid ICO image');
  const count = bytes.readUInt16LE(4);
  const directoryEnd = 6 + 16 * count;
  if (!count || count > 256 || directoryEnd > bytes.length) throw new Error('Invalid ICO directory');

  const frames = Array.from({ length: count }, (_, i) => {
    const pos = 6 + 16 * i;
    const width = bytes[pos] || 256;
    const height = bytes[pos + 1] || 256;
    return { width, height, area: width * height, depth: bytes.readUInt16LE(pos + 6),
      size: bytes.readUInt32LE(pos + 8), offset: bytes.readUInt32LE(pos + 12) };
  }).sort((a, b) => b.area - a.area || b.depth - a.depth);
  for (const { offset, size, width, height } of frames) {
    if (offset < directoryEnd || size < 24 || offset + size > bytes.length) continue;
    const frame = bytes.subarray(offset, offset + size);
    if (frame.subarray(0, 8).equals(pngSignature)) {
      if (frame.readUInt32BE(16) !== width || frame.readUInt32BE(20) !== height) continue;
      return sharp(frame, { limitInputPixels: width * height }).png().toBuffer();
    }
    // DIB stores twice the image height (color bitmap followed by transparency mask).
    if (size < 40 || frame.readUInt32LE(0) < 40 || frame.readInt32LE(4) !== width
      || frame.readInt32LE(8) !== height * 2 || frame.readUInt32LE(16) !== 0) continue;
    const bitmap = decodeBmp(frame, { icon: true, width, height });
    return sharp(Buffer.from(bitmap.data), { raw: { width, height, channels: 4 } }).png().toBuffer();
  }
  throw new Error('Unsupported ICO image frames');
}

export async function normalizeInlineIcon(source: string): Promise<string> {
  // Check the encoded ICONDIR signature too: some uploaders label ICO as JPEG.
  const header = /^data:image\/[\w.+-]+;base64,(?=AAABA)/.exec(source);
  if (!header) return source;
  const encoded = source.slice(header[0].length);
  if (!isIcoImage(Buffer.from(encoded.slice(0, 8), 'base64'))) return source;
  if (Buffer.byteLength(encoded, 'base64') > MAX_ICO_BYTES) throw new Error('ICO image too large');
  const png = await convertIcoToPng(Buffer.from(encoded, 'base64'));
  return `data:image/png;base64,${png.toString('base64')}`;
}

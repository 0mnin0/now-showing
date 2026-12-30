// Small picture helpers without dependencies: is an image animated, and how much do two shots differ.
import { inflateSync } from 'node:zlib';

export function animatedKind(buffer) {
  if (buffer.length < 32) return null;
  const head = buffer.subarray(0, 12).toString('latin1');
  if (head.startsWith('GIF8')) {
    let frames = 0;
    for (let i = 13; (i = buffer.indexOf('\x21\xf9\x04', i, 'latin1')) !== -1; i += 3) if (++frames > 1) return 'GIF';
    return null;
  }
  if (head.startsWith('RIFF') && head.endsWith('WEBP')) {
    return buffer.toString('latin1', 12, 16) === 'VP8X' && (buffer[20] & 0x02) ? 'WebP' : null;
  }
  if (buffer.readUInt32BE(0) === 0x89504e47) {
    for (let at = 8; at + 8 <= buffer.length; at += 12 + buffer.readUInt32BE(at)) {
      const type = buffer.toString('latin1', at + 4, at + 8);
      if (type === 'acTL') return 'APNG';
      if (type === 'IDAT') return null;
    }
    return null;
  }
  if (buffer.toString('latin1', 4, 12) === 'ftypavis') return 'AVIF';
  return null;
}

// Reads the PNG files Chrome writes (8 bit, RGB or RGBA, not interlaced) into grey values.
export function decodePng(buffer) {
  const parts = [];
  let width; let height; let channels;
  for (let at = 8; at < buffer.length;) {
    const length = buffer.readUInt32BE(at);
    const type = buffer.toString('latin1', at + 4, at + 8);
    const body = buffer.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0); height = body.readUInt32BE(4);
      channels = { 2: 3, 6: 4 }[body[9]];
      if (body[8] !== 8 || !channels || body[12]) throw new Error('unexpected PNG format');
    } else if (type === 'IDAT') parts.push(body);
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(parts));
  const stride = width * channels;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const from = y * (stride + 1) + 1;
    const to = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? pixels[to + x - channels] : 0;
      const b = y ? pixels[to + x - stride] : 0;
      const c = x >= channels && y ? pixels[to + x - stride - channels] : 0;
      let add = 0;
      if (filter === 1) add = a;
      else if (filter === 2) add = b;
      else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c);
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      pixels[to + x] = (raw[from + x] + add) & 255;
    }
  }
  const grey = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < grey.length; i++, p += channels) {
    grey[i] = (pixels[p] * 77 + pixels[p + 1] * 150 + pixels[p + 2] * 29) >> 8;
  }
  return { width, height, channels, pixels, grey };
}

// Mean difference in brightness, 0 to 100.
export function difference(a, b) {
  if (a.grey.length !== b.grey.length) return 100;
  let sum = 0;
  for (let i = 0; i < a.grey.length; i++) sum += Math.abs(a.grey[i] - b.grey[i]);
  return (sum / a.grey.length / 255) * 100;
}

// Spread of brightness, 0 (one flat colour) to 100.
export function detail(image) {
  let sum = 0; let squares = 0;
  for (const value of image.grey) { sum += value; squares += value * value; }
  const mean = sum / image.grey.length;
  return (Math.sqrt(Math.max(0, squares / image.grey.length - mean * mean)) / 127.5) * 100;
}

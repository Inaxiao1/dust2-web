// Only change embedded WebP payloads. Preserve offsets of geometry, animation,
// and Meshopt streams. Zstd represents the unused zero padding compactly.
export async function compressModelTextures(glb, width = 768) {
  const {default: sharp} = await import('sharp');
  const n = glb.readUInt32LE(12);
  const doc = JSON.parse(glb.toString('utf8', 20, 20 + n));
  const start = 28 + n;
  const out = Buffer.from(glb);
  const seen = new Set();
  let changed = false;
  for (const image of doc.images || []) {
    if (image.mimeType !== 'image/webp' || seen.has(image.bufferView)) continue;
    seen.add(image.bufferView);
    const view = doc.bufferViews[image.bufferView];
    if (view.buffer !== 0 || view.byteLength < 12000 || view.extensions) continue;
    const offset = start + (view.byteOffset || 0);
    const end = offset + view.byteLength;
    const src = glb.subarray(offset, end);
    const packed = await sharp(src)
      .resize({width, height:width, fit:'inside', withoutEnlargement:true})
      .webp({quality:78, alphaQuality:100, effort:4}).toBuffer();
    if (packed.length >= src.length) continue;
    packed.copy(out, offset);
    out.fill(0, offset + packed.length, end);
    view.byteLength = packed.length;
    changed = true;
  }
  if (!changed) return glb;
  const json = Buffer.from(JSON.stringify(doc));
  const length = Math.ceil(json.length / 4) * 4;
  const result = Buffer.concat([out.subarray(0, 20), json, Buffer.alloc(length - json.length, 32), out.subarray(20 + n)]);
  result.writeUInt32LE(result.length, 8);
  result.writeUInt32LE(length, 12);
  return result;
}

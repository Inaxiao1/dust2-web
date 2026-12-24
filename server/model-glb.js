import { isDeepStrictEqual } from 'node:util';

const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;
const align = (n) => Math.ceil(n / 4) * 4;

// The offline pipeline supplies GLB 2 with one embedded buffer. Leave other
// variants untouched, including models with external resources or extensions.
export function readModelGlb(bytes) {
  if (
    !Buffer.isBuffer(bytes) ||
    bytes.length < 28 ||
    bytes.readUInt32LE(0) !== 0x46546c67 ||
    bytes.readUInt32LE(4) !== 2 ||
    bytes.readUInt32LE(8) !== bytes.length ||
    bytes.readUInt32LE(16) !== JSON_CHUNK
  )
    return null;
  const end = 20 + bytes.readUInt32LE(12);
  if (
    end % 4 !== 0 ||
    bytes.length % 4 !== 0 ||
    end + 8 > bytes.length ||
    bytes.readUInt32LE(end + 4) !== BIN_CHUNK ||
    end + 8 + bytes.readUInt32LE(end) !== bytes.length
  )
    return null;
  let doc;
  try {
    doc = JSON.parse(bytes.subarray(20, end));
  } catch {
    return null;
  }
  const data = bytes.subarray(end + 8);
  const buffer = doc?.buffers?.[0];
  if (
    doc?.asset?.version !== '2.0' ||
    !Array.isArray(doc.buffers) ||
    doc.buffers.length !== 1 ||
    !Number.isSafeInteger(buffer?.byteLength) ||
    buffer.byteLength <= 0 ||
    buffer.uri != null ||
    align(buffer.byteLength) !== data.length
  )
    return null;
  return { doc, data };
}

// Rebuild headers and padding once at server startup. Never change the source file.
export function writeModelGlb(doc, parts) {
  const length = parts.reduce((sum, part) => sum + part.length, 0);
  if (doc.buffers[0].byteLength !== length) throw Error('Model buffer length mismatch');
  const json = Buffer.from(JSON.stringify(doc));
  const size = align(json.length);
  const output = Buffer.alloc(28 + size + align(length));
  output.writeUInt32LE(0x46546c67, 0);
  output.writeUInt32LE(2, 4);
  output.writeUInt32LE(output.length, 8);
  output.writeUInt32LE(size, 12);
  output.writeUInt32LE(JSON_CHUNK, 16);
  json.copy(output, 20);
  output.fill(32, 20 + json.length, 20 + size);
  output.writeUInt32LE(align(length), 20 + size);
  output.writeUInt32LE(BIN_CHUNK, 24 + size);
  let offset = 28 + size;
  for (const part of parts) offset += part.copy(output, offset);
  return output;
}

function partOf(file, index) {
  const view = file.doc.bufferViews?.[index];
  if (view?.buffer !== 0 || !Number.isInteger(view.byteLength) || view.byteLength <= 0) return null;
  const start = view.byteOffset ?? 0;
  if (!Number.isInteger(start) || start < 0 || start + view.byteLength > file.doc.buffers[0].byteLength)
    return null;
  return file.data.subarray(start, start + view.byteLength);
}

function materialLayout(doc) {
  if (
    doc.extensionsUsed ||
    doc.extensionsRequired ||
    doc.meshes?.length !== 1 ||
    doc.meshes[0]?.primitives?.length !== 1 ||
    doc.materials?.length !== 1 ||
    !Array.isArray(doc.images) ||
    !doc.images.length ||
    !Array.isArray(doc.bufferViews) ||
    !doc.bufferViews.length ||
    !Array.isArray(doc.accessors) ||
    !doc.accessors.length ||
    !Array.isArray(doc.textures) ||
    !doc.textures.length
  )
    return null;
  const primitive = doc.meshes[0].primitives[0];
  if (primitive?.material !== 0 || !primitive.attributes || primitive.targets || primitive.extensions)
    return null;
  const attrs = Object.keys(primitive.attributes).sort();
  if (
    !attrs.includes('POSITION') ||
    !attrs.includes('JOINTS_0') ||
    !attrs.includes('WEIGHTS_0') ||
    (primitive.mode ?? 4) !== 4 ||
    !doc.skins?.length ||
    !doc.materials[0]
  )
    return null;
  return { materials: doc.materials, textures: doc.textures, samplers: doc.samplers, attrs };
}

// Derive a second view only when one material is exactly reusable. Preserve
// every vertex, skin, pose and animation sample. Images are owned by the base.
export function sharedMaterialRig(base, variant) {
  const source = readModelGlb(base),
    view = readModelGlb(variant);
  if (!source || !view) return null;
  const a = source.doc,
    b = view.doc;
  const layout = materialLayout(b);
  if (!layout || !isDeepStrictEqual(materialLayout(a), layout) || a.images.length !== b.images.length)
    return null;
  for (const [i, image] of b.images.entries()) {
    const original = a.images[i];
    if (
      !image ||
      !original ||
      image.uri ||
      original.uri ||
      !image.mimeType ||
      image.mimeType !== original.mimeType
    )
      return null;
    const part = partOf(view, image.bufferView),
      other = partOf(source, original.bufferView);
    if (!part || !other || !part.equals(other)) return null;
  }
  const images = new Set(b.images.map((image) => image.bufferView));
  const mapping = new Map(),
    parts = [],
    kept = [];
  let length = 0;
  for (const [i, v] of b.bufferViews.entries()) {
    if (images.has(i)) continue;
    const part = partOf(view, i);
    if (!part) return null;
    mapping.set(i, kept.length);
    kept.push({ ...v, byteOffset: length });
    parts.push(part);
    if (align(part.length) !== part.length) parts.push(Buffer.alloc(align(part.length) - part.length));
    length += align(part.length);
  }
  for (const accessor of b.accessors) {
    if (!accessor || accessor.sparse || !mapping.has(accessor.bufferView)) return null;
    accessor.bufferView = mapping.get(accessor.bufferView);
  }
  delete b.images;
  delete b.textures;
  delete b.samplers;
  delete b.materials;
  delete b.meshes[0].primitives[0].material;
  b.bufferViews = kept;
  b.buffers[0].byteLength = length;
  const rig = writeModelGlb(b, parts);
  return rig.length < variant.length ? rig : null;
}

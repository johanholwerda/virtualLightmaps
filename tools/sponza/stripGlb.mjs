// A .glb with only what the app reads: the geometry and the normal maps. The other textures of the materials (base
// color, metallic roughness, occlusion, emissive) are taken out of the materials, and their images out of the file.
// Everything else of the json is kept as it is: the factors of the materials, their alphaMode, the nodes.
//
//   node tools/sponza/stripGlb.mjs <in.glb> <out.glb>
//
// Made for src/irradianceCache/data/sponza/sponza.glb from sponza-png.glb of https://github.com/Ludicon/sponza-gltf, see
// the README.md next to it
import fs from 'node:fs';

const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error('usage: node tools/sponza/stripGlb.mjs <in.glb> <out.glb>');

const GLB_MAGIC = 0x46546C67, CHUNK_JSON = 0x4E4F534A, CHUNK_BIN = 0x004E4942;
const glb = fs.readFileSync(input);
if (glb.readUInt32LE(0) != GLB_MAGIC) throw new Error(`${input}: not a .glb`);
let json = null, bin = null;
for (let offset = 12; offset + 8 <= glb.length;) {
  const length = glb.readUInt32LE(offset), type = glb.readUInt32LE(offset + 4);
  const data = glb.subarray(offset + 8, offset + 8 + length);
  if (type == CHUNK_JSON) json = JSON.parse(data.toString('utf8'));
  else if (type == CHUNK_BIN && !bin) bin = data;
  offset += 8 + length + ((4 - length % 4) % 4);
}
if (!json || !bin) throw new Error(`${input}: no JSON or BIN chunk`);
if ((json.buffers ?? []).length != 1) throw new Error(`${input}: only a single buffer is supported`);

//the materials keep their normalTexture only
const keptTextures = [];
const textureIndex = new Map();
const keepTexture = (index) => {
  if (!textureIndex.has(index)) textureIndex.set(index, keptTextures.push(json.textures[index]) - 1);
  return textureIndex.get(index);
};
for (const material of json.materials ?? []) {
  delete material.occlusionTexture;
  delete material.emissiveTexture;
  if (material.pbrMetallicRoughness) {
    delete material.pbrMetallicRoughness.baseColorTexture;
    delete material.pbrMetallicRoughness.metallicRoughnessTexture;
  }
  if (material.normalTexture) material.normalTexture.index = keepTexture(material.normalTexture.index);
}

//the images of the kept textures
const keptImages = [];
const imageIndex = new Map();
for (const texture of keptTextures) {
  if (!imageIndex.has(texture.source)) imageIndex.set(texture.source, keptImages.push(json.images[texture.source]) - 1);
  texture.source = imageIndex.get(texture.source);
}
json.textures = keptTextures;
json.images = keptImages;
if (json.samplers) {
  const used = [...new Set(keptTextures.map(t => t.sampler).filter(s => s !== undefined))];
  json.samplers = used.map(s => json.samplers[s]);
  for (const texture of keptTextures) if (texture.sampler !== undefined) texture.sampler = used.indexOf(texture.sampler);
}

//the buffer views still in use (by the accessors, the images and sparse accessors), packed into a new buffer, 4 byte
//aligned (the alignment the accessors need)
const usedViews = new Set();
for (const accessor of json.accessors ?? []) {
  if (accessor.bufferView !== undefined) usedViews.add(accessor.bufferView);
  if (accessor.sparse) {
    usedViews.add(accessor.sparse.indices.bufferView);
    usedViews.add(accessor.sparse.values.bufferView);
  }
}
for (const image of keptImages) if (image.bufferView !== undefined) usedViews.add(image.bufferView);
const viewIndex = new Map();
const views = [], parts = [];
let length = 0;
[...usedViews].sort((a, b) => a - b).forEach(index => {
  const view = json.bufferViews[index];
  const data = bin.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength);
  const padding = (4 - length % 4) % 4;
  if (padding) parts.push(Buffer.alloc(padding));
  length += padding;
  viewIndex.set(index, views.push({...view, byteOffset: length}) - 1);
  parts.push(data);
  length += data.length;
});
for (const accessor of json.accessors ?? []) {
  if (accessor.bufferView !== undefined) accessor.bufferView = viewIndex.get(accessor.bufferView);
  if (accessor.sparse) {
    accessor.sparse.indices.bufferView = viewIndex.get(accessor.sparse.indices.bufferView);
    accessor.sparse.values.bufferView = viewIndex.get(accessor.sparse.values.bufferView);
  }
}
for (const image of keptImages) if (image.bufferView !== undefined) image.bufferView = viewIndex.get(image.bufferView);
json.bufferViews = views;
json.buffers[0].byteLength = length;

//the chunks, padded to 4 bytes: the json with spaces, the binary with zeros
const pad = (data, byte) => Buffer.concat([data, Buffer.alloc((4 - data.length % 4) % 4, byte)]);
const jsonChunk = pad(Buffer.from(JSON.stringify(json), 'utf8'), 0x20);
const binChunk = pad(Buffer.concat(parts), 0);
const header = Buffer.alloc(12);
header.writeUInt32LE(GLB_MAGIC, 0);
header.writeUInt32LE(2, 4);
header.writeUInt32LE(12 + 8 + jsonChunk.length + 8 + binChunk.length, 8);
const chunkHeader = (data, type) => {
  const h = Buffer.alloc(8);
  h.writeUInt32LE(data.length, 0);
  h.writeUInt32LE(type, 4);
  return h;
};
fs.writeFileSync(output, Buffer.concat([header, chunkHeader(jsonChunk, CHUNK_JSON), jsonChunk, chunkHeader(binChunk, CHUNK_BIN), binChunk]));
console.log(`${output}: ${keptImages.length} images (normal maps), ${(glb.length / 1e6).toFixed(1)} MB -> ${((12 + 16 + jsonChunk.length + binChunk.length) / 1e6).toFixed(1)} MB`);

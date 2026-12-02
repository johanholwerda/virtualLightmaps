//the chunks of a .glb, and the accessor types. After GLBLoader of the samsungFold project, without its WebGL meshes,
//materials, skins and animations: only the geometry of the triangles
const GLB_MAGIC = 0x46546c67; // 'glTF'
const CHUNK_JSON = 0x4e4f534a; // 'JSON'
const CHUNK_BIN = 0x004e4942; // 'BIN\0'

const COMPONENT_TYPES: { [type: number]: Int8ArrayConstructor | Uint8ArrayConstructor | Int16ArrayConstructor | Uint16ArrayConstructor | Uint32ArrayConstructor | Float32ArrayConstructor } = {
  5120: Int8Array,
  5121: Uint8Array,
  5122: Int16Array,
  5123: Uint16Array,
  5125: Uint32Array,
  5126: Float32Array,
};

const COMPONENT_COUNTS: { [type: string]: number } = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT4: 16,
};

const MODE_TRIANGLES = 4;

/*
The triangles of all the meshes of a .glb in one list, in the space of the scene: the transforms of the nodes are applied.
Every triangle keeps the index of its glTF material. Only indexed or plain triangle lists with POSITION, NORMAL and
TEXCOORD_0, no Draco or other compression. TANGENT is optional: the vertices of a primitive without it get a tangent of
0, see tangents
 */
export default class GLBGeometry {
  public positions: Float32Array;
  public normals: Float32Array;
  public uvs: Float32Array;
  //the glTF TANGENT of every vertex in the space of the scene: xyz the tangent, w the handedness of the bitangent (1 or
  //-1, cross(normal, tangent) * w). All 0 for the vertices of a primitive without TANGENT
  public tangents: Float32Array;
  public indices: Uint32Array;
  //the glTF material of every triangle
  public triangleMaterials: Uint32Array;
  //the materials of the json, for their alphaMode and such
  public materials: any[];
  //the json and the binary chunk of the .glb, for its images: see getImage
  public readonly json: any;
  private readonly bin: Uint8Array;

  //skipMaterial: the triangles of the materials it returns true for are left out
  constructor(glb: ArrayBuffer, skipMaterial: (material: any, index: number) => boolean = () => false) {
    const {json, bin} = GLBGeometry.parse(glb);
    this.json = json;
    this.bin = bin;
    this.materials = json.materials ?? [];

    const accessor = (index: number): { data: ArrayLike<number>, size: number, count: number } => {
      const a = json.accessors[index];
      const size = COMPONENT_COUNTS[a.type];
      const Type = COMPONENT_TYPES[a.componentType];
      if (a.bufferView === undefined || a.sparse) throw new Error('GLBGeometry: sparse accessors are not supported');
      const view = json.bufferViews[a.bufferView];
      const offset = bin.byteOffset + (view.byteOffset ?? 0) + (a.byteOffset ?? 0);
      const stride = view.byteStride ?? 0;
      const packed = size * Type.BYTES_PER_ELEMENT;
      if (stride && stride != packed) {
        //interleaved: copied out element by element
        const data = new Type(a.count * size);
        for (let i = 0; i < a.count; i++) {
          data.set(new Type(bin.buffer, offset + i * stride, size), i * size);
        }
        return {data, size, count: a.count};
      }
      //copied, so it doesn't have to be aligned in the buffer
      return {data: new Type(bin.buffer.slice(offset, offset + a.count * packed)), size, count: a.count};
    };

    type Primitive = { primitive: any, matrix: Float64Array };
    const primitives: Primitive[] = [];
    const visit = (nodeIndex: number, parent: Float64Array) => {
      const node = json.nodes[nodeIndex];
      const matrix = multiply(parent, getNodeMatrix(node));
      if (node.mesh !== undefined) {
        for (const primitive of json.meshes[node.mesh].primitives) {
          if ((primitive.mode ?? MODE_TRIANGLES) != MODE_TRIANGLES) continue;
          if (primitive.extensions) throw new Error('GLBGeometry: compressed primitives are not supported');
          if (primitive.material !== undefined && skipMaterial(this.materials[primitive.material], primitive.material)) continue;
          primitives.push({primitive, matrix});
        }
      }
      for (const child of node.children ?? []) visit(child, matrix);
    };
    const scene = json.scenes[json.scene ?? 0];
    for (const node of scene.nodes) visit(node, identity());

    let vertexCount = 0, indexCount = 0;
    for (const {primitive} of primitives) {
      const count = json.accessors[primitive.attributes.POSITION].count;
      vertexCount += count;
      indexCount += primitive.indices !== undefined ? json.accessors[primitive.indices].count : count;
    }
    this.positions = new Float32Array(vertexCount * 3);
    this.normals = new Float32Array(vertexCount * 3);
    this.uvs = new Float32Array(vertexCount * 2);
    this.tangents = new Float32Array(vertexCount * 4);
    this.indices = new Uint32Array(indexCount);
    this.triangleMaterials = new Uint32Array(indexCount / 3);

    let vertexOffset = 0, indexOffset = 0;
    for (const {primitive, matrix} of primitives) {
      const attributes = primitive.attributes;
      if (attributes.NORMAL === undefined || attributes.TEXCOORD_0 === undefined) {
        throw new Error('GLBGeometry: a primitive without NORMAL or TEXCOORD_0');
      }
      const position = accessor(attributes.POSITION);
      const normal = accessor(attributes.NORMAL);
      const uv = accessor(attributes.TEXCOORD_0);
      if (uv.data instanceof Float32Array == false) throw new Error('GLBGeometry: only float TEXCOORD_0 is supported');
      const tangent = attributes.TANGENT !== undefined ? accessor(attributes.TANGENT) : null;
      if (tangent && tangent.data instanceof Float32Array == false) throw new Error('GLBGeometry: only float TANGENT is supported');
      const normalMatrix = getNormalMatrix(matrix);
      const mirror = getDeterminantSign(matrix);
      const m = matrix, n = normalMatrix;
      for (let i = 0; i < position.count; i++) {
        const x = position.data[i * 3], y = position.data[i * 3 + 1], z = position.data[i * 3 + 2];
        const o = (vertexOffset + i) * 3;
        this.positions[o] = m[0] * x + m[4] * y + m[8] * z + m[12];
        this.positions[o + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
        this.positions[o + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
        const nx = normal.data[i * 3], ny = normal.data[i * 3 + 1], nz = normal.data[i * 3 + 2];
        const tx = n[0] * nx + n[3] * ny + n[6] * nz;
        const ty = n[1] * nx + n[4] * ny + n[7] * nz;
        const tz = n[2] * nx + n[5] * ny + n[8] * nz;
        const length = Math.hypot(tx, ty, tz) || 1;
        this.normals[o] = tx / length;
        this.normals[o + 1] = ty / length;
        this.normals[o + 2] = tz / length;
        if (tangent) {
          //a direction along the surface: by the matrix itself, not the normal matrix. A mirroring node flips the
          //bitangent, which is cross(normal, tangent) * w
          const ax = tangent.data[i * 4], ay = tangent.data[i * 4 + 1], az = tangent.data[i * 4 + 2];
          const bx = m[0] * ax + m[4] * ay + m[8] * az;
          const by = m[1] * ax + m[5] * ay + m[9] * az;
          const bz = m[2] * ax + m[6] * ay + m[10] * az;
          const tangentLength = Math.hypot(bx, by, bz) || 1;
          const t = (vertexOffset + i) * 4;
          this.tangents[t] = bx / tangentLength;
          this.tangents[t + 1] = by / tangentLength;
          this.tangents[t + 2] = bz / tangentLength;
          this.tangents[t + 3] = (tangent.data[i * 4 + 3] < 0 ? -1 : 1) * mirror;
        }
      }
      this.uvs.set(uv.data as Float32Array, vertexOffset * 2);

      const firstTriangle = indexOffset / 3;
      if (primitive.indices !== undefined) {
        const indices = accessor(primitive.indices).data;
        for (let i = 0; i < indices.length; i++) this.indices[indexOffset + i] = indices[i] + vertexOffset;
        indexOffset += indices.length;
      } else {
        for (let i = 0; i < position.count; i++) this.indices[indexOffset + i] = vertexOffset + i;
        indexOffset += position.count;
      }
      this.triangleMaterials.fill(primitive.material ?? 0, firstTriangle, indexOffset / 3);
      vertexOffset += position.count;
    }
  }

  //the encoded file of a glTF image (a png or a jpeg), for createImageBitmap. Only images in the binary chunk
  public getImage(imageIndex: number): Blob {
    return GLBGeometry.getImage(this.json, this.bin, imageIndex);
  }

  public static getImage(json: any, bin: Uint8Array, imageIndex: number): Blob {
    const image = json.images[imageIndex];
    if (image.bufferView === undefined) throw new Error('GLBGeometry: only images in the .glb are supported');
    const view = json.bufferViews[image.bufferView];
    const offset = bin.byteOffset + (view.byteOffset ?? 0);
    return new Blob([bin.buffer.slice(offset, offset + view.byteLength) as ArrayBuffer], {type: image.mimeType});
  }

  //the json and the binary chunk
  public static parse(glb: ArrayBuffer): { json: any, bin: Uint8Array } {
    const view = new DataView(glb);
    if (view.getUint32(0, true) != GLB_MAGIC) throw new Error('GLBGeometry: not a .glb');
    let json: any = null;
    let bin: Uint8Array | null = null;
    let offset = 12;
    const length = Math.min(view.getUint32(8, true), glb.byteLength);
    while (offset + 8 <= length) {
      const chunkLength = view.getUint32(offset, true);
      const chunkType = view.getUint32(offset + 4, true);
      const data = new Uint8Array(glb, offset + 8, chunkLength);
      if (chunkType == CHUNK_JSON) json = JSON.parse(new TextDecoder().decode(data));
      else if (chunkType == CHUNK_BIN && !bin) bin = data;
      //chunks are 4 byte aligned
      offset += 8 + chunkLength + ((4 - chunkLength % 4) % 4);
    }
    if (!json || !bin) throw new Error('GLBGeometry: no JSON or BIN chunk');
    return {json, bin};
  }
}

//column major 4x4 matrices, as glTF stores them
const identity = () => new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

const multiply = (a: Float64Array, b: Float64Array) => {
  const r = new Float64Array(16);
  for (let column = 0; column < 4; column++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + row] * b[column * 4 + k];
      r[column * 4 + row] = sum;
    }
  }
  return r;
};

//the sign of the determinant of the upper 3x3: -1 for a matrix that mirrors
const getDeterminantSign = (m: Float64Array): number => {
  const a = m[0], b = m[1], c = m[2], d = m[4], e = m[5], f = m[6], g = m[8], h = m[9], i = m[10];
  return Math.sign(a * (e * i - h * f) - d * (b * i - h * c) + g * (b * f - e * c)) || 1;
};

//matrix, or translation * rotation * scale
const getNodeMatrix = (node: any): Float64Array => {
  if (node.matrix) return new Float64Array(node.matrix);
  const [tx, ty, tz] = node.translation ?? [0, 0, 0];
  const [x, y, z, w] = node.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = node.scale ?? [1, 1, 1];
  return new Float64Array([
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1,
  ]);
};

//the transpose of the inverse of the upper 3x3, up to a positive factor (the normals are normalized after it): the
//cofactors, times the sign of the determinant so a mirroring node keeps the normals on their side. Column major
const getNormalMatrix = (m: Float64Array): Float64Array => {
  //the columns of the 3x3 are (a, b, c), (d, e, f) and (g, h, i). cRC is the cofactor of row R, column C
  const a = m[0], b = m[1], c = m[2], d = m[4], e = m[5], f = m[6], g = m[8], h = m[9], i = m[10];
  const c00 = e * i - h * f, c01 = -(b * i - h * c), c02 = b * f - e * c;
  const c10 = -(d * i - g * f), c11 = a * i - g * c, c12 = -(a * f - d * c);
  const c20 = d * h - g * e, c21 = -(a * h - g * b), c22 = a * e - d * b;
  const sign = getDeterminantSign(m);
  return new Float64Array([c00, c10, c20, c01, c11, c21, c02, c12, c22].map(v => v * sign));
};

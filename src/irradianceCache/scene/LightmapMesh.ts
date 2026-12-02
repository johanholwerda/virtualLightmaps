import Vector3 from "webGPU-framework/renderer/math/Vector3";
import LogGL from "webGPU-framework/renderer/core/LogGL";

//the triangles a leaf of the BVH holds at most, at most 8 (see MESH_LEAF). A leaf costs no node of its own (its parent
//holds its box), so small leaves are cheap: 2 instead of 4 traced the rays of Sponza 1.15x faster (Chrome, D3D12)
const LEAF_SIZE = 2;
//the bins of the SAH split per axis. 32 instead of 12 made updateVirtualLightmap 1.03x faster in Sponza (Chrome, D3D12)
const BIN_COUNT = 32;
//splitTriangles: the parts more than the triangles, as a part of the triangle count. 0.3 made updateVirtualLightmap 1.03x
//and groundTruth 1.10x faster in Sponza (Chrome, D3D12), 1.0 was no faster
const SPLIT_BUDGET = 0.3;
//the entries of the traversal stack of traceMesh in rayTraceScene.wgsl. Less than the worst case of the BVH (stackNeed,
//48 in Sponza), but the rays use far less: in Sponza the deepest of 4M rays (bounces, sun rays) used 21, 130 per million
//went over 16. A child that doesn't fit is not pushed, that ray can miss a surface. A stack of 48 made
//updateVirtualLightmap 1.13x slower, and a BVH that keeps the worst case within 32 (less wide where it is deep) 1.04x
//slower (Chrome, D3D12)
export const MESH_STACK_SIZE = 32;
//vec4s per part in the hit section of meshBuffer and per triangle in its shade section, see getMeshPartOffset and
//getMeshShadeOffset in rayTraceScene.wgsl
const TRIANGLE_VEC4S = 3;
const SHADE_VEC4S = 3;
//vec4s per node in meshBuffer: the min x, max x, min y, max y, min z and max z of its 4 children, then the 4 children
const NODE_VEC4S = 7;
//MESH_LEAF of rayTraceScene.wgsl: a child that is a leaf, MESH_LEAF | first part << 3 | part count - 1
const MESH_LEAF = 0x80000000;
//MESH_EMPTY of rayTraceScene.wgsl: a child slot of a node that is not used
const MESH_EMPTY = 0xFFFFFFFF;
//MESH_TRANSMIT_FLAG of rayTraceScene.wgsl, in the chart of a triangle that lets light through
const MESH_TRANSMIT_FLAG = 0x80000000;

/*
A triangle mesh with lightmap UVs, for the ray tracer of rayTraceScene.wgsl and the virtual lightmap.
-the positions are scaled to fit the -1 to 1 cube, like the primitives: the transform of the model gives it its size
-the charts are the UV islands: the triangles connected by shared edges, with the same UV winding. A mirrored half of a
 mesh (the same UVs, the other winding) is a chart of its own, so the UVs don't have to be unique. A chart is a surface of
 the virtual lightmap like a face of a cube, see getSurface in virtualLightmap.wgsl: its texels are never shared with
 another chart, and the coarser levels never mix 2 charts. So the charts need no padding and the lightmap no dilation:
 the texels a chart has outside its triangles are never sampled, and the resolve weights the texels by their sample count
-a chart has its own scale, from its area in m and in UV: an unwrap where the islands have a different texel density
 still gets the same texels per m everywhere. Every vertex of a triangle gets its position in the chart in local units,
 so the shader only needs the barycentrics: chart coordinate = uv * scale - the corner of the chart
-every triangle has an albedo, so a mesh of many materials can be one model, and a chance that a ray passes through it
 (see getMeshTriangleAlbedo)
meshBuffer, in vec4s: a header (node offset, hit section offset, chart offset, shade section offset), the BVH nodes, the
hit section, the shade section and the chart sizes.
-the BVH holds parts of triangles: a large triangle that fills its box badly is cut into parts with smaller boxes (see
 splitTriangles). A part is the whole triangle in a box that holds only a piece of it, the ray tracer finds the same hit
 in any of its parts
-the BVH is 4 wide: the binary SAH build (buildBVH) collapsed, a node takes the 4 largest nodes below it (see
 collapseBVH). A node holds the boxes of its children (each axis of the 4 in a vec4, so the shader tests them as
 vectors) and the children: a node index, or a leaf as its triangle range, so a leaf is never loaded as a node. Against
 the binary BVH with a node per leaf it made updateVirtualLightmap 1.7x faster in Sponza (Chrome, D3D12)
-the hit section holds what the hit test reads (v0, v1, v2) per part in BVH order, so the parts of a leaf are close
 together in memory. The shade section holds the rest per triangle in the order of the source mesh, the triangle index of
 the shaders: the raster draws every triangle once, and the gBuffer keeps its index
 */
export default class LightmapMesh {
  public readonly triangleCount: number;
  //the parts of the triangles the BVH holds, see splitTriangles
  public readonly partCount: number;
  public readonly chartCount: number;
  //half the size of the mesh in the -1 to 1 cube, the largest is 1
  public readonly halfExtents = new Vector3();
  //where the -1 to 1 cube is in the units of the positions it was made with: its center, and the half size of its
  //largest axis. A model at sourceCenter * s with scale sourceScale * s puts the mesh where it was, s times as large
  public readonly sourceCenter = new Vector3();
  public sourceScale = 1;
  public readonly data: ArrayBuffer;
  //of the binary build
  public bvhDepth = 0;
  //the nodes of the 4 wide BVH in meshBuffer
  public nodeCount4 = 0;
  //the most entries the traversal stack of traceMesh can need, the worst case: see MESH_STACK_SIZE
  public stackNeed = 0;

  private positions: Float32Array;
  private normals: Float32Array;
  private uvs: Float32Array;
  private indices: Uint32Array;
  //per triangle
  private charts: Uint32Array;
  //per triangle, the albedo as rgba8 unorm (r in the low byte), multiplied with the color of the model, and in a the
  //chance a ray passes through it. See packColor
  private colors: Uint32Array | null;
  //per triangle corner, in local units
  private chartCoords: Float32Array;
  private chartSizes: Float32Array;

  private nodeMin: number[] = [];
  private nodeMax: number[] = [];
  private nodeLeftFirst: number[] = [];
  private nodeCount: number[] = [];
  //the triangle of every part, in BVH order
  private parts: Uint32Array;

  //colors: per triangle, see packColor. White when null
  constructor(positions: Float32Array, normals: Float32Array, uvs: Float32Array, indices: Uint32Array, colors: Uint32Array | null = null) {
    this.positions = this.normalize(positions);
    this.normals = normals;
    this.uvs = uvs;
    this.indices = indices;
    this.triangleCount = indices.length / 3;
    this.colors = colors;

    this.charts = new Uint32Array(this.triangleCount);
    this.chartCount = this.createCharts();
    this.chartCoords = new Float32Array(this.triangleCount * 6);
    this.chartSizes = new Float32Array(this.chartCount * 2);
    this.layoutCharts();

    const parts = this.splitTriangles();
    this.partCount = parts.triangles.length;
    this.parts = new Uint32Array(this.partCount).map((_, i) => i);
    this.buildBVH(parts.min, parts.max);
    this.parts = this.parts.map(i => parts.triangles[i]);
    this.data = this.pack();

    if(colors && colors.length != this.triangleCount) throw new Error('LightmapMesh: a color per triangle is needed');
    //the worst case is not what the rays need, see MESH_STACK_SIZE
    if(LogGL.ENABLED) LogGL.log('LightmapMesh: triangles', this.triangleCount, 'parts', this.partCount, 'charts', this.chartCount, 'BVH nodes', this.nodeCount4, 'stack worst case', this.stackNeed, 'of', MESH_STACK_SIZE);
  }

  //the albedo (rgb in 0 to 1) and the chance a ray passes through the triangle (transmission, 0 for an opaque one) as a
  //color of the constructor, see getMeshTriangleAlbedo and traceRay in rayTraceScene.wgsl
  public static packColor(r: number, g: number, b: number, transmission = 0): number {
    const byte = (v: number) => Math.round(Math.min(Math.max(v, 0), 1) * 255);
    return (byte(r) | (byte(g) << 8) | (byte(b) << 16) | (byte(transmission) << 24)) >>> 0;
  }

  //from the export of UnitySystem: aPos, aNormal and aUV0 of the first mesh
  public static fromJSON(json: any): LightmapMesh {
    const mesh = json.meshes[0];
    const attribute = (name: string) => {
      const a = mesh.attributes.find((a: any) => a.name == name);
      if(!a) throw new Error(`LightmapMesh: no ${name} in ${json.name}`);
      return new Float32Array(a.data);
    };
    return new LightmapMesh(attribute('aPos'), attribute('aNormal'), attribute('aUV0'), new Uint32Array(mesh.indices));
  }

  //centered and scaled to fit the -1 to 1 cube
  private normalize(positions: Float32Array): Float32Array {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for(let i = 0; i < positions.length; i++){
      min[i % 3] = Math.min(min[i % 3], positions[i]);
      max[i % 3] = Math.max(max[i % 3], positions[i]);
    }
    const half = [0, 1, 2].map(a => (max[a] - min[a]) / 2);
    const scale = 1 / Math.max(...half);
    this.sourceCenter.setValues((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
    this.sourceScale = Math.max(...half);
    const result = new Float32Array(positions.length);
    for(let i = 0; i < positions.length; i++){
      result[i] = (positions[i] - (min[i % 3] + max[i % 3]) / 2) * scale;
    }
    this.halfExtents.setValues(half[0] * scale, half[1] * scale, half[2] * scale);
    return result;
  }

  //twice the signed area of the triangle in UV: the sign is the winding, 0 for a triangle without UV area
  private getUVArea(t: number): number {
    const uv = this.uvs, idx = this.indices;
    const a = idx[t * 3] * 2, b = idx[t * 3 + 1] * 2, c = idx[t * 3 + 2] * 2;
    return (uv[b] - uv[a]) * (uv[c + 1] - uv[a + 1]) - (uv[c] - uv[a]) * (uv[b + 1] - uv[a + 1]);
  }

  //twice the area of the triangle in local units
  private getArea(t: number): number {
    const p = this.positions, idx = this.indices;
    const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
    const e1x = p[b] - p[a], e1y = p[b + 1] - p[a + 1], e1z = p[b + 2] - p[a + 2];
    const e2x = p[c] - p[a], e2y = p[c + 1] - p[a + 1], e2z = p[c + 2] - p[a + 2];
    const x = e1y * e2z - e1z * e2y, y = e1z * e2x - e1x * e2z, z = e1x * e2y - e1y * e2x;
    return Math.sqrt(x * x + y * y + z * z);
  }

  //the UV islands, see the class comment. The vertices of an edge have one UV each, so triangles that share an edge are
  //next to each other in UV too. Returns the chart count
  private createCharts(): number {
    const parent = new Uint32Array(this.triangleCount).map((_, i) => i);
    const find = (i: number): number => {
      while(parent[i] != i){
        parent[i] = parent[parent[i]];
        i = parent[i];
      }
      return i;
    };
    const signs = new Int8Array(this.triangleCount);
    for(let t = 0; t < this.triangleCount; t++){
      const area = this.getUVArea(t);
      signs[t] = Math.abs(area) < 1e-12 ? 0 : Math.sign(area);
    }

    const vertexCount = this.positions.length / 3;
    const edges = new Map<number, number>();
    const idx = this.indices;
    for(let t = 0; t < this.triangleCount; t++){
      for(let e = 0; e < 3; e++){
        const a = idx[t * 3 + e], b = idx[t * 3 + (e + 1) % 3];
        const key = Math.min(a, b) * vertexCount + Math.max(a, b);
        const other = edges.get(key);
        if(other === undefined){
          edges.set(key, t);
          continue;
        }
        //a triangle without UV area goes with either winding
        if(signs[t] * signs[other] >= 0){
          const rootA = find(t), rootB = find(other);
          if(rootA != rootB) parent[rootA] = rootB;
        }
      }
    }

    const chartOfRoot = new Map<number, number>();
    for(let t = 0; t < this.triangleCount; t++){
      const root = find(t);
      let chart = chartOfRoot.get(root);
      if(chart === undefined){
        chart = chartOfRoot.size;
        chartOfRoot.set(root, chart);
      }
      this.charts[t] = chart;
    }
    if(chartOfRoot.size > 0xffff) LogGL.error('LightmapMesh: more charts than the surface id of getSurface has bits for');
    return chartOfRoot.size;
  }

  //the scale of every chart from UV to local units, its size and the position of every triangle corner in it
  private layoutCharts() {
    const n = this.chartCount;
    const area = new Float64Array(n), uvArea = new Float64Array(n);
    const uvMin = new Float64Array(n * 2).fill(Infinity), uvMax = new Float64Array(n * 2).fill(-Infinity);
    const uv = this.uvs, idx = this.indices;
    for(let t = 0; t < this.triangleCount; t++){
      const c = this.charts[t];
      area[c] += this.getArea(t);
      uvArea[c] += Math.abs(this.getUVArea(t));
      for(let k = 0; k < 3; k++){
        const v = idx[t * 3 + k] * 2;
        uvMin[c * 2] = Math.min(uvMin[c * 2], uv[v]);
        uvMin[c * 2 + 1] = Math.min(uvMin[c * 2 + 1], uv[v + 1]);
        uvMax[c * 2] = Math.max(uvMax[c * 2], uv[v]);
        uvMax[c * 2 + 1] = Math.max(uvMax[c * 2 + 1], uv[v + 1]);
      }
    }
    //a chart without UV area is a single texel
    const scales = new Float64Array(n);
    for(let c = 0; c < n; c++){
      scales[c] = uvArea[c] > 0 ? Math.sqrt(area[c] / uvArea[c]) : 0;
      this.chartSizes[c * 2] = Math.max((uvMax[c * 2] - uvMin[c * 2]) * scales[c], 1e-6);
      this.chartSizes[c * 2 + 1] = Math.max((uvMax[c * 2 + 1] - uvMin[c * 2 + 1]) * scales[c], 1e-6);
    }
    for(let t = 0; t < this.triangleCount; t++){
      const c = this.charts[t];
      for(let k = 0; k < 3; k++){
        const v = idx[t * 3 + k] * 2;
        this.chartCoords[t * 6 + k * 2] = (uv[v] - uvMin[c * 2]) * scales[c];
        this.chartCoords[t * 6 + k * 2 + 1] = (uv[v + 1] - uvMin[c * 2 + 1]) * scales[c];
      }
    }
  }

  //the triangles as parts with a box each, a large triangle that fills its box badly cut into several (Karras and Aila
  //2013, pre-splitting): the part with the most box area that the triangle doesn't need is split at the coarsest plane of
  //a global grid in its box, on its longest axis, until there are SPLIT_BUDGET more parts than triangles. Planes of a
  //global grid, so the parts of neighbouring triangles line up with each other and with the splits of the BVH. A
  //triangle that lets light through is never split: a ray that passed 2 parts of it would be tinted twice
  private splitTriangles(): {triangles: number[], min: Float32Array, max: Float32Array} {
    const p = this.positions, idx = this.indices;
    const count = this.triangleCount;
    const triangles: number[] = [];
    const boxes: number[] = [];
    //the box area the part could do without, the heap is sorted on it
    const heap: number[] = [], waste: number[] = [];
    const vertex = (t: number, k: number) => [p[idx[t * 3 + k] * 3], p[idx[t * 3 + k] * 3 + 1], p[idx[t * 3 + k] * 3 + 2]];
    //the area the boxes of tiny parts of the triangle would have: its area projected on the 3 axes
    const ideal = new Float64Array(count);
    const area = new Float64Array(count);
    const boxArea = (b: number[]) => {
      const x = b[3] - b[0], y = b[4] - b[1], z = b[5] - b[2];
      return x * y + y * z + z * x;
    };
    const push = (part: number) => {
      heap.push(part);
      let i = heap.length - 1;
      while(i > 0){
        const up = (i - 1) >> 1;
        if(waste[heap[up]] >= waste[heap[i]]) break;
        [heap[up], heap[i]] = [heap[i], heap[up]];
        i = up;
      }
    };
    const pop = () => {
      const top = heap[0];
      const last = heap.pop()!;
      if(heap.length){
        heap[0] = last;
        let i = 0;
        for(;;){
          const l = i * 2 + 1, r = l + 1;
          let m = i;
          if(l < heap.length && waste[heap[l]] > waste[heap[m]]) m = l;
          if(r < heap.length && waste[heap[r]] > waste[heap[m]]) m = r;
          if(m == i) break;
          [heap[m], heap[i]] = [heap[i], heap[m]];
          i = m;
        }
      }
      return top;
    };
    const polygonArea = (poly: number[][]) => {
      let x = 0, y = 0, z = 0;
      for(let i = 1; i + 1 < poly.length; i++){
        const a = poly[0], b = poly[i], c = poly[i + 1];
        const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        x += e1[1] * e2[2] - e1[2] * e2[1];
        y += e1[2] * e2[0] - e1[0] * e2[2];
        z += e1[0] * e2[1] - e1[1] * e2[0];
      }
      return Math.sqrt(x * x + y * y + z * z) / 2;
    };
    //the part of the polygon on one side of the plane: keep >= value (above) or <= value
    const clip = (poly: number[][], axis: number, value: number, above: boolean) => {
      const result: number[][] = [];
      const inside = (v: number[]) => above ? v[axis] >= value : v[axis] <= value;
      for(let i = 0; i < poly.length; i++){
        const a = poly[i], b = poly[(i + 1) % poly.length];
        if(inside(a)) result.push(a);
        if(inside(a) != inside(b)){
          const f = (value - a[axis]) / (b[axis] - a[axis]);
          const v = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
          v[axis] = value;
          result.push(v);
        }
      }
      return result;
    };
    const polygonBox = (poly: number[][]) => {
      const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      for(const v of poly){
        for(let a = 0; a < 3; a++){
          b[a] = Math.min(b[a], v[a]);
          b[a + 3] = Math.max(b[a + 3], v[a]);
        }
      }
      return b;
    };
    //the triangle within the box of a part
    const partPolygon = (part: number) => {
      const t = triangles[part], b = boxes.slice(part * 6, part * 6 + 6);
      let poly = [vertex(t, 0), vertex(t, 1), vertex(t, 2)];
      for(let a = 0; a < 3 && poly.length; a++){
        poly = clip(poly, a, b[a], true);
        poly = clip(poly, a, b[a + 3], false);
      }
      return poly;
    };

    for(let t = 0; t < count; t++){
      const poly = [vertex(t, 0), vertex(t, 1), vertex(t, 2)];
      const b = polygonBox(poly);
      triangles.push(t);
      boxes.push(...b);
      const e1 = [poly[1][0] - poly[0][0], poly[1][1] - poly[0][1], poly[1][2] - poly[0][2]];
      const e2 = [poly[2][0] - poly[0][0], poly[2][1] - poly[0][1], poly[2][2] - poly[0][2]];
      ideal[t] = (Math.abs(e1[1] * e2[2] - e1[2] * e2[1]) + Math.abs(e1[2] * e2[0] - e1[0] * e2[2]) + Math.abs(e1[0] * e2[1] - e1[1] * e2[0])) / 2;
      area[t] = polygonArea(poly);
      const transmissive = this.colors !== null && (this.colors[t] >>> 24) != 0;
      waste.push(transmissive ? 0 : boxArea(b) - ideal[t]);
      if(!transmissive) push(t);
    }

    const budget = Math.floor(count * (1 + SPLIT_BUDGET));
    while(triangles.length < budget && heap.length){
      const part = pop();
      if(waste[part] <= 0) break;
      const t = triangles[part];
      const b = boxes.slice(part * 6, part * 6 + 6);
      let axis = 0;
      for(let a = 1; a < 3; a++) if(b[a + 3] - b[a] > b[axis + 3] - b[axis]) axis = a;
      //the coarsest grid plane strictly inside the box
      const lo = b[axis], hi = b[axis + 3];
      let cell = 2 ** Math.ceil(Math.log2(hi - lo));
      let plane = NaN;
      for(let i = 0; i < 60; i++, cell /= 2){
        const v = Math.floor(lo / cell + 1) * cell;
        if(v > lo && v < hi){ plane = v; break; }
      }
      if(isNaN(plane)) continue;
      const poly = partPolygon(part);
      const below = clip(poly, axis, plane, false), above = clip(poly, axis, plane, true);
      if(below.length < 3 || above.length < 3) continue;
      [below, above].forEach((side, s) => {
        const sb = polygonBox(side);
        //within the box of the part: the clip is exact there
        for(let a = 0; a < 3; a++){
          sb[a] = Math.max(sb[a], b[a]);
          sb[a + 3] = Math.min(sb[a + 3], b[a + 3]);
        }
        const share = area[t] ? polygonArea(side) / area[t] : 0;
        let index = part;
        if(s == 1){
          index = triangles.length;
          triangles.push(t);
          boxes.push(...sb);
          waste.push(0);
        }else{
          for(let k = 0; k < 6; k++) boxes[part * 6 + k] = sb[k];
        }
        waste[index] = boxArea(sb) - ideal[t] * share;
        push(index);
      });
    }

    //float boxes that hold the part: rounded outwards, at most to the box of the triangle
    const n = triangles.length;
    const min = new Float32Array(n * 3), max = new Float32Array(n * 3);
    for(let i = 0; i < n; i++){
      const t = triangles[i];
      for(let a = 0; a < 3; a++){
        const tMin = Math.min(p[idx[t * 3] * 3 + a], p[idx[t * 3 + 1] * 3 + a], p[idx[t * 3 + 2] * 3 + a]);
        const tMax = Math.max(p[idx[t * 3] * 3 + a], p[idx[t * 3 + 1] * 3 + a], p[idx[t * 3 + 2] * 3 + a]);
        const pad = 1e-6;
        min[i * 3 + a] = Math.max(boxes[i * 6 + a] - pad, tMin);
        max[i * 3 + a] = Math.min(boxes[i * 6 + a + 3] + pad, tMax);
      }
    }
    return {triangles, min, max};
  }

  //binned SAH over the boxes of the parts (see splitTriangles), the leaves hold at most LEAF_SIZE parts. Reorders
  //this.parts
  private buildBVH(boxMin: Float32Array, boxMax: Float32Array) {
    const count = this.partCount;
    const centroid = new Float32Array(count * 3);
    for(let t = 0; t < count; t++){
      for(let a = 0; a < 3; a++){
        centroid[t * 3 + a] = (boxMin[t * 3 + a] + boxMax[t * 3 + a]) / 2;
      }
    }
    const order = this.parts;
    //the bins of one axis, and the boxes of the sides of the splits between them: min xyz and max xyz each
    const binCount = new Uint32Array(BIN_COUNT);
    const binBox = new Float64Array(BIN_COUNT * 6);
    const leftCost = new Float64Array(BIN_COUNT - 1);
    const side = new Float64Array(6);
    const resetBox = (box: Float64Array, o: number) => {
      box[o] = box[o + 1] = box[o + 2] = Infinity;
      box[o + 3] = box[o + 4] = box[o + 5] = -Infinity;
    };
    //the bin into the side, returns the surface area of the side
    const growSide = (b: number) => {
      for(let k = 0; k < 3; k++){
        side[k] = Math.min(side[k], binBox[b * 6 + k]);
        side[k + 3] = Math.max(side[k + 3], binBox[b * 6 + k + 3]);
      }
      const x = side[3] - side[0], y = side[4] - side[1], z = side[5] - side[2];
      return x * y + y * z + z * x;
    };

    const addNode = () => {
      this.nodeMin.push(0, 0, 0);
      this.nodeMax.push(0, 0, 0);
      this.nodeLeftFirst.push(0);
      this.nodeCount.push(0);
      return this.nodeCount.length - 1;
    };

    const stack: [node: number, start: number, end: number, depth: number][] = [[addNode(), 0, count, 1]];
    while(stack.length){
      const [node, start, end, depth] = stack.pop()!;
      this.bvhDepth = Math.max(this.bvhDepth, depth);
      const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
      const cMin = [Infinity, Infinity, Infinity], cMax = [-Infinity, -Infinity, -Infinity];
      for(let i = start; i < end; i++){
        const t = order[i];
        for(let a = 0; a < 3; a++){
          min[a] = Math.min(min[a], boxMin[t * 3 + a]);
          max[a] = Math.max(max[a], boxMax[t * 3 + a]);
          cMin[a] = Math.min(cMin[a], centroid[t * 3 + a]);
          cMax[a] = Math.max(cMax[a], centroid[t * 3 + a]);
        }
      }
      for(let a = 0; a < 3; a++){
        this.nodeMin[node * 3 + a] = min[a];
        this.nodeMax[node * 3 + a] = max[a];
      }

      const n = end - start;
      if(n <= LEAF_SIZE){
        this.nodeLeftFirst[node] = start;
        this.nodeCount[node] = n;
        continue;
      }

      //the cheapest split over the bins of the 3 axes
      let bestAxis = -1, bestSplit = 0, bestCost = Infinity;
      for(let a = 0; a < 3; a++){
        const extent = cMax[a] - cMin[a];
        if(extent <= 0) continue;
        binCount.fill(0);
        for(let b = 0; b < BIN_COUNT; b++) resetBox(binBox, b * 6);
        for(let i = start; i < end; i++){
          const t = order[i];
          const b = Math.min(Math.floor((centroid[t * 3 + a] - cMin[a]) / extent * BIN_COUNT), BIN_COUNT - 1);
          binCount[b]++;
          for(let k = 0; k < 3; k++){
            binBox[b * 6 + k] = Math.min(binBox[b * 6 + k], boxMin[t * 3 + k]);
            binBox[b * 6 + k + 3] = Math.max(binBox[b * 6 + k + 3], boxMax[t * 3 + k]);
          }
        }
        //the cost of the left side of every split from the left, then add the right side from the right
        resetBox(side, 0);
        let accCount = 0;
        for(let s = 0; s < BIN_COUNT - 1; s++){
          accCount += binCount[s];
          const area = growSide(s);
          leftCost[s] = accCount ? accCount * area : 0;
        }
        resetBox(side, 0);
        accCount = 0;
        for(let s = BIN_COUNT - 1; s > 0; s--){
          accCount += binCount[s];
          const area = growSide(s);
          const cost = leftCost[s - 1] + (accCount ? accCount * area : 0);
          if(cost < bestCost){
            bestCost = cost;
            bestAxis = a;
            bestSplit = cMin[a] + extent * s / BIN_COUNT;
          }
        }
      }

      let mid = start;
      if(bestAxis >= 0){
        for(let i = start; i < end; i++){
          if(centroid[order[i] * 3 + bestAxis] < bestSplit){
            const tmp = order[i]; order[i] = order[mid]; order[mid] = tmp;
            mid++;
          }
        }
      }
      //all centroids in one place: split in the middle of the list
      if(mid == start || mid == end) mid = start + (n >> 1);

      const left = addNode();
      addNode();
      this.nodeLeftFirst[node] = left;
      this.nodeCount[node] = 0;
      stack.push([left, start, mid, depth + 1], [left + 1, mid, end, depth + 1]);
    }
  }

  //a unit vector octahedral, 2 x 16 bit snorm like pack2x16snorm. See meshDecodeNormal in rayTraceScene.wgsl
  public static packNormal(x: number, y: number, z: number): number {
    const s = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1;
    let u = x / s, v = y / s;
    if(z < 0){
      const ou = u;
      u = (1 - Math.abs(v)) * (ou >= 0 ? 1 : -1);
      v = (1 - Math.abs(ou)) * (v >= 0 ? 1 : -1);
    }
    const snorm = (f: number) => Math.round(Math.max(-1, Math.min(1, f)) * 32767) & 0xffff;
    return (snorm(u) | (snorm(v) << 16)) >>> 0;
  }

  //the binary BVH of buildBVH as a 4 wide one: a node takes the children of the binary node, and opens the inner child
  //with the largest surface until it has 4 (or only leaves). Depth first, a node before the nodes below it. Returns the
  //children of every node: the binary nodes, and what meshBuffer holds for them (a node index or a leaf)
  private collapseBVH(): {nodes: number[], children: number[]}[] {
    const isLeaf = (n: number) => this.nodeCount[n] > 0;
    const area = (n: number) => {
      const x = this.nodeMax[n * 3] - this.nodeMin[n * 3];
      const y = this.nodeMax[n * 3 + 1] - this.nodeMin[n * 3 + 1];
      const z = this.nodeMax[n * 3 + 2] - this.nodeMin[n * 3 + 2];
      return x * y + y * z + z * x;
    };
    const result: {nodes: number[], children: number[]}[] = [];
    //returns the index of the node, and the stack entries its traversal can need in the worst case: a node pushes all
    //but the nearest of its children that are hit
    const add = (node: number): [number, number] => {
      const index = result.length;
      result.push({nodes: [], children: []});
      //a root that is a leaf is the only child
      const nodes = isLeaf(node) ? [node] : [this.nodeLeftFirst[node], this.nodeLeftFirst[node] + 1];
      while(nodes.length < 4){
        let largest = -1;
        for(let i = 0; i < nodes.length; i++){
          if(!isLeaf(nodes[i]) && (largest < 0 || area(nodes[i]) > area(nodes[largest]))) largest = i;
        }
        if(largest < 0) break;
        const n = nodes[largest];
        nodes.splice(largest, 1, this.nodeLeftFirst[n], this.nodeLeftFirst[n] + 1);
      }
      let need = 0;
      const children = nodes.map(n => {
        if(isLeaf(n)) return (MESH_LEAF | (this.nodeLeftFirst[n] << 3) | (this.nodeCount[n] - 1)) >>> 0;
        const [child, childNeed] = add(n);
        need = Math.max(need, childNeed);
        return child;
      });
      result[index] = {nodes, children};
      return [index, need + nodes.length - 1];
    };
    this.stackNeed = add(0)[1];
    return result;
  }

  private pack(): ArrayBuffer {
    if(LEAF_SIZE > 8) throw new Error('LightmapMesh: a leaf holds at most 8 triangles, see MESH_LEAF');
    const bvh4 = this.collapseBVH();
    const nodeCount = this.nodeCount4 = bvh4.length;
    const nodeOffset = 1;
    const triangleOffset = nodeOffset + nodeCount * NODE_VEC4S;
    const shadeOffset = triangleOffset + this.partCount * TRIANGLE_VEC4S;
    const chartOffset = shadeOffset + this.triangleCount * SHADE_VEC4S;
    const vec4Count = chartOffset + this.chartCount;
    const buffer = new ArrayBuffer(vec4Count * 16);
    const f = new Float32Array(buffer);
    const u = new Uint32Array(buffer);

    u.set([nodeOffset, triangleOffset, chartOffset, shadeOffset], 0);

    bvh4.forEach(({nodes, children}, i) => {
      const o = (nodeOffset + i * NODE_VEC4S) * 4;
      //an empty slot keeps a zero box, the shader skips it by MESH_EMPTY
      for(let j = 0; j < 4; j++){
        const n = nodes[j];
        u[o + 24 + j] = j < nodes.length ? children[j] : MESH_EMPTY;
        if(j >= nodes.length) continue;
        for(let a = 0; a < 3; a++){
          f[o + a * 8 + j] = this.nodeMin[n * 3 + a];
          f[o + a * 8 + 4 + j] = this.nodeMax[n * 3 + a];
        }
      }
    });

    const p = this.positions, nm = this.normals, idx = this.indices;
    //a part of every triangle, where the shade section finds its corners
    const firstPart = new Uint32Array(this.triangleCount);
    for(let i = this.partCount - 1; i >= 0; i--){
      const t = this.parts[i];
      firstPart[t] = i;
      const o = (triangleOffset + i * TRIANGLE_VEC4S) * 4;
      for(let k = 0; k < 3; k++){
        f.set(p.subarray(idx[t * 3 + k] * 3, idx[t * 3 + k] * 3 + 3), o + k * 4);
      }
      //a triangle a ray can pass through is flagged in its chart (MESH_TRANSMIT_FLAG of rayTraceScene.wgsl), so the
      //traversal sees it in the vec4 of the hit test
      const transmissive = this.colors !== null && (this.colors[t] >>> 24) != 0;
      u[o + 3] = (this.charts[t] | (transmissive ? MESH_TRANSMIT_FLAG : 0)) >>> 0;
      u[o + 7] = t;
    }
    for(let t = 0; t < this.triangleCount; t++){
      const so = (shadeOffset + t * SHADE_VEC4S) * 4;
      const normal = (k: number) => {
        const v = idx[t * 3 + k] * 3;
        return LightmapMesh.packNormal(nm[v], nm[v + 1], nm[v + 2]);
      };
      f.set(this.chartCoords.subarray(t * 6, t * 6 + 6), so);
      //white and opaque without colors
      u[so + 6] = this.colors ? this.colors[t] : 0x00ffffff;
      u[so + 7] = firstPart[t];
      u[so + 8] = normal(0);
      u[so + 9] = normal(1);
      u[so + 10] = normal(2);
    }

    for(let c = 0; c < this.chartCount; c++){
      f.set(this.chartSizes.subarray(c * 2, c * 2 + 2), (chartOffset + c) * 4);
    }
    return buffer;
  }
}

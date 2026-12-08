import Vector3 from "webGPU-framework/renderer/math/Vector3";
import Transform from "webGPU-framework/renderer/scene/Transform";
import Renderer from "webGPU-framework/renderer/render/Renderer";
import WebGPUPreLoader from "webGPU-framework/renderer/core/WebGPUPreLoader";
import ShaderBase from "webGPU-framework/renderer/material/ShaderBase";
import LogGL from "webGPU-framework/renderer/core/LogGL";
import ModelBVH from "./ModelBVH";
import BlueNoiseTexture2D16Bits from "webGPU-framework/utils/texture/BlueNoiseTexture2D16Bits";
import LightmapMesh, {PUSH_SLACK} from "./LightmapMesh";
import GLBGeometry from "./GLBGeometry";
import GLBLoader from "./GLBLoader";
import NormalMaps from "./NormalMaps";
import Ray from "webGPU-framework/renderer/math/Ray";

export enum PrimitiveType {
  SPHERE = 0,
  CUBE = 1,
  CYLINDER = 2,
  //the triangles of meshBuffer, see LightmapMesh
  MESH = 3,
}

export class Model{
  public primitiveType:PrimitiveType = PrimitiveType.SPHERE
  public color:Vector3 = new Vector3(1, 1, 1);
  public transform: Transform = new Transform();
  //false: a click doesn't select it, see pick. For Sponza, whose box holds the camera
  public pickable = true;
}

//the sun at noon, see DayCycle. Steep and mostly along the courtyard of Sponza (x), so a strip of its floor and the wall
//on the -z side of it are in the sun
export const NOON_SUN_DIRECTION = new Vector3(.35, 1, .12).normalize();

//the export of Crytek Sponza scales its cm by .008. 1.25 more makes them m
const SPONZA_SCALE = 1.25;
//in m: how far apart in a lightmap chart the parts of a UV island that folds over itself are kept (see
//LightmapMesh.splitFoldedCharts), the vaults of the galleries do. The feed texels the rays read are about this size
//(feedTexelSize of VirtualLightmap), the coarser texels of the cells in the galleries too
const SPONZA_CHART_GAP = .25;
//the albedo of the materials of Sponza (by their index in the .glb), the color textures are not used yet (the normal
//maps are, see NormalMaps). The stone is almost white, the curtains and the banners bright. The materials of the plants
//and the chains are alpha masked: without their textures they would be solid quads, so they are left out
const SPONZA_STONE = new Vector3(.8, .8, .8);
const SPONZA_COLORS: {[material: number]: Vector3} = {
  //the banners, draped between the columns of the first floor
  14: new Vector3(.1, .7, .15),
  15: new Vector3(.1, .25, .85),
  16: new Vector3(.85, .1, .08),
  //the curtains, in the arches of the ground floor
  17: new Vector3(.1, .25, .85),
  18: new Vector3(.85, .1, .08),
  19: new Vector3(.1, .7, .15),
};
//the chance a ray passes through a surface, see traceRay in rayTraceScene.wgsl: the banners and the curtains let
//through half of the light, in their color. They are drawn opaque. Both are thin closed solids, so a ray passes 2
//surfaces: the chance per surface is the root of CURTAIN_TRANSMISSION, and the shader tints by the root of the albedo
//per surface
const CURTAIN_TRANSMISSION = .5;
const SPONZA_TRANSMISSION: {[material: number]: number} = {
  // 14: Math.sqrt(CURTAIN_TRANSMISSION),
  // 15: Math.sqrt(CURTAIN_TRANSMISSION),
  // 16: Math.sqrt(CURTAIN_TRANSMISSION),
  17: Math.sqrt(CURTAIN_TRANSMISSION),
  18: Math.sqrt(CURTAIN_TRANSMISSION),
  19: Math.sqrt(CURTAIN_TRANSMISSION),
};
//the materials of Sponza that are left out, see SPONZA_COLORS
const skipSponzaMaterial = (material: any) => material.alphaMode == 'MASK' || material.alphaMode == 'BLEND';

/*
Crytek Sponza: a single MESH model of about 230k triangles with an albedo per triangle (see LightmapMesh), and a
sphere and a cylinder in its courtyard that can be dragged.
sceneBuffer holds the BVH models in BVH order, then the other models, then the sky.
The BVH models are the static axis aligned cubes: their box is the BVH leaf (see ModelBVH), there are none at the
moment. The other static models and the dynamic ones (so they can be animated) are traced one by one, and the sky when
nothing else is hit.
Every model but the sky can be moved, see moveModel. The models keep their index, the virtual lightmap uses it
 */
export default class Scene {
  private renderer:Renderer;
  //the sky sphere encloses Sponza, see createSponza
  private skyRadius = 0;
  //half the size of the cube around the origin that contains the scene, sky included. A power of 2. Needed before
  //Sponza is loaded, createSponza checks it
  public readonly size = 32;
  public models: Model[] = [];
  private staticModels: Model[] = [];
  //the static axis aligned cubes, in the order of the leaves of the first BVH. The first models of sceneBuffer
  private bvhModels: Model[] = [];
  //the world bounding boxes of bvhModels, see createBVH
  private bvhBoxMin: Vector3[] = [];
  private bvhBoxMax: Vector3[] = [];
  private bvhNodeData!: ArrayBuffer;
  private bvh!: ModelBVH;
  //a box moved and the BVH was only refitted, see moveModel and rebuildBVH
  private bvhRefitted = false;
  private dynamicModels: Model[] = [];
  private sky!: Model;
  public sunDirection = NOON_SUN_DIRECTION.clone();
  //the sun and the sky move (see DayCycle) or a model is dragged (see SceneEditor): the accumulations keep taking samples
  //where they would stop at their maximum
  public lightChanging = false;
  //the part of lightChanging that changes the light everywhere: the sun and the sky move
  public sunChanging = false;
  //the model that is dragged (see SceneEditor), null when none is: it changes the light around it and in its shadow only,
  //see getDragInfluence in updateVirtualLightmap.wgsl
  public movingModel: Model | null = null;
  public sceneBuffer!:GPUBuffer;
  public bvhBuffer!:GPUBuffer;
  //model indices grouped by primitive type, for instanced drawing
  public modelIndicesByType!:GPUBuffer;
  //the triangle mesh of the MESH models, see LightmapMesh
  public meshBuffer!:GPUBuffer;
  public mesh!:LightmapMesh;
  //the normal maps of the mesh, for the shading normal of the raster: see forwardMesh.wgsl
  public normalMaps:NormalMaps;
  private sponzaLoader: GLBLoader;
  public readonly instanceOffsets: number[] = [];
  public readonly instanceCounts: number[] = [];
  //the sky is a single instance after all types
  public skyInstanceOffset = 0;
  //the content of modelIndicesByType, see sortFrontToBack
  private instanceIndices!: Uint32Array;
  private modelDistances!: Float32Array;
  //the Model struct of rayTraceScene.wgsl: 2 matrices, the quaternion, color + type, scale + padding
  private floatsPerPrimitive = 16+16+4+4+4;
  private sceneData!: Float32Array;
  //the start of the random numbers of the path tracer per pixel, see getBlueNoise in pathTrace.wgsl
  private blueNoise: BlueNoiseTexture2D16Bits;
  private pathTraceShaders: ShaderBase[] = [];
  //the shaders that got a copy of sunDirection (bind) and of the sky color (bindSkyColor), updated by setSun
  private boundShaders = new Set<ShaderBase>();
  private skyColorShaders = new Set<ShaderBase>();

  constructor(renderer:Renderer, preloader:WebGPUPreLoader){
    this.renderer = renderer;
    this.blueNoise = new BlueNoiseTexture2D16Bits(renderer, preloader);
    //the geometry and the normal maps of the materials that are used. Its UVs (of the textures) are the lightmap UVs too:
    //see LightmapMesh.createCharts
    this.sponzaLoader = new GLBLoader(preloader, import('../data/sponza/sponza.glb?url'), json =>
      (json.materials ?? []).filter((material: any) => material.normalTexture && !skipSponzaMaterial(material))
        .map((material: any) => json.textures[material.normalTexture.index].source));
    this.normalMaps = new NormalMaps(renderer);
  }

  public init() {
    const buildStart = performance.now();
    this.createSponza();
    if(LogGL.ENABLED) LogGL.log('scene: Sponza mesh made in', (performance.now() - buildStart).toFixed(0), 'ms');
    this.meshBuffer = this.renderer.createBuffer(this.mesh.data.byteLength, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
    this.renderer.writeBuffer(this.meshBuffer, this.mesh.data);
    this.createDynamicModels();
    this.sky = this.createSky(this.skyRadius);

    const isBVHModel = (model:Model) => model.primitiveType == PrimitiveType.CUBE && this.isAxisAligned(model);
    //ordered by a first build, so the boxes that are close in the BVH are close in sceneBuffer. Their indices are the
    //leaves of the BVH, also of the ones made again when a box moves
    const bvhModels = this.staticModels.filter(isBVHModel);
    this.bvhModels = this.createBVH(bvhModels).order.map(i => bvhModels[i]);
    const bvhStart = performance.now();
    const bvh = this.bvh = this.createBVH(this.bvhModels);
    const buildTime = performance.now() - bvhStart;
    this.models = [...this.bvhModels, ...this.staticModels.filter(model => !isBVHModel(model)), ...this.dynamicModels, this.sky];
    //the model target of the gBuffer packs both into 32 bits, see packModelTriangle in gBuffer.wgsl
    const modelMax = 2 ** (32 - Scene.gBufferTriangleBits), triangleMax = 2 ** Scene.gBufferTriangleBits;
    if(this.models.length > modelMax) throw new Error(`Scene: ${this.models.length} models, the gBuffer holds at most ${modelMax}`);
    if(this.mesh.triangleCount > triangleMax) throw new Error(`Scene: ${this.mesh.triangleCount} mesh triangles, the gBuffer holds at most ${triangleMax}`);

    this.sceneData = new Float32Array(this.models.length * this.floatsPerPrimitive);
    this.sceneBuffer = this.renderer.createBuffer( this.sceneData.length * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
    this.writeSceneBuffer();

    //the node count only depends on the box count, a BVH made again fits
    this.bvhNodeData = new ArrayBuffer(Math.max(bvh.nodeCount, 1) * ModelBVH.bytesPerNode);
    this.bvhBuffer = this.renderer.createBuffer(this.bvhNodeData.byteLength, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
    this.writeBVH(bvh);
    if(LogGL.ENABLED) LogGL.log('scene: models', this.models.length, 'BVH nodes', bvh.nodeCount, 'depth', bvh.depth, 'build', buildTime.toFixed(2), 'ms');
    if(bvh.nodeCount > 0xffff) LogGL.error('scene: more BVH nodes than the stack entries of rayTraceScene.wgsl can index');

    //the sky is left out of the spheres and goes last: it covers the whole screen and is drawn after everything else, see SceneRendererForward
    const skyIndex = this.models.length - 1;
    const indices: number[] = [];
    for(const type of Scene.instancedTypes){
      this.instanceOffsets[type] = indices.length;
      this.models.forEach((model, i) => {
        if(model.primitiveType == type && i != skyIndex) indices.push(i);
      });
      this.instanceCounts[type] = indices.length - this.instanceOffsets[type];
    }
    this.skyInstanceOffset = indices.length;
    indices.push(skyIndex);
    this.instanceIndices = new Uint32Array(indices);
    this.modelDistances = new Float32Array(this.models.length);
    this.modelIndicesByType = this.renderer.createBuffer(indices.length * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
    this.renderer.writeBuffer(this.modelIndicesByType, this.instanceIndices);
  }

  //the closest model whose box is hit by the ray, not the sky. The box of a model is its -1 to 1 cube, of a mesh the box
  //around its triangles
  public pick(ray:Ray):Model | null {
    const origin = new Vector3();
    const direction = new Vector3();
    let closest = Infinity;
    let picked: Model | null = null;
    for(const model of this.models){
      if(model === this.sky || !model.pickable) continue;
      //into the space of the model. The direction is not normalized, so the distance along it is the world distance
      const inverse = model.transform.worldMatrix.inverse;
      origin.copy(ray.origin).transform(inverse);
      direction.copy(ray.origin).add(ray.direction).transform(inverse).subtract(origin);
      const half = model.primitiveType == PrimitiveType.MESH ? this.mesh.halfExtents : Scene.unitHalfSize;
      //slabs
      let near = 0, far = closest;
      for(let axis = 0; axis < 3 && near <= far; axis++){
        const o = axis == 0 ? origin.x : axis == 1 ? origin.y : origin.z;
        const d = axis == 0 ? direction.x : axis == 1 ? direction.y : direction.z;
        const h = axis == 0 ? half.x : axis == 1 ? half.y : half.z;
        const t0 = (-h - o) / d, t1 = (h - o) / d;
        near = Math.max(near, Math.min(t0, t1));
        far = Math.min(far, Math.max(t0, t1));
      }
      if(near <= far){
        closest = near;
        picked = model;
      }
    }
    return picked;
  }

  private static readonly unitHalfSize = new Vector3(1, 1, 1);

  /*
  Moves a sphere of radius (in m) from from to to, and changes to into where it stops: out of every model but the sky,
  it slides along them. In steps of half the radius, so it can't pass through a thin wall (the banners) in one step,
  and each step is pushed out of the models, see pushOutSphere. For the camera, see IrradianceCacheDraw
   */
  public collideSphere(from:Vector3, to:Vector3, radius:number){
    const delta = Vector3.subtract(to, from);
    const steps = Math.min(Math.max(Math.ceil(delta.length() / (radius * .5)), 1), 64);
    delta.multiplyScalar(1 / steps);
    const position = from.clone();
    for(let i = 0; i < steps; i++){
      position.add(delta);
      this.pushOutSphere(position, radius);
    }
    //a NaN would reach the TAA and the lightmap through the camera
    if(Number.isFinite(position.x + position.y + position.z)) to.copy(position);
  }

  //moves center out of the models: a sphere of radius at center at most touches them
  private pushOutSphere(center:Vector3, radius:number){
    const local = new Vector3();
    for(const model of this.models){
      if(model === this.sky) continue;
      const m = model.transform.worldMatrix.m;
      //the length of every axis of the model, and the center along them, in m
      const sx = Math.hypot(m[0], m[1], m[2]), sy = Math.hypot(m[4], m[5], m[6]), sz = Math.hypot(m[8], m[9], m[10]);
      const dx = center.x - m[12], dy = center.y - m[13], dz = center.z - m[14];
      //the bounding sphere first, it skips most models
      const bound = this.getBoundingRadius(model) + radius;
      if(dx * dx + dy * dy + dz * dz > bound * bound) continue;

      if(model.primitiveType == PrimitiveType.MESH){
        //a uniform scale, see createSponza: the radius scales with it
        local.copy(center).transform(model.transform.worldMatrix.inverse);
        if(this.mesh.pushOutSphere(local, radius / sx)) center.copy(local.transform(model.transform.worldMatrix));
        continue;
      }
      local.setValues(
        (dx * m[0] + dy * m[1] + dz * m[2]) / sx,
        (dx * m[4] + dy * m[5] + dz * m[6]) / sy,
        (dx * m[8] + dy * m[9] + dz * m[10]) / sz,
      );
      if(!Scene.pushOutOfPrimitive(model.primitiveType, local, sx, sy, sz, radius)) continue;
      //back along the unit axes
      const ux = local.x / sx, uy = local.y / sy, uz = local.z / sz;
      center.setValues(
        m[12] + m[0] * ux + m[4] * uy + m[8] * uz,
        m[13] + m[1] * ux + m[5] * uy + m[9] * uz,
        m[14] + m[2] * ux + m[6] * uy + m[10] * uz,
      );
    }
  }

  /*
  p: the center of the sphere along the axes of the model, in m, from its center. sx, sy and sz: the half size of the
  model along them, the length of the axes of its world matrix (the primitives fill the -1 to 1 cube: a cylinder along
  y, see iCylinder in rayTraceScene.wgsl). Moves p out to radius from the surface, the shortest way out when it is
  inside. Like LightmapMesh.pushOutSphere only when it is deeper in than PUSH_SLACK of the radius. Returns whether
  it moved
   */
  private static pushOutOfPrimitive(type:PrimitiveType, p:Vector3, sx:number, sy:number, sz:number, radius:number):boolean{
    const contact = radius * (1 - PUSH_SLACK);
    if(type == PrimitiveType.SPHERE){
      const r = Math.max(sx, sy, sz);
      const length = p.length();
      if(length >= r + contact) return false;
      if(length > 0) p.multiplyScalar((r + radius) / length);
      else p.setValues(0, r + radius, 0);
      return true;
    }
    if(type == PrimitiveType.CUBE){
      const qx = Math.min(Math.max(p.x, -sx), sx), qy = Math.min(Math.max(p.y, -sy), sy), qz = Math.min(Math.max(p.z, -sz), sz);
      const dx = p.x - qx, dy = p.y - qy, dz = p.z - qz;
      const distance = Math.hypot(dx, dy, dz);
      if(distance >= contact) return false;
      if(distance > 0){
        const push = radius / distance;
        p.setValues(qx + dx * push, qy + dy * push, qz + dz * push);
        return true;
      }
      //inside: out through the nearest face
      const ex = sx - Math.abs(p.x), ey = sy - Math.abs(p.y), ez = sz - Math.abs(p.z);
      if(ex <= ey && ex <= ez) p.x = Math.sign(p.x || 1) * (sx + radius);
      else if(ey <= ez) p.y = Math.sign(p.y || 1) * (sy + radius);
      else p.z = Math.sign(p.z || 1) * (sz + radius);
      return true;
    }
    if(type == PrimitiveType.CYLINDER){
      const r = Math.max(sx, sz);
      const radial = Math.hypot(p.x, p.z);
      const qScale = radial > r ? r / radial : 1;
      const qx = p.x * qScale, qy = Math.min(Math.max(p.y, -sy), sy), qz = p.z * qScale;
      const dx = p.x - qx, dy = p.y - qy, dz = p.z - qz;
      const distance = Math.hypot(dx, dy, dz);
      if(distance >= contact) return false;
      if(distance > 0){
        const push = radius / distance;
        p.setValues(qx + dx * push, qy + dy * push, qz + dz * push);
        return true;
      }
      //inside: out through the side or a cap, whichever is nearer
      if(r - radial <= sy - Math.abs(p.y)){
        if(radial > 0){
          const scale = (r + radius) / radial;
          p.x *= scale;
          p.z *= scale;
        }else{
          p.x = r + radius;
        }
      }else{
        p.y = Math.sign(p.y || 1) * (sy + radius);
      }
      return true;
    }
    return false;
  }

  //the radius of a sphere around the world position of the model that contains it: of a sphere its longest axis, else
  //half the diagonal of its box
  public getBoundingRadius(model:Model):number {
    const m = model.transform.worldMatrix.m;
    const x = Math.hypot(m[0], m[1], m[2]), y = Math.hypot(m[4], m[5], m[6]), z = Math.hypot(m[8], m[9], m[10]);
    if(model.primitiveType == PrimitiveType.SPHERE) return Math.max(x, y, z);
    const half = model.primitiveType == PrimitiveType.MESH ? this.mesh.halfExtents : Scene.unitHalfSize;
    return Math.hypot(half.x * x, half.y * y, half.z * z);
  }

  //after the transform of the model changed: writes it to sceneBuffer, and refits the BVH when it is in it: the boxes
  //above it follow, the tree stays the same. Cheap enough for every frame of a drag, see rebuildBVH for after it. A BVH
  //model has to stay axis aligned
  public moveModel(model:Model){
    const index = this.models.indexOf(model);
    if(index < 0) return;
    this.writeModel(index);
    const o = index * this.floatsPerPrimitive;
    this.renderer.device.queue.writeBuffer(this.sceneBuffer, o * 4, this.sceneData, o, this.floatsPerPrimitive);

    if(index < this.bvhModels.length){
      this.getBounds(model, this.bvhBoxMin[index], this.bvhBoxMax[index]);
      this.bvh.refit(index);
      this.writeBVH(this.bvh);
      this.bvhRefitted = true;
    }
  }

  //makes the BVH again when it was refitted by moveModel, after a drag: a box that moved far is in the wrong part of the
  //refitted tree, which makes the boxes above it large
  public rebuildBVH(){
    if(!this.bvhRefitted) return;
    this.bvhRefitted = false;
    const buildStart = performance.now();
    this.bvh = new ModelBVH(this.bvhBoxMin, this.bvhBoxMax, Scene.bvhStackSize + 1);
    if(LogGL.ENABLED) LogGL.log('scene: BVH rebuilt in', (performance.now() - buildStart).toFixed(2), 'ms, depth', this.bvh.depth);
    this.writeBVH(this.bvh);
  }

  //sorts the instances of every primitive type front to back, so the depth test rejects the hidden fragments before they are shaded.
  //on the distance from the camera to the world bounding box of the model, so a large floor the camera stands on goes first
  public sortFrontToBack(cameraPosition:Vector3){
    const m = this.sceneData;
    const distances = this.modelDistances;
    const cx = cameraPosition.x, cy = cameraPosition.y, cz = cameraPosition.z;
    for(let i = 0; i < this.models.length; i++){
      //the world matrix is the first in the model data. The primitives fit in the -1 to 1 cube,
      //so the half size of the bounding box is the sum of the absolute matrix columns
      const o = i * this.floatsPerPrimitive;
      const dx = Math.max(Math.abs(m[o + 12] - cx) - (Math.abs(m[o]) + Math.abs(m[o + 4]) + Math.abs(m[o + 8])), 0);
      const dy = Math.max(Math.abs(m[o + 13] - cy) - (Math.abs(m[o + 1]) + Math.abs(m[o + 5]) + Math.abs(m[o + 9])), 0);
      const dz = Math.max(Math.abs(m[o + 14] - cz) - (Math.abs(m[o + 2]) + Math.abs(m[o + 6]) + Math.abs(m[o + 10])), 0);
      distances[i] = dx * dx + dy * dy + dz * dz;
    }
    const compare = (a:number, b:number) => distances[a] - distances[b];
    for(const type of Scene.instancedTypes){
      const offset = this.instanceOffsets[type];
      this.instanceIndices.subarray(offset, offset + this.instanceCounts[type]).sort(compare);
    }
    this.renderer.writeBuffer(this.modelIndicesByType, this.instanceIndices);
  }

  //GBUFFER_TRIANGLE_BITS of gBuffer.wgsl
  private static readonly gBufferTriangleBits = 18;

  //BVH_STACK_SIZE of rayTraceScene.wgsl. A larger stack costs registers: 32 made updateOctree 1.09x slower
  private static readonly bvhStackSize = 16;

  //the types that are drawn instanced, in modelIndicesByType
  public static readonly instancedTypes = [PrimitiveType.SPHERE, PrimitiveType.CUBE, PrimitiveType.CYLINDER, PrimitiveType.MESH];

  //emissive, see isSky in rayTraceScene.wgsl
  public get skyColor():Vector3{
    return this.sky.color;
  }

  //binds what the ray tracer in rayTraceScene.wgsl needs
  public bind(shader:ShaderBase){
    shader.setBuffer('sceneBuffer', this.sceneBuffer);
    shader.setBuffer('bvhBuffer', this.bvhBuffer);
    shader.setBuffer('meshBuffer', this.meshBuffer);
    shader.setFloat('modelCount', this.models.length);
    shader.setFloat('bvhModelCount', this.bvhModels.length);
    shader.setVector3('lightDirection', this.sunDirection);
    this.boundShaders.add(shader);
  }

  //for the shaders that show the sky color where nothing is hit
  public bindSkyColor(shader:ShaderBase){
    shader.setVector3('skyColor', this.sky.color);
    this.skyColorShaders.add(shader);
  }

  //moves the sun and changes the color of the sky, in all the bound shaders and in sceneBuffer (the sky is emissive)
  public setSun(direction:Vector3, skyColor:Vector3){
    this.sunDirection.copy(direction);
    for(const shader of this.boundShaders) shader.setVector3('lightDirection', this.sunDirection);

    this.sky.color.copy(skyColor);
    for(const shader of this.skyColorShaders) shader.setVector3('skyColor', this.sky.color);
    //only the color of the sky, the last model. See writeSceneBuffer
    const o = (this.models.length - 1) * this.floatsPerPrimitive + 16 + 16 + 4;
    this.sceneData[o] = skyColor.x;
    this.sceneData[o + 1] = skyColor.y;
    this.sceneData[o + 2] = skyColor.z;
    this.renderer.device.queue.writeBuffer(this.sceneBuffer, o * 4, this.sceneData, o, 3);
  }

  //binds what the path tracer in pathTrace.wgsl needs, on top of bind
  public bindPathTrace(shader:ShaderBase){
    this.bind(shader);
    shader.setTexture('blueNoiseTexture', this.blueNoise);
    this.pathTraceShaders.push(shader);
  }

  //false: the path tracers use white noise, to compare with
  public setBlueNoise(enabled:boolean){
    for(const shader of this.pathTraceShaders) shader.setConstant('BLUE_NOISE', enabled);
  }

  //Sponza from its .glb, at its place in it (in m, see SPONZA_SCALE): its floor is at about 0 and its courtyard, open to
  //the sky, goes from about -10.5 to 7 in x and -2 to 1 in z. Its roof is at about 13 m. Sets the sky radius
  private createSponza(){
    const geometry = new GLBGeometry(this.sponzaLoader.data, skipSponzaMaterial);
    const materialColors = geometry.materials.map((_, i) => {
      const color = SPONZA_COLORS[i] ?? SPONZA_STONE;
      return LightmapMesh.packColor(color.x, color.y, color.z, SPONZA_TRANSMISSION[i] ?? 0);
    });
    const colors = geometry.triangleMaterials.map(material => materialColors[material]);
    this.mesh = new LightmapMesh(geometry.positions, geometry.normals, geometry.uvs, geometry.indices, colors, SPONZA_CHART_GAP / SPONZA_SCALE);
    this.normalMaps.init(geometry, this.sponzaLoader.images);
    if(LogGL.ENABLED) LogGL.log('scene: normal maps', this.normalMaps.layerCount, 'on', this.normalMaps.mappedTriangles, 'of', this.mesh.triangleCount, 'triangles');

    const center = this.mesh.sourceCenter.clone().multiplyScalar(SPONZA_SCALE);
    const scale = this.mesh.sourceScale * SPONZA_SCALE;
    const sponza = new Model();
    sponza.primitiveType = PrimitiveType.MESH;
    sponza.transform.position = center;
    sponza.transform.scaleScalar = scale;
    //the albedo is per triangle
    sponza.color = new Vector3(1, 1, 1);
    sponza.pickable = false;
    this.staticModels.push(sponza);

    //past the farthest corner of its box. That corner has to stay within SKY_RADIUS of rayTraceScene.wgsl (.99 of the
    //radius), or isSky takes it for the sky
    const half = this.mesh.halfExtents;
    const farthest = Math.hypot(Math.abs(center.x) + half.x * scale, Math.abs(center.y) + half.y * scale, Math.abs(center.z) + half.z * scale);
    this.skyRadius = farthest + .5;
    //not with the transform: scaleScalar has no getter, its NaN made isSky true everywhere
    if(!(this.skyRadius <= this.size)) LogGL.error('scene: the sky radius', this.skyRadius.toFixed(1), 'is larger than the scene size', this.size);
  }

  //on the floor of the courtyard (at about 0), one in the sun and one in the shadow of the wall on the +z side
  private createDynamicModels(){
    const sphere = new Model();
    sphere.transform.scaleScalar = .6;
    sphere.transform.position = new Vector3(-3, .6, -1.1);
    sphere.color = new Vector3(.9, .1, .1);
    sphere.primitiveType = PrimitiveType.SPHERE;
    this.dynamicModels.push(sphere);

    const cylinder = new Model();
    cylinder.transform.scale = new Vector3(.4, 1, .4);
    cylinder.transform.position = new Vector3(3, 1, .3);
    cylinder.color = new Vector3(.1, .1, .9);
    cylinder.primitiveType = PrimitiveType.CYLINDER;
    this.dynamicModels.push(cylinder);
  }

  //the sky sphere encloses the scene, so every ray hits something. See isSky in rayTraceScene.wgsl
  private createSky(radius:number):Model{
    const sky = new Model();
    sky.transform.scaleScalar = radius;
    sky.color = new Vector3(0.25, 0.5, 1).multiplyScalar(4.);
    sky.primitiveType = PrimitiveType.SPHERE;
    return sky;
  }

  //true when every axis of the model is along a world axis, so the world bounding box of a cube is the cube
  private isAxisAligned(model:Model):boolean{
    const m = model.transform.worldMatrix.m;
    for(let column = 0; column < 3; column++){
      const x = Math.abs(m[column * 4]), y = Math.abs(m[column * 4 + 1]), z = Math.abs(m[column * 4 + 2]);
      const max = Math.max(x, y, z);
      if(x + y + z - max > max * 1e-5) return false;
    }
    return true;
  }

  //the world bounding box of the model. The primitives fit in the -1 to 1 cube
  private getBounds(model:Model, min:Vector3, max:Vector3){
    const corner = new Vector3();
    min.setValues(Infinity, Infinity, Infinity);
    max.setValues(-Infinity, -Infinity, -Infinity);
    for(let i = 0; i < 8; i++){
      corner.setValues(i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1).transform(model.transform.worldMatrix);
      min.min(corner);
      max.max(corner);
    }
  }

  //over the boxes of the models, its leaves are indices into models. Keeps the boxes for moveModel
  private createBVH(models:Model[]):ModelBVH{
    this.bvhBoxMin = models.map(() => new Vector3());
    this.bvhBoxMax = models.map(() => new Vector3());
    models.forEach((model, i) => this.getBounds(model, this.bvhBoxMin[i], this.bvhBoxMax[i]));
    //limited to the stack of the traversal, a node pushes at most one child
    return new ModelBVH(this.bvhBoxMin, this.bvhBoxMax, Scene.bvhStackSize + 1);
  }

  private writeBVH(bvh:ModelBVH){
    bvh.setNodeData(this.bvhNodeData);
    this.renderer.writeBuffer(this.bvhBuffer, this.bvhNodeData);
    //a node pushes at most one child on the stack, a leaf none
    if(bvh.depth - 1 > Scene.bvhStackSize) LogGL.error('scene: the BVH is deeper than the traversal stack in rayTraceScene.wgsl');
  }

  private writeSceneBuffer(){
    for(let i = 0; i < this.models.length; i++) this.writeModel(i);
    this.renderer.writeBuffer(this.sceneBuffer, this.sceneData);
  }

  //into sceneData
  private writeModel(i:number){
    const model = this.models[i];
    const sceneData = this.sceneData;
    let o = i * this.floatsPerPrimitive;
    sceneData.set(model.transform.worldMatrix.m, o);
    sceneData.set(model.transform.worldMatrix.inverse.m, o + 16);
    const q = model.transform.worldRotation;
    o += 32;
    sceneData[o++] = q.x;
    sceneData[o++] = q.y;
    sceneData[o++] = q.z;
    sceneData[o++] = q.w;
    sceneData[o++] = model.color.x;
    sceneData[o++] = model.color.y;
    sceneData[o++] = model.color.z;
    sceneData[o++] = model.primitiveType;
    //the lengths of the axes of the world matrix, so a shader doesn't take them per pixel
    const m = model.transform.worldMatrix.m;
    sceneData[o++] = Math.hypot(m[0], m[1], m[2]);
    sceneData[o++] = Math.hypot(m[4], m[5], m[6]);
    sceneData[o] = Math.hypot(m[8], m[9], m[10]);
  }

}

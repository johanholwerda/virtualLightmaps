import ComputeShader from "webGPU-framework/renderer/material/ComputeShader";
import VertexFragmentShader from "webGPU-framework/renderer/material/VertexFragmentShader";
import Renderer from "webGPU-framework/renderer/render/Renderer";
import ParamGroup from "webGPU-framework/utils/params/ParamGroup";
import RenderTexture from "webGPU-framework/renderer/texture/RenderTexture";
import Camera from "webGPU-framework/renderer/camera/Camera";
import ParamLog from "webGPU-framework/utils/params/ParamLog";
import updateVirtualLightmap from './updateVirtualLightmap.wgsl?raw';
import resolveVirtualLightmap from './resolveVirtualLightmap.wgsl?raw';
import virtualLightmap from './virtualLightmap.wgsl?raw';
import hash from 'webGPU-framework/shaders/hash.wgsl?raw';
import toneMap from 'webGPU-framework/shaders/toneMap.wgsl?raw';
import rayTraceScene from "../includes/rayTraceScene.wgsl?raw";
import pathTrace from "../includes/pathTrace.wgsl?raw";
import normalPacking from 'webGPU-framework/shaders/normalPacking.wgsl?raw';
import gBufferPacking from '../includes/gBuffer.wgsl?raw';
import cameraRay from '../includes/cameraRay.wgsl?raw';
import Scene from "../scene/Scene";
import ParamFloat from "webGPU-framework/utils/params/ParamFloat";
import ParamBool from "webGPU-framework/utils/params/ParamBool";
import ParamInt from "webGPU-framework/utils/params/ParamInt";
import ParamSelect from "webGPU-framework/utils/params/ParamSelect";
import Vector3 from "webGPU-framework/renderer/math/Vector3";
import Vector4 from "webGPU-framework/renderer/math/Vector4";
import r2 from 'webGPU-framework/shaders/r2.wgsl?raw';
import LightmapDebugPanel from "../debug/LightmapDebugPanel";

//the lightmap sizes of the dropdown, see sizeParam
const SIZE_OPTIONS = [1024, 1536, 2048, 3072, 4096, 6144];

//the settings of the quality dropdown, see qualityParam. Picking one sets these params, which can still be changed one
//by one after. A lower lightmapSize needs a lower texelsPerPixel, otherwise the lightmap is continuously full
type QualitySetting = {lightmapSize: number, texelsPerPixel: number, sampleCount: number, referenceCellSize: number, traceSamplesMax: number, accumulationMax: number, halfRes: boolean};
const QUALITY_NAMES = ['low', 'medium', 'high', 'max'];
const QUALITY_SETTINGS: QualitySetting[] = [
  //halving traceSamplesMax makes it be clamped to the max almost all the time. Lowering smooths out the frame duration spikes
  {lightmapSize: 2048, texelsPerPixel: Math.sqrt(1/64), sampleCount: 8, referenceCellSize: Math.sqrt(32 ), traceSamplesMax: 256, accumulationMax: 1024, halfRes: true},
  {lightmapSize: 3072, texelsPerPixel: Math.sqrt(1/32), sampleCount: 16, referenceCellSize: Math.sqrt(16), traceSamplesMax: 512, accumulationMax: 1024, halfRes: true},
  {lightmapSize: 4096, texelsPerPixel: Math.sqrt(1/16), sampleCount: 24, referenceCellSize: Math.sqrt(8), traceSamplesMax: 1024, accumulationMax: 8192, halfRes: false},
  {lightmapSize: 6144, texelsPerPixel: Math.sqrt(1/8), sampleCount: 32, referenceCellSize: Math.sqrt(4), traceSamplesMax: 2048, accumulationMax: 8192, halfRes: false},
];
const QUALITY_DEFAULT = QUALITY_NAMES.indexOf('high');

//the options of the shadowDetail dropdown: the resolution of the sun visibility at the edges of the shadows along a side,
//as a multiple of that of the indirect light. Index 0 is refineVisibility off, else the index is refineLevels
const SHADOW_DETAIL_NAMES = ['off', '2x', '4x', '8x'];
const SHADOW_DETAIL_DEFAULT = SHADOW_DETAIL_NAMES.indexOf('4x');
//the fineLaneRays of each option. At 4x 2 rays are as good as 4 (Sponza, 1080p, high: the error of the visibility at the
//edges against per pixel rays the same, converged and while the sun turns) for half the rays. At 8x the finest texels
//are about a pixel, a quarter of those of 4x, so they get a quarter of the lane samples: 4 rays have a third less
//error while the sun turns than 2. The rays cost about .1 ms per ray while the sun moves, in visibility_main
const SHADOW_DETAIL_LANE_RAYS = [0, 2, 2, 4];

//the light of the scene in a frame, see getLightDistance: the sun (its color times its brightness, and its direction)
//and the sky
type LightState = {sun: Vector3, direction: Vector3, sky: Vector3};
//how far the light can be off the light now, as a part of it (see getLightDistance), before the lighting of the frames
//it was there in is no cached bounce light: the noon sun and sky of Sponza with the sun turned about 10 degrees, or a
//tenth brighter or darker. See updateLightJump
const LIGHT_JUMP = .1;
//the steps of the light the history of updateLightJump keeps
const LIGHT_JUMP_STEP = LIGHT_JUMP / 8;
const luminance = (c:Vector3) => c.x * .2126 + c.y * .7152 + c.z * .0722;
const DEG = 180 / Math.PI;

//what the resolve draws: the lit scene, a part of its light or a debug view. The VIEW_ constants of
//resolveVirtualLightmap.wgsl, picked by the draw mode, see IrradianceCacheDraw
export enum VirtualLightmapView {
  FULL,
  //the scene lit by the indirect light only, of the texels as they are: without the relighting for the normal maps
  //(see getRelighting in resolveVirtualLightmap.wgsl). BENT_NORMALS is with it
  INDIRECT,
  //by the sun only: with BENT_NORMALS it is FULL
  DIRECT,
  //the light of FULL without the albedo
  LIGHTING,
  //the visibility of the sun the texels hold, white where it is lit
  SUN_VISIBILITY,
  //over FULL: the tiles of the level of the pixel in a color each, their texels as a checkerboard
  TILES,
  //over FULL: the level of the pixel in a color
  LEVELS,
  //over FULL: the pixels of texels that still take samples, that hold less than accumulationMax, in yellow
  CONVERGING,
  //over FULL: the pixels whose visibility is of a fine texel (see refineVisibility) in cyan, the ones that trace their
  //own shadow rays (see pixelShadowRays) in orange
  FINE_VISIBILITY,
  //over FULL: the pixels no texel covers in red, the ones without visibility of the sun in magenta
  HOLES,
  //only the feed (see rayFeedPaths), the rest unlit: the lighting of the feed texel of every pixel, more yellow the
  //less of rayFeedPaths paths it holds. Shows how much of the scene the rays have filled. What is in view stops
  //filling when the cells have lighting there: look at what was out of view before. See getFeedColor in
  //resolveVirtualLightmap.wgsl
  FEED_TILES,
  //the lightmap itself instead of the scene, as a square with black borders next to it. It doesn't move with the
  //camera, so it gets no TAA pass, see usesTAAPass in IrradianceCacheDraw
  LIGHTMAP,
  //over FULL: where the adaptive update filled the indirect texel of the pixel from a coarser level, green from 2
  //levels above, yellow from 1, and red where it is traced because its paths hit something near. See getAdaptiveColor
  //in resolveVirtualLightmap.wgsl
  ADAPTIVE,
  //the scene lit by the indirect light only, relit for the shading normal of the pixel as in FULL (with
  //DIRECTIONAL_LIGHTMAP, see getRelighting in resolveVirtualLightmap.wgsl): together with DIRECT it is FULL. Without
  //DIRECTIONAL_LIGHTMAP as INDIRECT
  BENT_NORMALS,
}

//the views that halfRes draws from the half resolution samples: the others use the surface, the level or the counts
//of the texels of the pixel, see HALF_RES in resolveVirtualLightmap.wgsl
const HALF_RES_VIEWS = [VirtualLightmapView.FULL, VirtualLightmapView.INDIRECT, VirtualLightmapView.DIRECT, VirtualLightmapView.LIGHTING,
  VirtualLightmapView.SUN_VISIBILITY, VirtualLightmapView.HOLES, VirtualLightmapView.BENT_NORMALS];

/*
the diffuse lighting cached in a lightmap of a fixed size, which only holds what is (and was) in view.
-the charts are the faces of the models: every primitive has 6, see getSurface in virtualLightmap.wgsl. The lighting is
 interpolated on a face, never from one face to another
-a face has texels at power of 2 sizes (levels), the level in use is the one with about texelsPerPixel texels per screen pixel.
 The level 0 texels are texelSizeMin, which is the limit on the texels per m
-the lightmap is cut in tiles of tileSize x tileSize texels. A tile of a face at a level only gets a place in the lightmap when a
 pixel uses it, so a large floor takes no more than the part that is seen, at the resolution it is seen at. The place is a slot
 of a hash map on (face, level, tile), so finding the texels of a pixel is 1 lookup for the whole tile
-a tile that is out of view keeps its place and its lighting, until another tile needs the place: then a tile that was
 unused for long makes room, see findOrInsert in updateVirtualLightmap.wgsl
-a texel holds its indirect light and the visibility of the sun apart, each with its own count and its own history while
 the light changes. The resolve adds the sun with the cosine of the shading normal of every pixel, see texelExtraBuffer in
 updateVirtualLightmap.wgsl. The texels of a cell are indirectLevelOffset levels coarser than texelsPerPixel: the
 indirect light changes slower over a surface, and its paths are most of the cost, so a level coarser is a quarter of
 it. The visibility shares those texels where it doesn't vary, and has texels refineLevels finer at the edges of the
 shadows
The update is like the one of SpatialHash: a random pixel per screen cell gets sampleCount paths, which end in the cached lighting
of their first hit, and the result is accumulated in the texel of the pixel and in the texels of the coarser levels above it.
But only 1 cell per texel traces per frame, the winner of a random bid, and a texel that holds accumulationMax paths takes no
more while the light doesn't change. So the cost follows the texels that are still converging, not the pixels: a low
texelsPerPixel or a converged view costs little. See claim_main in updateVirtualLightmap.wgsl.
The resolve interpolates the 4 nearest texels of 2 levels, see resolveVirtualLightmap.wgsl
 */
export default class VirtualLightmap {
  private renderer: Renderer;
  //the passes of the update, see claim_main in updateVirtualLightmap.wgsl. updateShader traces the paths,
  //visibilityShader the sun visibility of the cells that trace no paths
  private claimShader: ComputeShader;
  private selectShader: ComputeShader;
  public updateShader: ComputeShader;
  private visibilityShader: ComputeShader;
  private refreshShader: ComputeShader;
  //the stats pass of the debug panel (rayGraph), see stats_main in updateVirtualLightmap.wgsl. Made here with the others,
  //so it gets every uniform, constant and buffer they get. Its pipeline is only made when the panel is first on
  private statsShader: ComputeShader;
  //all the update passes: they share the uniforms of the path tracer, see IrradianceCacheDraw
  public readonly updateShaders: ComputeShader[];
  private resolveMaterial: VertexFragmentShader;
  //halfRes: the lookups of the texels at a quarter of the pixels, into halfResTarget, which the resolve blends. See
  //HALF_RES in resolveVirtualLightmap.wgsl
  private halfResMaterial: VertexFragmentShader;
  private halfResTarget: RenderTexture;
  private halfRes!: ParamBool;
  private pixelShadowRays!: ParamBool;
  //the buffers that follow the size of the lightmap, see createLightmapBuffers
  private tileBuffer!: GPUBuffer;
  private tileTimeBuffer!: GPUBuffer;
  private lightingBuffer!: GPUBuffer;
  //per texel the sun visibility, and with directional how its indirect light changes with the normal. See
  //texelExtraBuffer in updateVirtualLightmap.wgsl
  private texelExtraBuffer!: GPUBuffer;
  //per texel the highest bids of this frame, of its visibility and of its indirect light
  private claimBuffer!: GPUBuffer;
  //the cells that trace paths this frame, the ones that trace only visibility, and per screen cell the 2 texels it bids
  //on (from the claim pass to the select pass), and with adaptive the one its paths go to: 4 or 5 slots per screen
  //cell. Grows with the resolution
  private traceCellsBuffer: GPUBuffer | null = null;
  //the words per cell traceCellsBuffer was made with
  private traceCellsWords = 0;
  //the workgroups of the trace pass and the cell count, written by the select pass. Then the cells that wanted to trace,
  //of the even and of the odd frames, the tile slots in use, the cell count and the workgroups of the visibility pass,
  //and the cells of the screen by what they did for the debug panel: see traceArgs in updateVirtualLightmap.wgsl. An
  //evicted tile is replaced, so only the inserts in empty slots count
  private traceArgsBuffer: GPUBuffer;
  //a copy of the workgroups of traceArgsBuffer, of the trace pass and at byte 16 of the visibility pass: a buffer can't
  //be the indirect buffer and storage of the same dispatch
  private traceIndirectBuffer: GPUBuffer;
  //the workgroups of the visibility pass in traceArgsBuffer and in traceIndirectBuffer, in bytes
  private readonly visibilityArgsOffset = 32;
  private readonly visibilityIndirectOffset = 16;
  //the texels along a side of the lightmap, the lightmapSize uniform of the shaders. Set by sizeParam, which recreates
  //the buffers and resets the lightmap, see createLightmapBuffers. A uniform and not an override constant, like
  //tileCount and cellSize: a quality switch changes them, and as constants every update pass and the resolve were
  //compiled again then, which stalled about 17 s per level not used before (Sponza, 1080p). As uniforms they cost
  //no GPU time that shows (appBench timing)
  public size = 4096;
  private readonly tileSize = 8;
  public tileCount = 0;
  private sizeParam!: ParamSelect;
  private texelsPerPixel!: ParamFloat;
  //screen pixels along a side of the cells that each get a sample per frame, like SpatialHash. At a screen height of
  //referenceHeight: the cells follow the resolution like the texels do, so a 4K screen has the cells (and the paths per
  //frame) of a 1080p one, see getCellSize
  private referenceCellSize!: ParamInt;
  //the cellSize uniform of the update shaders, in pixels of the screen as it is
  private cellSize = 4;
  //the EVICT_FIRST of the shaders, see evictFirstParam
  private evictFirst = false;
  private evictFirstParam!: ParamBool;
  //the DIRECTIONAL_LIGHTMAP of the shaders, see directionalParam
  private directional = true;
  private directionalParam!: ParamBool;
  //the ADAPTIVE_LIGHTMAP of the shaders, see adaptiveParam
  private adaptive = false;
  private adaptiveParam!: ParamBool;
  private evictFrames!: ParamFloat;
  private evictDistance!: ParamFloat;
  //the frames a tile is unused at least before it can go, however far the camera went. See getEvictFrames
  private readonly evictFramesMin = 2;
  //where the camera was in the last frames, the newest last: at most evictFrames of them
  private cameraHistory: {frame: number, position: Vector3}[] = [];
  //the screen height texelsPerPixel is for, see getPixelSize
  private readonly referenceHeight = 1080;
  private readonly workGroupSizeX = 8;
  private readonly workGroupSizeY = 8;
  //the most threads that share the paths of a cell, see getTraceLanes and trace_main in updateVirtualLightmap.wgsl
  private readonly traceLanesMax = 8;
  //the samples a resolved texel goes back to when the light stops changing, as a part of accumulationMax: the lighting
  //it holds lags behind the light, the new samples refresh it. Twice, so the square of this part of the lagging lighting
  //stays in the texel. See refresh_main
  private readonly refreshFraction = 1 / 8;
  //frames until the second refresh, 0 when none is due
  private refreshFrames = 0;
  private reset = true;
  private scene!: Scene;
  private accumulationMax!: ParamFloat;
  private directAccumulationMax!: ParamInt;
  private sampleCount!: ParamInt;
  private traceSamplesMax!: ParamInt;
  private changeFrames!: ParamFloat;
  //Scene.sunChanging of the previous frame
  private sunChanging = false;
  //the last drags, the newest first (the oldest ones merged, see mergeOldestStrokes), each as a capsule around where the
  //model went from the start of the drag to its end. A texel in its influence that was last sampled before the end of
  //the drag is reset, see resetStaleTexel in updateVirtualLightmap.wgsl. points: where the model went, for the width of
  //the capsule
  private dragStrokes: {points: Vector3[], from: Vector3, to: Vector3, radius: number, model: number, endFrame: number}[] = [];
  //the DRAG_STROKE_COUNT of the shaders
  private readonly dragStrokeCount = 4;
  //the first of dragStrokes is of the drag that is going on
  private dragStrokeActive = false;
  //during a drag a texel in its influence that had no sample for this many times changeFrames frames is reset: it is
  //not following the drag
  private readonly dragStaleFactor = 4;
  private dragModelIndex = 0;
  private dragModelRadius = 0;
  //the first and the last frame of the last time the sun moved, 0 when it never did. Tells how far the lighting of
  //a tile that was out of view is behind, see getStaleFrames in updateVirtualLightmap.wgsl
  private lightChangeStart = 0;
  private lightChangeEnd = 0;
  //the light of the frames since lightJumpFrame, the newest last: a frame only when it is LIGHT_JUMP_STEP of the light
  //off the one before. See updateLightJump
  private lightHistory: {frame: number, light: LightState}[] = [];
  //the first frame of the light that is within LIGHT_JUMP of the light now, 0 when it never changed more. The
  //lightJumpFrame of the shaders, see isStaleBounce in updateVirtualLightmap.wgsl
  private lightJumpFrame = 0;
  //the sun directions of the last sunResetTime seconds, the newest last, see updateSunReset
  private sunHistory: {time: number, direction: Vector3}[] = [];
  private sunReset!: ParamBool;
  private sunResetTime!: ParamFloat;
  private sunResetAngle!: ParamFloat;
  private sunResetAngleSlope!: ParamFloat;
  private tileCountLog!: ParamLog;
  private tileCountReading = false;
  private stochasticLevels!: ParamBool;
  //set by the shadowDetail dropdown, see SHADOW_DETAIL_NAMES
  private refineVisibility!: ParamBool;
  private refineLevels!: ParamInt;
  private fineLaneRays!: ParamInt;
  private texelsPerPixelMax!: ParamFloat;
  //the debug panel over the screen (its graphs of the paths and the cells per frame, and its text), see drawRayGraph.
  //Made when the param is first on
  private rayGraph!: ParamBool;
  private debugPanel: LightmapDebugPanel | null = null;
  //the cells of the screen of the last update, for the top of the graph
  private screenCells = 0;
  //the frame the lightmap last updated in, for the debug panel
  private updatedFrame = -1;

  public constructor(renderer: Renderer) {
    this.renderer = renderer;

    const includes = [hash, rayTraceScene, virtualLightmap, pathTrace, r2, normalPacking, gBufferPacking, cameraRay];
    this.claimShader = new ComputeShader(this.renderer, 'claimVirtualLightmap', updateVirtualLightmap, {includes, kernel: 'claim_main'});
    this.selectShader = new ComputeShader(this.renderer, 'selectVirtualLightmap', updateVirtualLightmap, {includes, kernel: 'select_main'});
    this.updateShader = new ComputeShader(this.renderer, 'updateVirtualLightmap', updateVirtualLightmap, {includes, kernel: 'trace_main'});
    this.visibilityShader = new ComputeShader(this.renderer, 'visibilityVirtualLightmap', updateVirtualLightmap, {includes, kernel: 'visibility_main'});
    this.refreshShader = new ComputeShader(this.renderer, 'refreshVirtualLightmap', updateVirtualLightmap, {includes, kernel: 'refresh_main'});
    this.statsShader = new ComputeShader(this.renderer, 'statsVirtualLightmap', updateVirtualLightmap, {includes, kernel: 'stats_main', defines: {LIGHTMAP_STATS: true}});
    this.updateShaders = [this.claimShader, this.selectShader, this.updateShader, this.visibilityShader, this.refreshShader, this.statsShader];
    this.updateShaders.forEach(s => {
      s.setConstant('WORK_GROUP_SIZE_X', this.workGroupSizeX);
      s.setConstant('WORK_GROUP_SIZE_Y', this.workGroupSizeY);
      s.setConstant('TRACE_GROUP_SIZE', this.workGroupSizeX * this.workGroupSizeY);
    });
    //the model of a ray hit, for getCachedLighting. See rayTraceScene.wgsl
    this.updateShader.setConstant('TRACK_HIT_MODEL', true);

    this.resolveMaterial = new VertexFragmentShader(this.renderer, 'resolveVirtualLightmap', resolveVirtualLightmap, {includes: [rayTraceScene, virtualLightmap, toneMap, normalPacking, gBufferPacking, cameraRay]});
    this.resolveMaterial.cullMode = 'none';
    this.halfResMaterial = new VertexFragmentShader(this.renderer, 'resolveVirtualLightmapHalfRes', resolveVirtualLightmap, {includes: [rayTraceScene, virtualLightmap, toneMap, normalPacking, gBufferPacking, cameraRay], defines: {HALF_RES_LOOKUP: true}});
    this.halfResMaterial.cullMode = 'none';
    //half the size of the gBuffer, rounded up so the samples cover every pixel
    this.halfResTarget = new RenderTexture(this.renderer, 1, 1, {formats: ['rgba32uint'], sizeMultiplier: .5});

    [...this.updateShaders, ...this.resolveMaterials].forEach(s => {
      s.setConstant('TILE_SIZE', this.tileSize);
      s.setConstant('DIRECTIONAL_LIGHTMAP', this.directional);
    });
    this.createLightmapBuffers();

    this.traceArgsBuffer = this.renderer.createBuffer(64, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC);
    this.traceIndirectBuffer = this.renderer.createBuffer(32, GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST);
    this.updateShaders.forEach(s => s.setBuffer('traceArgs', this.traceArgsBuffer));
  }

  //the buffers of the texels and the tiles, for the current size, and the uniforms that follow it. Replaces the ones
  //of a previous size, so the lightmap starts over
  private createLightmapBuffers() {
    this.tileBuffer?.destroy();
    this.tileTimeBuffer?.destroy();
    this.lightingBuffer?.destroy();
    this.texelExtraBuffer?.destroy();
    this.claimBuffer?.destroy();

    this.tileCount = Math.pow(this.size / this.tileSize, 2);
    this.tileBuffer = this.renderer.createBuffer(this.tileCount * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
    this.tileTimeBuffer = this.renderer.createBuffer(this.tileCount * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
    //rgb lighting + sample count as 4 x f16 per texel
    this.lightingBuffer = this.renderer.createBuffer(this.size * this.size * 8, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
    //a word per texel for the visibility, a second one with directional for the gradient: 128 MB at 4096 then, the
    //default limit of a storage binding, like lightingBuffer. See getTexelExtraIndex in virtualLightmap.wgsl
    this.texelExtraBuffer = this.renderer.createBuffer(this.size * this.size * (this.directional ? 8 : 4), GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
    //2 words per texel: 128 MB at 4096, the default limit of a storage binding
    this.claimBuffer = this.renderer.createBuffer(this.size * this.size * 8, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);

    [...this.updateShaders, ...this.resolveMaterials].forEach(s => {
      s.setFloat('lightmapSize', this.size);
      s.setFloat('tileCount', this.tileCount);
      s.setBuffer('tileBuffer', this.tileBuffer);
      s.setBuffer('lightingBuffer', this.lightingBuffer);
      s.setBuffer('texelExtraBuffer', this.texelExtraBuffer);
    });
    this.updateShaders.forEach(s => {
      s.setBuffer('tileTimeBuffer', this.tileTimeBuffer);
      s.setBuffer('claimBuffer', this.claimBuffer);
    });
    this.reset = true;
  }

  //the materials that read the texels: the resolve and its half resolution pass, which get the same uniforms
  private get resolveMaterials() {
    return [this.resolveMaterial, this.halfResMaterial];
  }

  public get exposureMaterial() {
    return this.resolveMaterial;
  }

  //starts the lightmap over in the next update, for a change of the scene that the texels don't notice: they would keep
  //the old lighting, and the resolved ones take no more samples
  public resetLighting() {
    this.reset = true;
  }

  public init(paramGroup:ParamGroup, scene:Scene) {
    this.resolveMaterials.forEach(m => scene.bindSkyColor(m));

    //the texels, the same in the update and the resolve
    const pg = paramGroup.addGroup('virtualLightmap');
    pg.addButton('reset', { callback: () => {
      this.reset = true;
    } });
    //sets the params of a QualitySetting
    pg.addParamSelect('quality', QUALITY_DEFAULT, QUALITY_NAMES, { callback: (index) => this.applyQuality(QUALITY_SETTINGS[index]) });
    //the resolution of the edges of the shadows of the sun, along a side, as a multiple of that of the indirect light:
    //sets refineVisibility, refineLevels and fineLaneRays (see SHADOW_DETAIL_LANE_RAYS). At high quality 2x is texels of
    //4 pixels, 4x of 2 and 8x of about 1, which the lane samples of the cells make converge (see fineLaneRays). The
    //texels of a change are in other tiles, they fill in over the frames. See getFineTexels in updateVirtualLightmap.wgsl
    pg.addParamSelect('shadowDetail', SHADOW_DETAIL_DEFAULT, SHADOW_DETAIL_NAMES, { callback: (index) => {
      this.refineVisibility.setValue(index > 0);
      if(index > 0) this.refineLevels.setValue(index);
      this.fineLaneRays.setValue(SHADOW_DETAIL_LANE_RAYS[index]);
    } });
    //the texels along a side of the lightmap. A change recreates its buffers and starts it over, see update
    //does not influence the performance a lot

    const pgSharedParams = { materials: [...this.updateShaders, ...this.resolveMaterials] };
    const pgShared = pg.addGroup('virtualLightmapShared');
    this.sizeParam = pgShared.addParamSelect('lightmapSize', SIZE_OPTIONS.indexOf(QUALITY_SETTINGS[QUALITY_DEFAULT].lightmapSize), SIZE_OPTIONS.map(String));
    //lightmap texels per screen pixel along a side, at a screen height of referenceHeight whatever the resolution. Lower takes less of the lightmap, so more of what was seen before stays in it
    //lower this when lowering lightmapSize, otherwise the lightmap will be continuously full
    this.texelsPerPixel = pgShared.addParamFloat('texelsPerPixel', QUALITY_SETTINGS[QUALITY_DEFAULT].texelsPerPixel, .05, 1, pgSharedParams);
    //the size of the smallest texels in m, so 1 / the most texels per m: a surface the camera is close to takes no more than this
    pgShared.addParamFloat('texelSizeMin', .002, .001, .1, pgSharedParams);
    //how much the texels grow where the surface is seen at a grazing angle, see getLevel in virtualLightmap.wgsl. 0: their
    //size follows the distance only. .5: the same number of texels per pixel at every angle. 1: as long as the pixel is on the surface
    pgShared.addParamFloat('levelAngle', .5, 0, 1, pgSharedParams);
    //slots probed before a tile gives up
    pgShared.addParamInt('searchCount', 16, 1, 32, pgSharedParams);
    //the texels also hold how their light changes with the normal, and the resolve lights every pixel with its shading
    //normal (the normal maps) from that: the bumps show per pixel at any texel size. Else the paths of the texels start around the
    //shading normal, so the bumps only show where the texels are smaller than them. Takes a word more per texel. A
    //change compiles the shaders again and starts the lightmap over. See getRelighting in resolveVirtualLightmap.wgsl
    this.directionalParam = pgShared.addParamBool('directional', this.directional);
    //the levels the texels of the cells are coarser than texelsPerPixel: at 1 they are twice the size, so a quarter of
    //them, which take a quarter of the paths. They hold the indirect light, which changes slower over a surface than
    //the shadows, and the visibility of the sun where it doesn't vary. 0: the texels of texelsPerPixel. See
    //getCellTexels in updateVirtualLightmap.wgsl
    pgShared.addParamInt('indirectLevelOffset', 1, 0, 2, pgSharedParams);
    //accumulationMax of the visibility of the sun, in samples (of traceLanes sun rays): a texel that holds them takes no
    //more while the light doesn't change. At most 127, the count has 7 bits. The resolve too, for its gather
    this.directAccumulationMax = pgShared.addParamInt('directAccumulationMax', 64, 4, 127, pgSharedParams);
    //the visibility has finer texels where its samples vary, at the edges of the shadows: the tiles of the levels
    //below the texels of the cells, which only get a place there. The resolve reads the visibility there, which is
    //that of the texels of the pixel where those have nothing. See getFineTexels in updateVirtualLightmap.wgsl. Set by
    //shadowDetail
    this.refineVisibility = pgShared.addParamBool('refineVisibility', SHADOW_DETAIL_DEFAULT > 0, pgSharedParams);
    //the levels below the texels of the cells the finest visibility texels are, at refineVisibility: 2 is 4 times the
    //resolution of the indirect light along a side, 3 is 8 times. Those are 1 pixel at texelsPerPixel .25, they get
    //their samples from the lanes of the cells (see fineLaneRays). Set by shadowDetail
    this.refineLevels = pgShared.addParamInt('refineLevels', Math.max(SHADOW_DETAIL_DEFAULT, 1), 1, 3, pgSharedParams);
    //the fine visibility texels per screen pixel at most, along a side: the levels of refineLevels that would be finer are
    //left out, as texelsPerPixelMax of the sun detail of MapWorld. Finer than the pixels the resolve can't show them,
    //they only take tiles and spread the samples thinner. At the quality max (texelsPerPixel .35) and 1080p, 8x is
    //then 4x to 8x by the distance (2.5 levels), at 4K it is 8x. Of the real screen, not of referenceHeight. See
    //getRefineShift in updateVirtualLightmap.wgsl
    this.texelsPerPixelMax = pgShared.addParamFloat('texelsPerPixelMax', 1, .25, 4);
    this.tileCountLog = pgShared.addLog('tiles: 0');
    pgShared.collapsed = true;

    const pgUpdate = pg.addGroup('virtualLightmapUpdate');
    //lighting samples per screen cell per frame
    const params2 = { materials: this.updateShaders };
    this.sampleCount = pgUpdate.addParamInt('sampleCount', QUALITY_SETTINGS[QUALITY_DEFAULT].sampleCount, 8, 64, { ...params2, step:8 });
    //screen pixels along a side of a cell, at a screen height of referenceHeight: see getCellSize. Lower is more cells,
    //so more texels get their sampleCount paths per frame: half the size is up to 4 times the paths
    this.referenceCellSize = pgUpdate.addParamFloat('referenceCellSize', QUALITY_SETTINGS[QUALITY_DEFAULT].referenceCellSize, 1, 16);
    //the most paths traced per frame, times 1000: the cells that trace times sampleCount. The cells over it wait for a
    //next frame, so a view of new texels (the camera turns fast) takes more frames to fill in instead of a long frame.
    //Also slows down the start and how fast the lighting follows the sun. A 16:9 screen has about 130000 cells at any
    //resolution (see getCellSize), so from 2074 at a sampleCount of 16 nothing is limited. See select_main in
    //updateVirtualLightmap.wgsl
    this.traceSamplesMax = pgUpdate.addParamInt('traceSamplesMax', QUALITY_SETTINGS[QUALITY_DEFAULT].traceSamplesMax, 64, 8192, { step:64 });
    //the debug panel in the bottom left: the paths (asked for, traced, and traceSamplesMax) and what the cells of the
    //screen did per frame as graphs, and the means of those as text. Every frame, on the GPU without a readback, see
    //drawRayGraph. Turning it on or off doesn't restart the lightmap
    this.rayGraph = pgUpdate.addParamBool('rayGraph', false);
    //paths the running average of a texel holds, so a higher sampleCount gets there in fewer frames. Lower reacts faster to
    //changes, higher is less noisy. A texel that holds them gets no more paths while the light doesn't change, it is resolved.
    //In Sponza at 1080p (high) the dark walls under the arcade had blotches of the size of the texels at 2048 (the max
    //before), the noise of their paths: they see a little of the sunlit floor, most paths bring little light and a few
    //far more. 8192 halves that noise, for 4 times the paths: the texels are as before until the frame they were resolved
    //at, they go on getting better after it (about 550 frames instead of 140). Measured at a traceSamplesMax of 2048 (before
    //it was lowered to 1024): the cells that wanted to trace stayed under 62% of it, also from a reset.
    //At most 16384: the count is an f16, which has steps of 8 up to there, and sampleCount is a multiple of 8.
    //The resolve too, for VirtualLightmapView.CONVERGING and the weights of the texels
    const setResolveAccumulationMax = (value: number) => this.resolveMaterials.forEach(m => m.setFloat('accumulationMax', value));
    this.accumulationMax = pgUpdate.addParamInt('accumulationMax', QUALITY_SETTINGS[QUALITY_DEFAULT].accumulationMax, 8, 16384, { ...params2, step:8, callback: setResolveAccumulationMax });
    setResolveAccumulationMax(this.accumulationMax.value);
    this.scene = scene;
    //the paths end at their first hit, in the lighting the lightmap has there, instead of tracing bounceCount bounces
    pgUpdate.addParamBool('cacheBounces', true, params2);
    //the feed: tiles the rays fill themselves, for the hit points the tiles of the cells have no lighting for (what is
    //out of view). A path then ends at its first hit in the feed texel there, or feeds it with 1 more ray: at most 2
    //rays and a sun ray, and bounceCount is not used. See getIndirectPathSum in updateVirtualLightmap.wgsl.
    //The paths a feed texel holds: a path ends in a texel with the chance of the part of them it has. Higher is less
    //noise in the bounce light of what is out of view, but takes longer to fill and follows changes slower. 0: no feed,
    //a path goes on for up to bounceCount bounces where the cells have no lighting. The resolve too, for VirtualLightmapView.FEED_TILES
    pgUpdate.addParamInt('rayFeedPaths', 128, 0, 1024, { ...pgSharedParams, step:8 });
    //the size of the feed texels in m, rounded to a level (texelSizeMin times a power of 2). The same everywhere and
    //wherever the camera is, so the feed of a surface stays as the camera moves. Larger fills faster and takes less of
    //the lightmap, but the bounce light of what is out of view is blurrier and leaks through thin walls
    pgUpdate.addParamFloat('feedTexelSize', .25, .02, 2, pgSharedParams);
    //the part of the workgroups of the trace pass whose paths feed a feed texel that is full too, instead of ending in
    //it. Not for what moves: a feed texel gets its first rayFeedPaths paths while the feed around it is still empty,
    //so with less bounce light than there is, and without this it stays that dark. 0: a full texel is final until the
    //sun or a model moves, and no path is longer than it has to be. See feedRefreshing in updateVirtualLightmap.wgsl
    pgUpdate.addParamFloat('feedRefresh', 1 / 16, 0, 1, params2);
    //coarser levels that accumulate the samples too. The resolve needs 2 to blend between levels
    pgUpdate.addParamInt('ancestorLevels', 2, 0, 4, params2);
    //the paths of a cell go to the coarsest of its ancestorLevels first, and to a finer level only where that adds
    //something: where the indirect light of the coarser texels is not a steady gradient (adaptiveThreshold), or where
    //something is near (adaptiveNear). Elsewhere the finer texels are filled from the coarser level, so the resolve is
    //as before. The tiles are the same. Fewer paths where the light is smooth: while the light changes the coarser
    //level takes the paths of 1 cell per frame instead of the texels below it. Not for the visibility of the sun.
    //A constant of the shaders, not a uniform: off they compile without its code, and traceCells has no room for it,
    //so it costs nothing then. A change compiles the shaders again and starts the lightmap over, see update. See
    //getAdaptiveLevel in updateVirtualLightmap.wgsl.
    //Off: in Sponza (1080p, high) it is no better than fewer paths. With the day cycle the lightmap took 6.5% less GPU
    //time (10.6 instead of 11.3 ms), but traceSamplesMax 900 instead of 2048 traces as few paths with less flicker; to
    //converge it took 17% fewer paths at the start view for a third more error, accumulationMax 1536 takes as few for
    //as much error. Most surfaces of Sponza have something within 2 texels (adaptiveNear), and the noise of the paths
    //is most of what fitTexels sees in the dark. The sky visibility of MapWorld, where it came from, has neither
    const resetParams = { ...params2, callback: () => { this.reset = true; } };
    this.adaptiveParam = pgUpdate.addParamBool('adaptive', this.adaptive);
    //the rms the indirect light of the coarser texels may be off a plane through them, as a part of its luminance (their
    //noise in it), before the finer level is traced. See fitTexels in updateVirtualLightmap.wgsl
    pgUpdate.addParamFloat('adaptiveThreshold', .05, .005, .5, resetParams);
    //and the finer level is traced where adaptiveNearRays of the sampleCount paths of a cell hit something within
    //adaptiveNear texels of the level: the light changes within a texel there, in a corner or under a ledge
    pgUpdate.addParamFloat('adaptiveNear', 2, 0, 8, resetParams);
    pgUpdate.addParamInt('adaptiveNearRays', 2, 1, 64, resetParams);
    //the paths of the coarser lighting a new texel starts with, instead of starting from its first noisy sample
    pgUpdate.addParamFloat('seedCount', 32, 0, 512, params2);
    //the frames a tile has to be unused before another tile can take its place: when the lightmap has no room left, or
    //none near the first slot of the new tile (see EVICT_NEAR in updateVirtualLightmap.wgsl)
    //While the camera stays where it is, so also when it only rotates: see evictDistance. The uniform is set in update
    this.evictFrames = pgUpdate.addParamFloat('evictFrames', 30, 1, 1000);
    //the distance in m the camera has to go before the tiles it saw from where it was can make place sooner than after
    //evictFrames frames, down to evictFramesMin: what was seen from somewhere else is at another level now, or behind
    //the camera. Without it a camera that moves fast fills the lightmap within evictFrames frames, the new tiles then
    //find no tile to replace near their first slot and the claim pass stays up to 2.5 times slower. See getEvictFrames
    this.evictDistance = pgUpdate.addParamFloat('evictDistance', 2, .1, 50);
    //a new tile takes the place of the first unused tile of its probe sequence, instead of the one that was unused the
    //longest. The claim pass of a full lightmap is then as fast as that of an empty one (about 1.2 times faster than
    //without this), but which of the tiles that are out of view goes no longer follows how long they are. A change
    //compiles the update shaders again, as it is a constant there. See findOrInsert in updateVirtualLightmap.wgsl
    this.evictFirstParam = pgUpdate.addParamBool('evictFirst', false);
    //the frames of light a texel holds while the light changes (the day cycle), instead of accumulationMax paths: lower
    //follows the light closer, higher is less noisy. Also the frames a tile can be out of view before its lighting
    //counts for less when it comes back. See getChangingSamples and markUsed in updateVirtualLightmap.wgsl
    this.changeFrames = pgUpdate.addParamFloat('changeFrames', 30, 4, 120, params2);
    //changeFrames for the sun visibility of the texels, at most changeFrames: their indirect light and their sun have
    //their own history. Lower follows a moving shadow closer, higher is less noise in its penumbra. 4: the fine texels
    //held about 2 frames before (their history was cut by a quarter per level, see getDirectSamples), now they get the
    //frames of this, and the lane samples (fineLaneRays) keep the noise of 4 below that of those 2. See getCountMax in
    //updateVirtualLightmap.wgsl
    pgUpdate.addParamFloat('directChangeFrames', 4, 1, 120, params2);
    //the sun rays every lane of a refined cell traces at a pixel of the cell of its own, for the fine visibility texels
    //there. The finest of shadowDetail 8x are about a pixel, they got a sample of traceLanes rays only in the frames a
    //cell picked their pixel: with these about fineLaneRays + 1 times the rays per frame, so they converge that much faster
    //and follow a moving sun. Costs the rays, in the cells at the edges of the shadows only. 0: only the pixel of the
    //cell, as the paths. See getLaneTexels in updateVirtualLightmap.wgsl
    this.fineLaneRays = pgUpdate.addParamInt('fineLaneRays', SHADOW_DETAIL_LANE_RAYS[SHADOW_DETAIL_DEFAULT], 0, 8, params2);
    //how far a model that is dragged changes the lighting: times the part of the hemisphere of a texel it covers. The
    //texels there get the short history of changeFrames, the rest of the scene stays as it is. Higher reaches further
    //but is more noise around the model, 0 is only the model itself and its sun shadow. See getDragInfluence
    pgUpdate.addParamFloat('dragInfluence', 2, 0, 16, params2);
    //true: a model that is dragged only changes the lighting where it has influence, see dragInfluence. False: everywhere,
    //so every texel in view follows the drag and every texel starts over after it. Slower and more noise, but it misses
    //nothing: the influence is an estimate, light that bounces more than once from what the model changed is not in it
    pgUpdate.addParamBool('dragLocal', true, params2);
    //the whole lightmap starts over when the sun turned more than sunResetAngle degrees within sunResetTime seconds: the
    //texels would keep too much of the old light, mostly the ones out of view. The angle is sunResetAngle with the sun on
    //the horizon plus sunResetAngleSlope per degree it is higher, as a low sun changes the light much more per degree:
    //0 to 5 degrees resets, 50 to 60 doesn't. The day cycle resets around sunset and sunrise only, where its night turns
    //the sun fast. See updateSunReset
    this.sunReset = pgUpdate.addParamBool('sunReset', true);
    this.sunResetTime = pgUpdate.addParamFloat('sunResetTime', 1, .1, 5);
    this.sunResetAngle = pgUpdate.addParamFloat('sunResetAngle', 2, .5, 20);
    this.sunResetAngleSlope = pgUpdate.addParamFloat('sunResetAngleSlope', .25, 0, 1);
    pgUpdate.collapsed = true;

    const pgResolveParams = { materials: this.resolveMaterials };
    const pgResolve = pg.addGroup('virtualLightmapResolve');
    //the paths the coarser level counts as in the lighting shown, so texels with few paths show the smoother coarser lighting.
    //Less as the texels get more paths, none from 8 times this or from 3/4 of accumulationMax: see combine and
    //getPriorEnd in resolveVirtualLightmap.wgsl
    pgResolve.addParamFloat('ancestorWeight', 64, 0, 512, pgResolveParams);
    //a pixel reads 1 of the 2 levels around its level, picked by noise, instead of blending both: the TAA pass averages
    //it to the same blend, so only when that pass runs (see draw). About 1.5 times faster, see getChannelsStochastic in
    //resolveVirtualLightmap.wgsl
    this.stochasticLevels = pgResolve.addParamBool('stochasticLevels', true);
    //the lookups of the texels at a quarter of the pixels, the top left one of each 2 x 2 block, which the pixels around
    //blend where they are on the same surface: the light of the texels at half the resolution, the normal maps still per
    //pixel. The edges of the shadows are softer where the fine visibility texels are smaller than 2 pixels. Set by the
    //quality, on at medium and low. See HALF_RES in resolveVirtualLightmap.wgsl
    this.halfRes = pgResolve.addParamBool('halfRes', QUALITY_SETTINGS[QUALITY_DEFAULT].halfRes);
    //ancestorWeight for the visibility of the sun, in samples (of traceLanes sun rays)
    pgResolve.addParamFloat('visibilityAncestorWeight', 4, 0, 64, pgResolveParams);
    //the pixels whose texels have an edge of a shadow (their visibility varied) trace their own shadow rays every frame,
    //instead of reading the visibility of the texels: sharp per pixel, and it follows a moving sun at once. The TAA pass
    //averages the noise of the penumbra. Costs a ray per pixel there, see getPixelShadow in resolveVirtualLightmap.wgsl
    //the PIXEL_SHADOW_RAYS constant too, so the shadow rays are only in the resolve while they are on
    this.pixelShadowRays = pgResolve.addParamBool('pixelShadowRays', false, { ...pgResolveParams, callback: (value) => this.resolveMaterial.setConstant('PIXEL_SHADOW_RAYS', value) });
    //the shadow rays per frame of such a pixel: less noise in the penumbra. At 1 the TAA pass leaves the penumbras
    //speckled; 4 is smooth, about 1.5 ms more for the resolve in Sponza at 1080p (1: .4 ms)
    pgResolve.addParamInt('pixelShadowSamples', 4, 1, 8, pgResolveParams);
    pgResolve.collapsed = true;

    //the layout of a shader has every binding of the source, so the passes that don't trace need them too
    this.updateShaders.forEach(s => scene.bindPathTrace(s));
    this.resolveMaterials.forEach(m => scene.bind(m));
  }

  //through the params, so the ui follows and their callbacks run. The lightmapSize takes effect in update
  private applyQuality(setting:QualitySetting) {
    this.sizeParam.setValue(SIZE_OPTIONS.indexOf(setting.lightmapSize));
    this.texelsPerPixel.setValue(setting.texelsPerPixel);
    this.sampleCount.setValue(setting.sampleCount);
    this.referenceCellSize.setValue(setting.referenceCellSize);
    this.traceSamplesMax.setValue(setting.traceSamplesMax);
    this.accumulationMax.setValue(setting.accumulationMax);
    this.halfRes.setValue(setting.halfRes);
  }

  public update(gBuffer:RenderTexture, camera:Camera) {
    //here and not in the callback of sizeParam, so the update and the draw of a frame use the same buffers
    const size = SIZE_OPTIONS[this.sizeParam.value];
    if(size != this.size){
      this.size = size;
      this.createLightmapBuffers();
    }
    if(this.adaptiveParam.value != this.adaptive){
      this.adaptive = this.adaptiveParam.value;
      [...this.updateShaders, ...this.resolveMaterials].forEach(s => s.setConstant('ADAPTIVE_LIGHTMAP', this.adaptive));
      this.updateShaders.forEach(s => s.setConstant('NEAR_SUM_COUNT', this.adaptive ? this.workGroupSizeX * this.workGroupSizeY : 1));
      this.reset = true;
    }
    if(this.directionalParam.value != this.directional){
      this.directional = this.directionalParam.value;
      [...this.updateShaders, ...this.resolveMaterials].forEach(s => s.setConstant('DIRECTIONAL_LIGHTMAP', this.directional));
      this.createLightmapBuffers();
    }
    this.updateSunReset();
    if(this.reset){
      this.renderer.clearBuffer(this.tileBuffer);
      this.renderer.clearBuffer(this.tileTimeBuffer);
      this.renderer.clearBuffer(this.lightingBuffer);
      this.renderer.clearBuffer(this.texelExtraBuffer);
      this.renderer.clearBuffer(this.claimBuffer);
      this.renderer.clearBuffer(this.traceArgsBuffer);
      this.refreshFrames = 0;
      this.lightChangeStart = 0;
      this.lightChangeEnd = 0;
      this.lightHistory.length = 0;
      this.lightJumpFrame = 0;
      this.sunChanging = false;
      this.dragStrokes.length = 0;
      this.dragStrokeActive = false;
      this.cameraHistory.length = 0;
      this.sunHistory.length = 0;
      this.reset = false;
    }

    if(this.evictFirstParam.value != this.evictFirst){
      this.evictFirst = this.evictFirstParam.value;
      this.updateShaders.forEach(s => s.setConstant('EVICT_FIRST', this.evictFirst));
    }
    this.cellSize = this.getCellSize(gBuffer);
    const countX = Math.ceil(gBuffer.width / (this.workGroupSizeX * this.cellSize));
    const countY = Math.ceil(gBuffer.height / (this.workGroupSizeY * this.cellSize));
    const cellCount = countX * this.workGroupSizeX * countY * this.workGroupSizeY;
    //4 words per cell, 5 with adaptive, see traceCells in updateVirtualLightmap.wgsl. Made again when adaptive changes,
    //so it is smaller again when it goes off
    const traceCellsWords = this.adaptive ? 5 : 4;
    if(!this.traceCellsBuffer || this.traceCellsBuffer.size < cellCount * traceCellsWords * 4 || traceCellsWords != this.traceCellsWords){
      this.traceCellsWords = traceCellsWords;
      this.traceCellsBuffer?.destroy();
      this.traceCellsBuffer = this.renderer.createBuffer(cellCount * traceCellsWords * 4, GPUBufferUsage.STORAGE);
      this.updateShaders.forEach(s => s.setBuffer('traceCells', this.traceCellsBuffer!));
    }

    //the sun only: a dragged model is local, see updateDrag
    const sunChanging = this.scene.sunChanging;
    const frame = this.renderer.time.frameNumber;
    if(sunChanging){
      if(!this.sunChanging) this.lightChangeStart = frame;
      this.lightChangeEnd = frame;
    }
    this.updateLightJump(frame);
    this.updateDrag(frame);
    const evictFrames = this.getEvictFrames(camera, frame);
    const traceLanes = this.getTraceLanes(this.sampleCount.value);
    const traceCellsMax = Math.max(1, Math.floor(this.traceSamplesMax.value * 1000 / this.sampleCount.value));
    this.updateShaders.forEach(s => {
      s.setFloat('traceCellsMax', traceCellsMax);
      s.setFloat('cellSize', this.cellSize);
      s.setFloat('evictFrames', evictFrames);
      s.setFloat('lightChangeStart', this.lightChangeStart);
      s.setFloat('lightChangeEnd', this.lightChangeEnd);
      s.setFloat('lightJumpFrame', this.lightJumpFrame);
      s.setFloat('pixelScale', gBuffer.height / this.referenceHeight);
      s.setFloat('texelsPerPixelMax', this.getTexelsPerPixelMax(gBuffer));
      s.setVector3('cameraPosition', camera.worldPosition);
      s.setMatrix('inverseView', camera.viewMatrix.inverse);
      s.setMatrix('inverseProjection', camera.projectionMatrix.inverse);
      s.setFloat('frame', this.renderer.time.frameNumber);
      s.setFloat('lightChanging', sunChanging ? 1 : 0);
      s.setFloat('traceLanes', traceLanes);
      s.setFloat('pixelSize', this.getPixelSize(camera, gBuffer));
      s.setVector2('resolution', gBuffer.size);
      s.setTexture('normalDepthTexture', gBuffer.views[1]);
      s.setTexture('modelTexture', gBuffer.views[2]);
      s.setTexture('shadingNormalTexture', gBuffer.views[3]);
    });

    if(sunChanging){
      this.refreshFrames = 0;
    }else if(this.sunChanging){
      //the light stopped: the resolved texels take samples again, of the light as it is now. Of nearly nothing of before
      //when the light jumped within the changeFrames frames they hold, see refresh
      this.refresh(false, this.lightJumpFrame > this.lightChangeEnd - this.changeFrames.value);
      //and once more when the texels in view are resolved again. Twice the frames that takes at a sample per frame: the
      //random pixel of a cell is not in the same texel every frame
      this.refreshFrames = Math.ceil(this.accumulationMax.value * (1 - this.refreshFraction) / this.sampleCount.value) * 2;
    }else if(this.refreshFrames > 0 && --this.refreshFrames == 0){
      this.refresh(true);
    }
    this.sunChanging = sunChanging;

    //the args of the trace pass, the wanted count of this frame, and the count and the args of the visibility pass. The
    //wanted count of the previous frame stays, for select_main
    const wantedIndex = 4 + (frame & 1);
    this.renderer.clearBuffer(this.traceArgsBuffer, 0, 16);
    this.renderer.clearBuffer(this.traceArgsBuffer, wantedIndex * 4, 4);
    this.renderer.clearBuffer(this.traceArgsBuffer, 7 * 4, 4 + 16);
    this.renderer.dispatchCompute(this.claimShader, countX, countY, 1);
    this.renderer.dispatchCompute(this.selectShader, countX, countY, 1);
    this.renderer.copyBufferToBuffer(this.traceArgsBuffer, this.traceIndirectBuffer, 0, 0, 16);
    this.renderer.copyBufferToBuffer(this.traceArgsBuffer, this.traceIndirectBuffer, this.visibilityArgsOffset, this.visibilityIndirectOffset, 16);
    this.renderer.dispatchComputeIndirect(this.updateShader, this.traceIndirectBuffer);
    this.renderer.dispatchComputeIndirect(this.visibilityShader, this.traceIndirectBuffer, this.visibilityIndirectOffset);
    this.screenCells = Math.ceil(gBuffer.width / this.cellSize) * Math.ceil(gBuffer.height / this.cellSize);
    this.updatedFrame = frame;
    if(this.rayGraph.value) this.recordDebugPanel(countX, countY, wantedIndex, traceCellsMax);

    //the used slots of the lightmap
    if(this.renderer.time.frameNumber % 30 == 0 && !this.tileCountReading){
      this.tileCountReading = true;
      const cellCount = countX * this.workGroupSizeX * countY * this.workGroupSizeY;
      this.renderer.readBuffer(this.traceArgsBuffer, Uint32Array).then(traceArgs => {
        const count = traceArgs[6];
        //the cells that traced, and the ones that wanted to: 1 per texel that is still converging. Less traced when
        //that is over traceSamplesMax
        //and the wanted ones as a part of traceCellsMax: over 1 is limited by traceSamplesMax
        const wanted = traceArgs[wantedIndex];
        this.tileCountLog.setValue(`tiles: ${count} / ${this.tileCount} (${(count / this.tileCount * 100).toFixed(1)}%), tracing: ${Math.min(traceArgs[3], traceCellsMax)} of ${wanted} / ${cellCount} cells, visibility only: ${traceArgs[7]}, traceSamplesMax: ${(wanted / traceCellsMax).toFixed(2)}`);
        this.tileCountReading = false;
      });
    }
  }

  /*
  the debug panel (rayGraph) after the trace passes: the stats pass counts what the cells of the screen did into
  traceArgs[12..15] (stats_main of updateVirtualLightmap.wgsl), and the panel records that and the rest of traceArgs.
  All of it on the GPU, see LightmapDebugPanel
   */
  private recordDebugPanel(countX:number, countY:number, wantedIndex:number, traceCellsMax:number) {
    this.renderer.clearBuffer(this.traceArgsBuffer, 48, 16);
    this.renderer.dispatchCompute(this.statsShader, countX, countY, 1);
    this.getDebugPanel().record(wantedIndex, this.sampleCount.value, traceCellsMax, this.tileCount);
  }

  private getDebugPanel() {
    this.debugPanel ??= new LightmapDebugPanel(this.renderer, this.traceArgsBuffer);
    return this.debugPanel;
  }

  /**
   * The debug panel (the rayGraph param) over destination, after everything else of the frame, see LightmapDebugPanel:
   * graphs of the last 512 frames, the paths (from 0 to all the cells of the screen times sampleCount, and a red line at
   * traceSamplesMax when it is lower) and what the cells of the screen did, and text. Only in the draw modes of the
   * lightmap: a frame without it starts the graphs over.
   */
  public drawRayGraph(destination:RenderTexture | null = null) {
    if(!this.rayGraph.value || this.screenCells == 0) return;
    this.getDebugPanel().draw({
      size: this.size,
      tileSlots: this.tileCount,
      updating: this.updatedFrame == this.renderer.time.frameNumber,
      lightChanging: this.scene.lightChanging,
      sampleCount: this.sampleCount.value,
      traceSamplesMaxK: this.traceSamplesMax.value,
      accumulationMax: this.accumulationMax.value,
      cellSize: this.cellSize,
    }, this.screenCells * this.sampleCount.value, this.traceSamplesMax.value * 1000, destination);
  }

  //temporal: a TAA pass follows, which averages the noise of stochasticLevels. view: what is drawn, see VirtualLightmapView
  public draw(camera:Camera, gBuffer:RenderTexture, destination:RenderTexture | null = null, temporal = false, view = VirtualLightmapView.FULL) {
    this.resolveMaterial.setFloat('view', view);
    //the code of the debug views only in the pipeline of those, see DEBUG_VIEWS in resolveVirtualLightmap.wgsl
    this.resolveMaterial.setConstant('DEBUG_VIEWS', view != VirtualLightmapView.FULL);
    //the views that only need the lighting of the texels at the pixel, not its surface, level or shadow rays
    const halfRes = this.halfRes.value && !this.pixelShadowRays.value && HALF_RES_VIEWS.includes(view);
    this.resolveMaterial.setConstant('HALF_RES', halfRes);
    for(const m of this.resolveMaterials){
      m.setFloat('stochasticLevel', temporal && this.stochasticLevels.value ? 1 : 0);
      m.setFloat('frame', this.renderer.time.frameNumber);
      m.setVector3('cameraPosition', camera.worldPosition);
      m.setMatrix('inverseView', camera.viewMatrix.inverse);
      m.setMatrix('inverseProjection', camera.projectionMatrix.inverse);
      m.setVector2('resolution', gBuffer.size);
      m.setFloat('pixelSize', this.getPixelSize(camera, gBuffer));
      m.setFloat('texelsPerPixelMax', this.getTexelsPerPixelMax(gBuffer));
      m.setTexture('normalDepthTexture', gBuffer.views[1]);
      m.setTexture('albedoTexture', gBuffer.views[0]);
      m.setTexture('modelTexture', gBuffer.views[2]);
      m.setTexture('shadingNormalTexture', gBuffer.views[3]);
    }
    if(halfRes){
      this.halfResTarget.setSize(gBuffer.width, gBuffer.height);
      this.renderer.blit(null, this.halfResTarget, this.halfResMaterial);
    }
    //also without halfRes: the layout has every binding of the source. Its view is new after a resize
    this.resolveMaterial.setTexture('halfResTexture', this.halfResTarget.views[0]);
    this.renderer.blit(null, destination, this.resolveMaterial);
  }

  /*
  a model that is dragged (Scene.movingModel) changes the lighting around it and in its sun shadow, not everywhere like
  the sun. Every drag is a stroke: a capsule around where the model went, from the start of the drag to its end.
  -during the drag the texels in view in the influence of its stroke get a short history, see getCountMax in
   updateVirtualLightmap.wgsl. The rest of the scene stays resolved
  -after the drag every texel in the influence of the stroke is reset, the first time a cell uses it again: now when
   it is in view, else when it comes back. Until then it is no cached lighting for a path. See resetStaleTexel
   */
  private updateDrag(frame:number) {
    const moving = this.scene.movingModel;
    if(moving){
      const m = moving.transform.worldMatrix.m;
      const center = new Vector3(m[12], m[13], m[14]);
      this.dragModelIndex = this.scene.models.indexOf(moving);
      this.dragModelRadius = this.scene.getBoundingRadius(moving);

      if(!this.dragStrokeActive){
        this.dragStrokes.unshift({points: [center], from: center, to: center, radius: 0, model: 0, endFrame: 0});
        if(this.dragStrokes.length > this.dragStrokeCount) this.mergeOldestStrokes();
        this.dragStrokeActive = true;
      }
      const stroke = this.dragStrokes[0];
      const points = stroke.points;
      //not every frame: only when the model is somewhere else
      if(Vector3.distance(points[points.length - 1], center) > this.dragModelRadius * .25) points.push(center);
      stroke.to = center;
      stroke.radius = this.dragModelRadius + this.getDeviation(points, stroke.from, center);
      stroke.model = this.dragModelIndex;
      stroke.endFrame = frame;
    }else{
      this.dragStrokeActive = false;
    }

    const strokes = this.dragStrokes;
    const active = this.dragStrokeActive ? strokes[0] : null;
    //the frame before which a texel has to be sampled last to be reset: any frame of a drag that is over, some frames
    //ago for the one that goes on
    const staleFrames = Math.ceil(this.changeFrames.value * this.dragStaleFactor);
    const resetFrames = strokes.map(stroke => stroke === active ? Math.max(frame - staleFrames, 0) : stroke.endFrame + 1);
    const models = new Vector4(strokes[0]?.model ?? 0, strokes[1]?.model ?? 0, strokes[2]?.model ?? 0, strokes[3]?.model ?? 0);
    this.updateShaders.forEach(s => {
      for(let i = 0; i < this.dragStrokeCount; i++){
        const stroke = strokes[i];
        //a reset frame of 0 is no stroke
        s.setVector4('dragStrokeA' + i, stroke ? new Vector4(stroke.from.x, stroke.from.y, stroke.from.z, stroke.radius) : Vector4.ZERO);
        s.setVector4('dragStrokeB' + i, stroke ? new Vector4(stroke.to.x, stroke.to.y, stroke.to.z, resetFrames[i]) : Vector4.ZERO);
      }
      s.setVector4('dragStrokeModels', models);
      s.setFloat('dragStrokeEnd', Math.max(0, ...resetFrames));
      s.setFloat('dragState', active ? 1 : 0);
      s.setFloat('dragModel', this.dragModelIndex);
      s.setFloat('dragRadius', active ? active.radius : 0);
      s.setVector3('dragFrom', active ? active.from : Vector3.ZERO);
      s.setVector3('dragTo', active ? active.to : Vector3.ZERO);
    });
  }

  /*
  the evictFrames of the shaders: the frames a tile has to be unused before another tile can take its place.
  The frames since the camera was last further than evictDistance from where it is now, between evictFramesMin and the
  evictFrames param. So a tile can go when it was last used from more than evictDistance away:
  -a camera that rotates in place keeps what it saw for evictFrames frames, it is likely to look there again
  -a camera that moves leaves the tiles of where it was behind. Those are of little use from where it is now: the level
   of a surface follows the distance to the camera, so the same surface gets other tiles
   */
  private getEvictFrames(camera:Camera, frame:number) {
    const position = camera.worldPosition.clone();
    const history = this.cameraHistory;
    const framesMax = Math.ceil(this.evictFrames.value);
    while(history.length > 0 && frame - history[0].frame > framesMax) history.shift();
    let evictFrames = framesMax;
    for(let i = history.length - 1; i >= 0; i--){
      if(Vector3.distance(history[i].position, position) > this.evictDistance.value){
        evictFrames = frame - history[i].frame;
        break;
      }
    }
    history.push({frame, position});
    return Math.min(Math.max(evictFrames, this.evictFramesMin), framesMax);
  }

  //the 2 oldest strokes become 1, a sphere around both: every grab of an axis of the pivot is a stroke, so there are soon
  //more than the shaders take. Dropping the oldest would leave the tiles that are out of view since then with their old
  //lighting. The sphere is larger than the 2 strokes, so it resets more than needed, never less
  private mergeOldestStrokes() {
    const b = this.dragStrokes.pop()!;
    const a = this.dragStrokes.pop()!;
    const ends: [Vector3, number][] = [[a.from, a.radius], [a.to, a.radius], [b.from, b.radius], [b.to, b.radius]];
    const center = new Vector3();
    for(const [p] of ends) center.add(p);
    center.multiplyScalar(1 / ends.length);
    const radius = Math.max(...ends.map(([p, r]) => Vector3.distance(p, center) + r));
    //a was the newer one: its end frame, as a tile has to be reset when it missed either
    this.dragStrokes.push({points: [center], from: center, to: center, radius, model: a.model, endFrame: a.endFrame});
  }

  //how far the points are from the line from from to to at most. The path of a model is not straight when it was dragged
  //along more than 1 axis: the capsule around it is wider by this
  private getDeviation(points:Vector3[], from:Vector3, to:Vector3) {
    if(points.length <= 2) return 0;
    const ab = to.clone().subtract(from);
    const lengthSquared = Math.max(Vector3.dot(ab, ab), 1e-8);
    let deviation = 0;
    for(const p of points){
      const ap = p.clone().subtract(from);
      const t = Math.min(Math.max(Vector3.dot(ap, ab) / lengthSquared, 0), 1);
      deviation = Math.max(deviation, ap.subtract(ab.clone().multiplyScalar(t)).length());
    }
    return deviation;
  }

  //starts the lightmap over when the sun turned too far within sunResetTime seconds, see sunReset. Against every
  //direction of that time, not only the oldest: the angle it may turn depends on how high the sun was. A sun under the
  //horizon lights nothing, so it counts as on the horizon, and a turn with the sun under it both times doesn't count:
  //the night of the day cycle turns it fast there
  private updateSunReset() {
    const history = this.sunHistory;
    if(!this.sunReset.value){
      history.length = 0;
      return;
    }
    const time = performance.now() / 1000;
    while(history.length > 0 && time - history[0].time > this.sunResetTime.value) history.shift();
    const direction = this.scene.sunDirection;
    const last = history[history.length - 1];
    if(last && Vector3.dot(last.direction, direction) > 1 - 1e-9) return;
    for(const entry of history){
      if(this.getSunTurn(entry.direction, direction) > 0){
        this.reset = true;
        return;
      }
    }
    history.push({time, direction: direction.clone()});
  }

  //how much more than the allowed angle the sun turned from a to b in degrees, see updateSunReset. -1 when it is under
  //the horizon in both
  private getSunTurn(a:Vector3, b:Vector3) {
    if(a.y <= 0 && b.y <= 0) return -1;
    const up = (d:Vector3) => {
      const horizontal = Math.hypot(d.x, d.z) || 1;
      return d.y >= 0 ? d.clone() : new Vector3(d.x / horizontal, 0, d.z / horizontal);
    };
    const upA = up(a), upB = up(b);
    const angle = Math.acos(Math.min(Math.max(Vector3.dot(upA, upB), -1), 1)) * DEG;
    const elevation = Math.asin(Math.min(upA.y, upB.y, 1)) * DEG;
    return angle - (this.sunResetAngle.value + this.sunResetAngleSlope.value * elevation);
  }

  /*
  the frame from which the light is within LIGHT_JUMP of the light now, lightJumpFrame. The texels hold the lighting of the
  frames they were sampled in, and the ones that are out of view (and the parts of a tile in view that are not, the
  underside of a sphere) are not sampled. As cached bounce light those are of another light, see isStaleBounce in
  updateVirtualLightmap.wgsl. Like getEvictFrames with the distance of the camera: from how far the light went, not
  from the frames it changed in. A drag of the sun under the horizon in 1 second is 60 frames, less than the 120 of
  STALE_BOUNCE, and it took all of the light that the texels out of view held.
  Only later: a light that comes back to how it was before doesn't make those texels fresh again, the history starts at
  lightJumpFrame
   */
  private updateLightJump(frame:number) {
    const light: LightState = {
      sun: new Vector3(...this.updateShader.getUniformValue('directionalColor')).multiplyScalar(this.updateShader.getUniformValue('directionalBrightness')[0]),
      direction: this.scene.sunDirection.clone(),
      sky: this.scene.skyColor.clone(),
    };
    const history = this.lightHistory;
    if(history.length > 0 && this.getLightDistance(history[history.length - 1].light, light) <= LIGHT_JUMP_STEP) return;
    history.push({frame, light});
    //the newest light that is too far off: the frames up to the next one are of another light
    for(let i = history.length - 2; i >= 0; i--){
      if(this.getLightDistance(history[i].light, light) > LIGHT_JUMP){
        this.lightJumpFrame = history[i + 1].frame;
        history.splice(0, i + 1);
        break;
      }
    }
  }

  //how far apart 2 lights are as a part of the brighter one: of their sun the change of its color, and of its direction
  //times the dimmer one, and of the sky the change of its color. The sky times PI, the irradiance under an open sky of its
  //radiance, as the sun is its irradiance. Luminance, so a tint counts as its brightness
  private getLightDistance(a:LightState, b:LightState) {
    const sunA = luminance(a.sun), sunB = luminance(b.sun);
    const skyA = luminance(a.sky) * Math.PI, skyB = luminance(b.sky) * Math.PI;
    const total = Math.max(sunA + skyA, sunB + skyB, 1e-6);
    const sunChange = Math.abs(luminance(a.sun.clone().subtract(b.sun)));
    const turn = Math.min(sunA, sunB) * Vector3.distance(a.direction, b.direction);
    const skyChange = Math.abs(luminance(a.sky.clone().subtract(b.sky))) * Math.PI;
    return (sunChange + turn + skyChange) / total;
  }

  //see refresh_main in updateVirtualLightmap.wgsl. second: the texels that took no samples since the first refresh go
  //back further. jumped: the light jumped (see updateLightJump) within the changeFrames frames of light the texels held
  //while it changed: they go back to 1 sample, as most of what they hold is of another light. The day light of a quick
  //drag of the sun under the horizon was 100 times that of the night, the eighth of it that refreshCount keeps (and the
  //64th after the second refresh) was still brighter than the night
  private refresh(second:boolean, jumped = false) {
    const count = jumped ? 1 : Math.max(1, Math.floor(this.accumulationMax.value * this.refreshFraction));
    this.refreshShader.setFloat('refreshCount', count);
    this.refreshShader.setFloat('refreshCountIdle', second ? Math.max(1, Math.floor(count * this.refreshFraction)) : count);
    //the visibility the first time only: it held the samples of directChangeFrames while the light changed, so its
    //lag is short. 255 leaves it as it is
    this.refreshShader.setFloat('refreshVisibilityCount', second ? 255 : Math.max(1, Math.floor(this.directAccumulationMax.value * this.refreshFraction)));
    this.renderer.dispatchCompute(this.refreshShader, this.size / this.workGroupSizeX, this.size / this.workGroupSizeY, 1);
  }

  //the threads of trace_main per cell: a power of 2, so it divides the workgroup. A lane traces every lanes-th path, so
  //with a sampleCount that is no multiple of the lanes some lanes have a path less, or none, and the threads of a wave
  //wait on the others: 12 paths on 8 lanes are 2 rounds in which 12 of the 16 threads trace, on 4 lanes 3 full rounds.
  //Fewer lanes is more paths one after the other in a thread though, which a frame with few cells to trace waits on.
  //So the most lanes that are within 1/8 of the best occupancy
  private getTraceLanes(sampleCount:number) {
    const occupancy = (lanes:number) => sampleCount / (lanes * Math.ceil(sampleCount / lanes));
    const options = [];
    for(let lanes = this.traceLanesMax; lanes >= 1; lanes /= 2) options.push(lanes);
    const best = Math.max(...options.map(occupancy));
    return options.find(lanes => occupancy(lanes) >= best - 1 / 8)!;
  }

  //referenceCellSize at the height of the screen, in whole pixels: at 4 that is 4 at 1080p, 5 at 1440p, 8 at 4K. A
  //constant of the shaders, so a resize that changes it compiles them again
  private getCellSize(gBuffer:RenderTexture) {
    return Math.max(1, Math.round(this.referenceCellSize.value * gBuffer.height / this.referenceHeight));
  }

  //texelsPerPixelMax in texels per pixel of a screen referenceHeight high, as texelsPerPixel: the pixels of a higher
  //screen are smaller, it can show finer texels
  private getTexelsPerPixelMax(gBuffer:RenderTexture) {
    return this.texelsPerPixelMax.value * gBuffer.height / this.referenceHeight;
  }

  //the world size of a pixel at distance 1, of a screen referenceHeight pixels high: not of the real screen, so the texels
  //and the tiles they take don't follow the resolution. Only the FOV and the aspect ratio change what is in view
  private getPixelSize(camera:Camera, _gBuffer:RenderTexture) {
    return Math.tan(camera.projection.FOV * .5) * 2 / this.referenceHeight;
  }
}

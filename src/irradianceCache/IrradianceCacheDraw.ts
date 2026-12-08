import Renderer from "webGPU-framework/renderer/render/Renderer";
import WebGPUPreLoader from "webGPU-framework/renderer/core/WebGPUPreLoader";
import FlyCamera from "webGPU-framework/utils/camera/FlyCamera";
import ParamGroup from "webGPU-framework/utils/params/ParamGroup";
import ParamsGui from "webGPU-framework/utils/paramsGui/ParamsGui";
import RenderTexture from "webGPU-framework/renderer/texture/RenderTexture";
import ParamSelect from "webGPU-framework/utils/params/ParamSelect";
import Scene from "./scene/Scene";
import Vector3 from "webGPU-framework/renderer/math/Vector3";
import SceneRendererForward from "./sceneRendererForward/SceneRendererForward";
import VirtualLightmap, { VirtualLightmapView } from "./virtualLightmap/VirtualLightmap";
import VertexFragmentShader from "webGPU-framework/renderer/material/VertexFragmentShader";
import showNormal from "./showNormal.wgsl?raw";
import showModel from "./showModel.wgsl?raw";
import showTriangle from "./showTriangle.wgsl?raw";
import normalPacking from 'webGPU-framework/shaders/normalPacking.wgsl?raw';
import gBufferPacking from './includes/gBuffer.wgsl?raw';
import GroundTruth from "./groundTruth/GroundTruth";
import TAA from "./taa/TAA";
import DayCycle from "./scene/DayCycle";
import SceneEditor from "./scene/SceneEditor";

//in m, the sphere around the camera that the geometry can't enter. Past the corners of the near plane (.1 at a fov of 1),
//.18 m away at an aspect of 2.5, so the near plane never cuts into a wall
const CAMERA_RADIUS = .25;

//the drawMode param: the virtual lightmap with one of its views (see VirtualLightmapView), groundTruth, or a view of
//the gBuffer. In the order of the dropdown, see DRAW_MODE_NAMES
enum DrawMode {
  VIRTUAL_LIGHTMAP,
  INDIRECT,
  //the indirect light relit for the normal maps, as in VIRTUAL_LIGHTMAP
  BENT_NORMALS,
  DIRECT,
  LIGHTING,
  SUN_VISIBILITY,
  TILES,
  LEVELS,
  CONVERGING,
  FINE_VISIBILITY,
  ADAPTIVE,
  HOLES,
  FEED_TILES,
  LIGHTMAP,
  //the path tracer, the reference for the virtual lightmap
  GROUND_TRUTH,
  ALBEDO,
  NORMAL,
  //the normal with the normal maps, see packShadingNormal in includes/gBuffer.wgsl
  SHADING_NORMAL,
  MODEL_ID,
  TRIANGLE_INDEX,
}

//the options of the drawMode param, in the order of DrawMode
const DRAW_MODE_NAMES = ['full', 'indirect', 'bentNormals', 'direct', 'lighting', 'sunVisibility', 'tiles', 'levels', 'converging',
  'fineVisibility', 'adaptive', 'holes', 'feedTiles', 'lightmap', 'groundTruth', 'albedo', 'normal', 'shadingNormal', 'modelID', 'triangleIndex'];

//the view of the virtual lightmap per draw mode, the other draw modes don't draw it
const LIGHTMAP_VIEWS: Partial<Record<DrawMode, VirtualLightmapView>> = {
  [DrawMode.VIRTUAL_LIGHTMAP]: VirtualLightmapView.FULL,
  [DrawMode.INDIRECT]: VirtualLightmapView.INDIRECT,
  [DrawMode.BENT_NORMALS]: VirtualLightmapView.BENT_NORMALS,
  [DrawMode.DIRECT]: VirtualLightmapView.DIRECT,
  [DrawMode.LIGHTING]: VirtualLightmapView.LIGHTING,
  [DrawMode.SUN_VISIBILITY]: VirtualLightmapView.SUN_VISIBILITY,
  [DrawMode.TILES]: VirtualLightmapView.TILES,
  [DrawMode.LEVELS]: VirtualLightmapView.LEVELS,
  [DrawMode.CONVERGING]: VirtualLightmapView.CONVERGING,
  [DrawMode.FINE_VISIBILITY]: VirtualLightmapView.FINE_VISIBILITY,
  [DrawMode.ADAPTIVE]: VirtualLightmapView.ADAPTIVE,
  [DrawMode.HOLES]: VirtualLightmapView.HOLES,
  [DrawMode.FEED_TILES]: VirtualLightmapView.FEED_TILES,
  [DrawMode.LIGHTMAP]: VirtualLightmapView.LIGHTMAP,
};

export default class IrradianceCacheDraw {
  private renderer: Renderer;
  private camera: FlyCamera;
  private scene:Scene;
  private sceneRendererForward:SceneRendererForward;
  private gBuffer:RenderTexture;
  private drawMode!: ParamSelect;
  private showNormalMaterial:VertexFragmentShader;
  private showShadingNormalMaterial:VertexFragmentShader;
  private showModelMaterial:VertexFragmentShader;
  private showTriangleMaterial:VertexFragmentShader;
  private virtualLightmap: VirtualLightmap;
  private groundTruth: GroundTruth;
  private taa: TAA;
  private dayCycle!: DayCycle;
  private sceneEditor: SceneEditor;
  //the draw mode the TAA history was made with
  private taaDrawMode: DrawMode | null = null;
  // private rayTraceUniformBuffer:GPUBuffer;

  constructor(renderer:Renderer, preloader: WebGPUPreLoader){
    this.renderer = renderer;

    this.scene = new Scene(this.renderer, preloader);

    //at the east end of the courtyard of Sponza, looking down its length to the west (see Scene.createSponza)
    this.camera = new FlyCamera(this.renderer, { fov: 1, nearPlane: 0.1, farPlane: 100 });
    this.camera.lookAt(new Vector3(10, 1.7, -.4), new Vector3(-8, 3.5, -.4));
    this.camera.setTranslateSpeed(0.2);
    //a full stop soon after the input, so groundTruth starts accumulating
    this.camera.stopDuration = .5;

    this.sceneRendererForward = new SceneRendererForward(this.renderer);

    //albedo, normalDepth packed into 8 bytes (see includes/gBuffer.wgsl). The depth is the analytic ray distance,
    //the depth buffer can't replace it: that is the depth of the tessellated triangles. The model index and triangle
    //packed into an r32uint (see packModelTriangle), for the virtual lightmap. And the shading normal, with the normal
    //maps (see packShadingNormal), for the rays of the virtual lightmap and groundTruth
    this.gBuffer = new RenderTexture(this.renderer, 1, 1, {scaleToCanvas: true, depth:true, formats: ['rgba8unorm', 'rg32uint', 'r32uint', 'r32uint']});

    this.virtualLightmap = new VirtualLightmap(this.renderer);

    this.groundTruth = new GroundTruth(this.renderer);

    this.taa = new TAA(this.renderer);

    this.showNormalMaterial = new VertexFragmentShader(this.renderer, 'showNormal', showNormal, {includes: [normalPacking, gBufferPacking]});
    this.showShadingNormalMaterial = new VertexFragmentShader(this.renderer, 'showShadingNormal', showNormal, {includes: [normalPacking, gBufferPacking]});
    this.showShadingNormalMaterial.setConstant('SHADING_NORMAL', true);
    this.showModelMaterial = new VertexFragmentShader(this.renderer, 'showModel', showModel, {includes: [normalPacking, gBufferPacking]});
    this.showTriangleMaterial = new VertexFragmentShader(this.renderer, 'showTriangle', showTriangle, {includes: [normalPacking, gBufferPacking]});

    this.sceneEditor = new SceneEditor(this.renderer, this.scene, this.camera);
  }

  public init(uiVisible:boolean): void {
    //the materials of the exposure param
    const paramGroupMaterials = [this.virtualLightmap.exposureMaterial, this.groundTruth.exposureMaterial];
    const paramGroup: ParamGroup = new ParamGroup('controls');
    this.drawMode = paramGroup.addParamSelect('drawMode', DrawMode.VIRTUAL_LIGHTMAP, DRAW_MODE_NAMES);
    //one exposure for all the draw modes, the lighting is HDR
    paramGroup.addParamFloat('exposure', 1.5, 0, 10, { materials: paramGroupMaterials });
    this.taa.init(paramGroup);
    this.scene.init();
    //the camera slides along the geometry instead of flying into it, see Scene.collideSphere
    const setCameraCollision = (value: boolean) => {
      this.camera.collide = value ? (from, to) => this.scene.collideSphere(from, to, CAMERA_RADIUS) : null;
    };
    setCameraCollision(paramGroup.addParamBool('cameraCollision', true, { callback: setCameraCollision }).value);
    const cachedPathMaterials = [
      this.sceneRendererForward.material,
      //all its passes: visibility_main traces the sun too, the claim pass uses sunRadius for the shadow of a dragged model
      ...this.virtualLightmap.updateShaders,
    ];
    const pgRayTraceMaterials = [...cachedPathMaterials, this.groundTruth.accumulateShader];
    const pgRayTrace = paramGroup.addGroup('rayTrace');
    //groundTruth has its own bounceCount, so this one only sets the cached path materials
    const bounceCountMaterials = cachedPathMaterials.filter(m => m.hasUniform('bounceCount'));
    const setBounceCount = (value: number) => bounceCountMaterials.forEach(m => m.setFloat('bounceCount', value));
    setBounceCount(pgRayTrace.addParamInt('bounceCount', 4, 0, 1, { callback: setBounceCount }).value);
    const params = { materials: pgRayTraceMaterials };
    //the resolve of the virtual lightmap adds the sun itself, its texels only hold its visibility
    const sunParams = { materials: [...pgRayTraceMaterials, this.virtualLightmap.exposureMaterial] };
    pgRayTrace.addParamFloat('directionalBrightness', 10, 0.0, 1.0, sunParams);
    pgRayTrace.addParamFloat('directionalProbability', .3, 0.0, 1.0, sunParams);
    //the color of the noon sun, the day cycle makes it redder and dimmer near the horizon
    const directionalColor = pgRayTrace.addParamColor('directionalColor', new Vector3(1,.8,.6), sunParams);
    //angular radius of the sun in radians, softens the shadows. The real sun is .0047
    pgRayTrace.addParamFloat('sunRadius', .02, 0, .2, sunParams);
    //morning to evening and a quick night, see DayCycle
    this.dayCycle = new DayCycle(this.scene, sunParams.materials, directionalColor);
    this.dayCycle.init(pgRayTrace);
    //the noon sky, emissive: color times brightness, so the color picker stays in 0-1. Scene.createSky starts at (.25, .5, 1) * 4
    const params2 = { callback: () => updateSky() };
    const skyColor = pgRayTrace.addParamColor('skyColor', new Vector3(.25, .5, 1), params2);
    const skyBrightness = pgRayTrace.addParamFloat('skyBrightness', 4, 0, 10, params2);
    const updateSky = () => this.dayCycle.setDaySky(skyColor.value.clone().multiplyScalar(skyBrightness.value));
    //blue noise instead of white noise for the first bounce and the sun sample, see getBlueNoise in pathTrace.wgsl
    pgRayTrace.addParamBool('blueNoise', true, { callback: (value) => this.scene.setBlueNoise(value) });
    //the bumps of the normal maps of Sponza in the normal the rays of the virtual lightmap and groundTruth start around:
    //0 none, 1 as they are. The lightmap starts over, its texels would keep the lighting of the other normals.
    //groundTruth starts over at any param change
    const setNormalMapStrength = (value: number) => {
      this.sceneRendererForward.setNormalMapStrength(value);
      this.virtualLightmap.resetLighting();
    };
    this.sceneRendererForward.setNormalMapStrength(pgRayTrace.addParamFloat('normalMapStrength', 1, 0, 2, { callback: setNormalMapStrength }).value);

    this.sceneRendererForward.init(this.scene);
    this.sceneEditor.init();

    this.virtualLightmap.init(paramGroup, this.scene);

    this.groundTruth.init(paramGroup, this.scene);

    //everything collapsed except the virtual lightmap (and its subgroups)
    const collapse = (group:ParamGroup) => group.children.forEach(child => {
      if(child.name === 'virtualLightmap') return;
      child.collapsed = true;
      collapse(child);
    });
    collapse(paramGroup);
    if(uiVisible) new ParamsGui(paramGroup);
  }

  public update(finalDestination:RenderTexture | null = null): void {
    this.dayCycle.update();
    //before the camera update: a drag of the pivot doesn't rotate the camera
    this.sceneEditor.update();
    this.camera.mouseRotationEnabled = !this.sceneEditor.dragging;
    //the caches keep taking samples while the sun or a model moves
    this.scene.sunChanging = this.dayCycle.sunChanging;
    this.scene.lightChanging = this.scene.sunChanging || this.sceneEditor.dragging;

    const drawMode = this.drawMode.value as DrawMode;
    const lightmapView = LIGHTMAP_VIEWS[drawMode];
    const taaEnabled = this.taa.enabled.value;
    const taaPass = taaEnabled && this.usesTAAPass(drawMode);
    //groundTruth has the TAA integrated: the jittered samples average in its accumulation
    const jitter = taaPass || (taaEnabled && drawMode == DrawMode.GROUND_TRUTH);
    if(!taaPass || drawMode !== this.taaDrawMode) this.taa.invalidate();
    this.taaDrawMode = taaPass ? drawMode : null;

    //without the jitter of the previous frame, so camera.changed only sees the camera motion
    this.camera.projection.resetJitter();
    this.camera.update();
    this.taa.setCamera(this.camera, jitter);

    //with the TAA pass the draw mode renders into its source
    const destination = taaPass ? this.taa.source : finalDestination;

    this.renderer.startRenderPass(this.gBuffer);
    this.sceneRendererForward.draw(this.camera, this.scene);

    if(lightmapView !== undefined){
      this.virtualLightmap.update(this.gBuffer, this.camera);
    }else if(drawMode == DrawMode.GROUND_TRUTH){
      this.groundTruth.update(this.gBuffer, this.camera);
    }

    this.renderer.startRenderPass(destination);

    if(lightmapView !== undefined){
      this.virtualLightmap.draw(this.camera, this.gBuffer, destination, taaPass, lightmapView);
    }else if(drawMode == DrawMode.ALBEDO){
      this.renderer.blit(this.gBuffer.views[0], destination);
    }else if(drawMode == DrawMode.NORMAL){
      this.renderer.blit(this.gBuffer.views[1], destination, this.showNormalMaterial);
    }else if(drawMode == DrawMode.SHADING_NORMAL){
      this.renderer.blit(this.gBuffer.views[3], destination, this.showShadingNormalMaterial);
    }else if(drawMode == DrawMode.MODEL_ID){
      this.renderer.blit(this.gBuffer.views[2], destination, this.showModelMaterial);
    }else if(drawMode == DrawMode.TRIANGLE_INDEX){
      this.renderer.blit(this.gBuffer.views[2], destination, this.showTriangleMaterial);
    }else if(drawMode == DrawMode.GROUND_TRUTH){
      this.groundTruth.draw(this.gBuffer, destination);
    }

    if(taaPass) this.taa.draw(this.camera, this.gBuffer, finalDestination);

    //the pivot is drawn after the TAA, without the jitter so it doesn't shake. The next frame resets it anyway
    this.camera.projection.resetJitter();
    this.sceneEditor.draw();

    //the debug panel of the virtual lightmap over everything, see its rayGraph param
    if(lightmapView !== undefined) this.virtualLightmap.drawRayGraph(finalDestination);
  }

  //the draw modes of the virtual lightmap get a TAA pass, they resolve the lighting per pixel. Not the views of the raw
  //gBuffer, and not groundTruth: that accumulates the jittered samples itself. Not the lightmap view of the virtual
  //lightmap either: that is in lightmap space, the reprojection with the camera would smear it
  private usesTAAPass(drawMode:DrawMode): boolean {
    const view = LIGHTMAP_VIEWS[drawMode];
    return view !== undefined && view != VirtualLightmapView.LIGHTMAP;
  }
}

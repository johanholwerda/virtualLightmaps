import Renderer from "webGPU-framework/renderer/render/Renderer";
import WebGPUPreLoader from "webGPU-framework/renderer/core/WebGPUPreLoader";
import LogGL from "webGPU-framework/renderer/core/LogGL";
import IrradianceCacheDraw from "./IrradianceCacheDraw";

export default class IrradianceCache {
  private renderer!: Renderer;
  private irradianceCacheDraw!: IrradianceCacheDraw;
  public static description: string = "virtual lightmaps. Use WASD and mouse for camera control. Click primitives to drag";

  async start(canvasParent: HTMLElement, preloader: WebGPUPreLoader, uiVisible:boolean = true): Promise<void> {
    LogGL.ENABLED = uiVisible;
    this.renderer = new Renderer();

    //updateVirtualLightmap.wgsl has 10 storage buffers (meshBuffer of rayTraceScene.wgsl included), the default is 8. Lowered to what the adapter supports, see checkRequiredLimitsAgainstAdapterLimits
    const requiredLimits = {maxStorageBuffersPerShaderStage: 10};
    await this.renderer.init(canvasParent, {sampleCount: 1, requiredLimits});

    this.renderer.setClearColor(0, 0, 0, 0);

    this.irradianceCacheDraw = new IrradianceCacheDraw(this.renderer, preloader);
  }

  public init() {
    this.irradianceCacheDraw.init(LogGL.ENABLED);

    this.update();
  }

  public update(time = 0) {
    this.renderer.update(time);

    this.irradianceCacheDraw.update();

    this.renderer.finish();

    requestAnimationFrame((time) => this.update(time));
  }
}

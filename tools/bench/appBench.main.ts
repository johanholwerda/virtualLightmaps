// main.ts of the app for appBench.mjs: without the UI, with uncapped frames (so the GPU doesn't clock down), and the
// objects on window.__bench for the benchmark to drive. '/src/..' is the src of the source tree the dev server serves
import WebGPUPreLoader from 'webGPU-framework/renderer/core/WebGPUPreLoader';
import UncappedFrames from 'webGPU-framework/utils/UncappedFrames';
import Profiler from 'webGPU-framework/renderer/render/Profiler';
import IrradianceCache from '/src/irradianceCache/IrradianceCache';

UncappedFrames.install(true);

async function main() {
  const preloader = new WebGPUPreLoader();
  const canvasContainer = document.createElement('div');
  canvasContainer.style.width = '100vw';
  canvasContainer.style.height = '100vh';
  document.body.style.margin = '0';
  document.body.appendChild(canvasContainer);
  const irradianceCache = new IrradianceCache();
  const bench: any = (window as any).__bench = { ic: irradianceCache, Profiler, UncappedFrames, ready: false };
  await irradianceCache.start(canvasContainer, preloader, false);
  preloader.load(() => {
    irradianceCache.init();
    bench.ready = true;
  }, () => {});
}

main();

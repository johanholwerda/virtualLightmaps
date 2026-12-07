// The adaptive update of the virtual lightmap (uniforms.adaptive of updateVirtualLightmap.wgsl: the paths go to the
// coarsest level first, a finer one only where it adds something) against the update without it, in headless Chrome at
// 1920x1080 without TAA, in 1 source (`work` by default, see appBench.mjs).
//
//   node tools/bench/adaptiveBench.mjs [look|converge|sun|cost] [--source work] [--views start,sphere]
//     [--configs off,on,on:adaptiveThreshold=.1] [--frames 1024] [--refFrames 2048] [--runs 3] [--mode indirect]
//     [--chrome path] [--headful]
//
// A config is off, on, or either with uniforms of the update and the resolve: on:adaptiveThreshold=.1;adaptiveNear=1,
// or params of VirtualLightmap with vl. in front: off:vl.traceSamplesMax=1024
// look: per view and config the indirect view and the adaptive view after --frames frames, as screenshots
// converge: per view, from a reset with the light still: the paths traced (the cells of trace_main times sampleCount)
//   and the error of the indirect view against a reference (off, after --refFrames frames) after 16 to --frames frames,
//   and the frame and the paths from which fewer than .5% of the cells trace. The error is the mean of |image -
//   reference| over the crop in 1/255 of the mean of rgb, p99 its 99th percentile. A second off config shows the
//   difference of 2 runs of the same update
// sun: per view, converged, then the sun turns (sunAngleY) every frame for 120 frames: the paths per frame of the last
//   60, the error against a reference converged with the sun where it ends (off, after --refFrames frames), and the
//   flicker, the mean change of a pixel from a frame to the next over the last 16 frames
// cost: the GPU ms per frame and per pass with the day cycle on, the configs in turns in 1 page, --runs times
// resolve: the GPU ms of the resolve pass alone, for configs that only set uniforms of the resolve: they share the
//   lightmap, so they take turns every few frames without a reset (const.NAME=1: a constant of the resolve, resolve.NAME: a uniform of
//   the resolve alone, vl.NAME: a param of VirtualLightmap), and the median per config is far less noisy than
//   cost. With the day cycle on (--still: off, after it converged), TAA on (the stochastic levels), --frames per config.
//   --diff: then also the full and the sunVisibility view of every config without TAA and stochastic levels, in the same
//   lightmap, against the first config: a config that should look the same differs no more than a second first config
import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'vite';
import { repo, outDir, getArgs, getTree, removeTrees, launchChrome, safeName } from './shared.mjs';

const { args, option, flag } = getArgs();
const command = ['look', 'converge', 'sun', 'cost', 'diff', 'resolve'].includes(args[0]) ? args[0] : 'converge';
const source = option('source', 'work');
const viewNames = option('views', 'start,sphere').split(',');
const configs = option('configs', 'off,off,on').split(',').map(c => {
  const [name, sets = ''] = c.split(':');
  const uniforms = sets.split(';').filter(Boolean).map(x => x.split('=')).map(([k, v]) => [k, parseFloat(v)]);
  return { label: c, uniforms: [['adaptive', name == 'on' ? 1 : 0], ...uniforms] };
});
const frames = parseInt(option('frames', '1024'));
const refFrames = parseInt(option('refFrames', '2048'));
const runs = parseInt(option('runs', '3'));
const drawMode = option('mode', 'indirect');

//camera position and target and the crop of the screen (x, y, w, h), as in shadowBench.mjs
const VIEWS = {
  //the start view of the app: the whole courtyard
  start: { pos: [10, 1.7, -.4], target: [-8, 3.5, -.4], crop: [0, 160, 1920, 920] },
  sphere: { pos: [-5.2, 1.5, -2.4], target: [-3.2, .1, -1.1], crop: [0, 0, 1920, 1080] },
  cylinder: { pos: [1.2, 1.6, 1.6], target: [3, 0, .3], crop: [0, 0, 1920, 1080] },
  //under the arcade along the south side, the columns and the arches: corners and bounce light
  arcade: { pos: [9, 1.5, 4.6], target: [-6, 1.2, 4.2], crop: [0, 0, 1920, 1080] },
};

const here = path.join(repo, 'tools/bench');
const mainFile = path.join(here, 'appBench.main.ts').replace(/\\/g, '/');
let server = null;
let browser = null;

//in the page: frame by frame control of the loop, the params, reading the canvas and the cells that traced
const SETUP = `(() => {
  const b = window.__bench;
  b.wait = ms => new Promise(r => setTimeout(r, ms));
  b.draw = b.ic.irradianceCacheDraw;
  b.vl = b.draw.virtualLightmap;
  b.modeNames = Object.entries(b.draw.drawMode.options.selectOptions).sort((a, c) => a[1] - c[1]).map(e => e[0]);
  b.V3 = b.draw.camera.worldPosition.constructor;
  b.Profiler.setEnabled(true);
  const ic = b.ic, update = ic.update.bind(ic);
  b.frames = 0; b.target = Infinity; b.paused = false; b.resolve = null;
  ic.update = (t) => {
    if (b.frames >= b.target) { b.paused = true; const r = b.resolve; b.resolve = null; r && r(); return; }
    b.frames++;
    update(t);
    //a WebGPU canvas can only be read in the task that drew it
    if (b.frames == b.target && b.grabCrop) b.grabbed = b.grab(b.grabCrop);
  };
  b.run = (n) => new Promise(r => {
    b.target = b.frames + n; b.resolve = r;
    if (b.paused) { b.paused = false; requestAnimationFrame(t => ic.update(t)); }
  });
  b.runGrab = async (n, crop) => { b.grabCrop = crop; await b.run(n); b.grabCrop = null; return b.grabbed; };
  b.go = () => { b.target = Infinity; if (b.paused) { b.paused = false; requestAnimationFrame(t => ic.update(t)); } };
  //the uniforms of a config of the resolve command, and const.NAME: a constant of the resolve (which compiles it again)
  b.setResolve = (uniforms) => {
    for (const [k, v] of uniforms) {
      if (k.startsWith('const.')) b.vl.resolveMaterial.setConstant(k.slice(6), v != 0);
      else if (k.startsWith('resolve.')) (b.vl.resolveMaterials ?? [b.vl.resolveMaterial]).forEach(m => m.setFloat(k.slice(8), v));
      else if (k.startsWith('vl.')) { const p = b.vl[k.slice(3)]; p.setValue(typeof p.value == 'boolean' ? v != 0 : v); }
      else if (k != 'adaptive') b.setU(k, v);
    }
  };
  b.setU = (name, v) => { for (const s of [...b.vl.updateShaders, b.vl.resolveMaterial]) if (s.hasUniform(name)) s.setFloat(name, v); };
  //a name vl.x sets the param x of the VirtualLightmap instead of a uniform
  //adaptive is a param that sets a constant of the shaders: they compile again, which the frames after it wait for
  b.apply = async (uniforms) => {
    for (const [k, v] of uniforms) {
      if (k == 'adaptive') b.vl.adaptiveParam.setValue(v != 0);
      else if (k.startsWith('vl.')) b.vl[k.slice(3)].setValue(v);
      else b.setU(k, v);
    }
    await b.run(2);
    await b.wait(2000);
    await b.run(2);
  };
  b.look = (v) => b.draw.camera.lookAt(new b.V3(...v.pos), new b.V3(...v.target));
  b.canvas = document.querySelector('canvas');
  b.grab = ([x, y, w, h]) => {
    const oc = new OffscreenCanvas(w, h);
    const ctx = oc.getContext('2d');
    ctx.drawImage(b.canvas, x, y, w, h, 0, 0, w, h);
    const d = ctx.getImageData(0, 0, w, h).data;
    const out = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) out[i] = (d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) / 3;
    return out;
  };
  b.toB64 = (f) => { const u = new Uint8Array(f.length); for (let i = 0; i < f.length; i++) u[i] = Math.round(f[i]); let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768)); return btoa(s); };
  //full was virtualLightmap in older sources
  b.mode = (name) => b.draw.drawMode.setValue(b.modeNames.indexOf(name == 'full' && !b.modeNames.includes('full') ? 'virtualLightmap' : name));
  //the cells of the screen, and the most that trace per frame (see VirtualLightmap.update)
  b.cells = () => { const c = b.vl.cellSize; return Math.ceil(1920 / c) * Math.ceil(1080 / c); };
  b.traceCellsMax = () => Math.max(1, Math.floor(b.vl.traceSamplesMax.value * 1000 / b.vl.sampleCount.value));
  //after a frame: the cells that traced paths in it, and the ones that only traced the visibility
  b.traced = async () => {
    const a = await b.ic.renderer.readBuffer(b.vl.traceArgsBuffer, Uint32Array);
    //wanted: the cells that won their bid, of this frame and the one before (traceArgs[4] and [5])
    return { paths: Math.min(a[3], b.traceCellsMax()), wanted: Math.max(a[4], a[5]), visibility: a[7], tiles: a[6] };
  };
  //n frames, 1 at a time, summing the cells that traced. Grabs the crop of the frames in grabAt (frame numbers from 1)
  b.runCount = async (n, crop, grabAt = [], onFrame = null) => {
    let paths = 0, visibility = 0, tiles = 0;
    const grabs = [];
    for (let f = 1; f <= n; f++) {
      if (onFrame) onFrame(f);
      const img = grabAt.includes(f) ? await b.runGrab(1, crop) : (await b.run(1), null);
      const t = await b.traced();
      paths += t.paths; visibility += t.visibility; tiles = t.tiles;
      if (img) grabs.push({ frame: f, paths, img: b.toB64(img) });
      if (b.onCount) b.onCount(f, t, paths);
    }
    return { paths, visibility, tiles, grabs };
  };
})()`;

const fromB64 = (s) => Float32Array.from(Buffer.from(s, 'base64'));
const compare = (img, ref) => {
  const d = new Float32Array(ref.length);
  let sum = 0, over = 0;
  for (let i = 0; i < ref.length; i++) {
    d[i] = Math.abs(img[i] - ref[i]);
    sum += d[i];
    if (d[i] > 8) over++;
  }
  d.sort();
  return { mean: sum / ref.length, p99: d[Math.floor(d.length * .99)], over8: over / ref.length };
};
const fmtErr = (e) => `${e.mean.toFixed(2)} (p99 ${e.p99.toFixed(0)})`;
const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
//as QUALITY_SETTINGS of VirtualLightmap.ts, for the --quality option of resolve
const QUALITIES = {
  low: { lightmapSize: 2048, texelsPerPixel: Math.sqrt(1 / 64), sampleCount: 8, referenceCellSize: Math.sqrt(32), traceSamplesMax: 512, accumulationMax: 1024, halfRes: true },
  medium: { lightmapSize: 3072, texelsPerPixel: Math.sqrt(1 / 32), sampleCount: 16, referenceCellSize: Math.sqrt(16), traceSamplesMax: 1024, accumulationMax: 1024, halfRes: true },
  high: { lightmapSize: 4096, texelsPerPixel: Math.sqrt(1 / 16), sampleCount: 24, referenceCellSize: Math.sqrt(8), traceSamplesMax: 2048, accumulationMax: 2048, halfRes: false },
  max: { lightmapSize: 6144, texelsPerPixel: Math.sqrt(1 / 8), sampleCount: 32, referenceCellSize: Math.sqrt(4), traceSamplesMax: 4096, accumulationMax: 2048, halfRes: false },
};

try {
  const root = getTree(source);
  server = await createServer({
    root, configFile: false, logLevel: 'warn',
    cacheDir: path.join(outDir, 'vite', safeName(source)),
    resolve: { alias: { 'webGPU-framework': path.join(root, 'src/lib') } },
    server: { port: 0, host: '127.0.0.1', fs: { allow: [root, here] } },
    plugins: [{
      name: 'bench-page',
      configureServer(s) {
        s.middlewares.use((req, res, next) => {
          if (req.url != '/__bench.html') return next();
          res.setHeader('content-type', 'text/html');
          res.end(`<!doctype html><html><body><script type="module" src="/@fs/${mainFile}"></script></body></html>`);
        });
      },
    }],
  });
  await server.listen();
  const url = `http://127.0.0.1:${server.httpServer.address().port}/__bench.html`;
  //--scale 2: the device pixel ratio, 3840x2160 (the crops stay in css pixels)
  browser = await launchChrome(option, flag, [], { width: 1920, height: 1080, deviceScaleFactor: parseFloat(option('scale', '1')) });

  //a page with the shaders compiled, TAA off and the draw mode set
  const open = async () => {
    const page = await browser.newPage();
    const errs = [];
    page.on('pageerror', e => errs.push('pageerror ' + e.message));
    page.on('console', m => {
      if (['error', 'warn', 'warning'].includes(m.type()) && !m.text().includes('404') && !m.text().includes('powerPreference')) errs.push(`${m.type()} ${m.text().split(/\r?\n/)[0]}`);
    });
    await page.goto(url);
    await page.waitForFunction(() => window.__bench?.ready, { timeout: 120000, polling: 200 });
    await page.evaluate(SETUP);
    await page.evaluate(async (drawMode) => { const b = window.__bench; b.draw.taa.enabled.setValue(false); b.mode(drawMode); await b.run(60); await b.wait(2000); }, drawMode);
    return { page, errs };
  };

  //the reference of a view: off after refFrames frames, with the sun turned by sunTurn degrees (sunAngleY). A texel
  //holds accumulationMax paths at most, so more frames don't take its noise lower: the mean of refRuns runs, each from
  //another frame, so with other random numbers
  const refRuns = parseInt(option('refRuns', '4'));
  const reference = async (view, sunTurn = 0) => {
    const { page, errs } = await open();
    const sum = new Float32Array(view.crop[2] * view.crop[3]);
    for (let run = 0; run < refRuns; run++) {
      const r = await page.evaluate(async (view, refFrames, sunTurn, run) => {
        const b = window.__bench;
        await b.apply([['adaptive', 0]]);
        if (sunTurn && run == 0) b.draw.dayCycle.sunAngleY.setValue(b.draw.dayCycle.sunAngleY.value + sunTurn);
        b.look(view);
        //the turn holds the light as changing for a while, see DayCycle.sunChanging
        await b.wait(1500);
        //another start in the sequences
        await b.run(7 + run * 13);
        b.vl.resetLighting();
        await b.run(refFrames - 1);
        return b.toB64(await b.runGrab(1, view.crop));
      }, view, refFrames, sunTurn, run);
      const img = fromB64(r);
      for (let i = 0; i < sum.length; i++) sum[i] += img[i] / refRuns;
    }
    if (errs.length) console.log('reference errors:', errs.join(' | '));
    await page.close();
    return sum;
  };

  if (command == 'look') {
    for (const viewName of viewNames) {
      const view = VIEWS[viewName];
      for (const config of configs) {
        const { page, errs } = await open();
        for (const mode of ['indirect', 'adaptive', 'full']) {
          await page.evaluate(async (view, uniforms, frames, mode, first) => {
            const b = window.__bench;
            b.mode(mode);
            if (first) {
              await b.apply(uniforms);
              b.look(view);
              b.vl.resetLighting();
              await b.run(frames);
            } else {
              await b.run(2);
            }
            await b.wait(200);
          }, view, config.uniforms, frames, mode, mode == 'indirect');
          const file = path.join(outDir, `adaptive-${viewName}-${safeName(config.label)}-${mode}.png`);
          await page.screenshot({ path: file });
          console.log('shot', file);
        }
        if (errs.length) console.log('ERRORS', errs.join(' | '));
        await page.close();
      }
    }
  }

  //diff: per view, the indirect view of the configs after --frames frames, and |config - reference| times 16 (white is
  //16/255 off), of every config against the reference of the view, as images
  if (command == 'diff') {
    for (const viewName of viewNames) {
      const view = VIEWS[viewName];
      const ref = await reference(view);
      for (const config of configs) {
        const { page, errs } = await open();
        const file = path.join(outDir, `adaptive-diff-${viewName}-${safeName(config.label)}.png`);
        const b64 = await page.evaluate(async (view, uniforms, frames, refB64) => {
          const b = window.__bench;
          await b.apply(uniforms);
          b.look(view);
          b.vl.resetLighting();
          const img = await b.runGrab(frames, view.crop);
          const bin = atob(refB64);
          const [, , w, h] = view.crop;
          const oc = new OffscreenCanvas(w, h);
          const ctx = oc.getContext('2d');
          const data = ctx.createImageData(w, h);
          for (let i = 0; i < w * h; i++) {
            const d = (img[i] - bin.charCodeAt(i)) * 16;
            //brighter than the reference red, darker blue
            data.data[i * 4] = Math.min(255, Math.max(0, d));
            data.data[i * 4 + 1] = Math.min(255, Math.abs(d) * .25);
            data.data[i * 4 + 2] = Math.min(255, Math.max(0, -d));
            data.data[i * 4 + 3] = 255;
          }
          ctx.putImageData(data, 0, 0);
          const blob = await oc.convertToBlob({ type: 'image/png' });
          const bytes = new Uint8Array(await blob.arrayBuffer());
          let s = '';
          for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
          return btoa(s);
        }, view, config.uniforms, frames, Buffer.from(Uint8Array.from(ref, x => Math.round(x))).toString('base64'));
        fs.writeFileSync(file, Buffer.from(b64, 'base64'));
        console.log('diff', file, errs.length ? 'ERRORS ' + errs.join(' | ') : '');
        await page.close();
      }
    }
  }

  if (command == 'converge') {
    const steps = [16, 32, 64, 128, 256, 512, 1024, 2048].filter(f => f <= frames);
    const results = [];
    for (const viewName of viewNames) {
      const view = VIEWS[viewName];
      const ref = await reference(view);
      console.log(`${viewName}: reference off after ${refFrames} frames`);
      for (const config of configs) {
        const { page, errs } = await open();
        const r = await page.evaluate(async (view, uniforms, frames, steps) => {
          const b = window.__bench;
          await b.apply(uniforms);
          b.look(view);
          b.vl.resetLighting();
          const cells = b.cells();
          let convergedFrame = 0, convergedPaths = 0;
          b.onCount = (f, t, paths) => {
            if (!convergedFrame && f > 8 && t.paths < cells * .005) { convergedFrame = f; convergedPaths = paths; }
          };
          const res = await b.runCount(frames, view.crop, steps);
          b.onCount = null;
          return { ...res, convergedFrame, convergedPaths, sampleCount: b.vl.sampleCount.value };
        }, view, config.uniforms, frames, steps);
        await page.close();
        const mpaths = (cells) => (cells * r.sampleCount / 1e6).toFixed(0) + 'M';
        const errors = r.grabs.map(g => ({ frame: g.frame, paths: g.paths, err: compare(fromB64(g.img), ref) }));
        results.push({ view: viewName, config: config.label, ...r, grabs: undefined, errors, errs });
        console.log(`  ${config.label.padEnd(36)} converged at ${r.convergedFrame || '-'} frames, ${mpaths(r.convergedPaths)} paths; ${mpaths(r.paths)} in ${frames} frames, tiles ${r.tiles}`
          + `\n    err at ${steps.join('/')}: ${errors.map(e => fmtErr(e.err)).join(' ')}`
          + `\n    paths:  ${errors.map(e => mpaths(e.paths)).join(' ')}`
          + (errs.length ? `\n    ERRORS ${errs.join(' | ')}` : ''));
      }
    }
    const file = path.join(outDir, `adaptiveBench-converge-${Date.now()}.json`);
    fs.writeFileSync(file, JSON.stringify({ configs: configs.map(c => c.label), frames, refFrames, results }, null, 1));
    console.log('written', file);
  }

  if (command == 'sun') {
    const sunFrames = 120, sunStep = .1, flickerFrames = 16;
    const results = [];
    for (const viewName of viewNames) {
      const view = VIEWS[viewName];
      const ref = await reference(view, sunFrames * sunStep);
      console.log(`${viewName}: reference off after ${refFrames} frames with the sun turned ${(sunFrames * sunStep).toFixed(0)} degrees`);
      for (const config of configs) {
        const { page, errs } = await open();
        const r = await page.evaluate(async (view, uniforms, frames, sunFrames, sunStep, flickerFrames) => {
          const b = window.__bench;
          await b.apply(uniforms);
          b.look(view);
          b.vl.resetLighting();
          await b.run(frames);
          const angle = b.draw.dayCycle.sunAngleY.value;
          const grabAt = [];
          for (let f = sunFrames - flickerFrames + 1; f <= sunFrames; f++) grabAt.push(f);
          let lastPaths = 0, lastWanted = 0;
          b.onCount = (f, t) => { if (f > sunFrames / 2) { lastPaths += t.paths; lastWanted += t.wanted; } };
          const res = await b.runCount(sunFrames, view.crop, grabAt, (f) => b.draw.dayCycle.sunAngleY.setValue(angle + f * sunStep));
          b.onCount = null;
          return { grabs: res.grabs.map(g => g.img), pathsPerFrame: lastPaths / (sunFrames / 2), wantedPerFrame: lastWanted / (sunFrames / 2),
            traceCellsMax: b.traceCellsMax(), sampleCount: b.vl.sampleCount.value };
        }, view, config.uniforms, frames, sunFrames, sunStep, flickerFrames);
        await page.close();
        const imgs = r.grabs.map(fromB64);
        let flicker = 0;
        for (let i = 1; i < imgs.length; i++) flicker += compare(imgs[i], imgs[i - 1]).mean;
        flicker /= imgs.length - 1;
        const err = compare(imgs[imgs.length - 1], ref);
        results.push({ view: viewName, config: config.label, pathsPerFrame: r.pathsPerFrame * r.sampleCount, wantedPerFrame: r.wantedPerFrame, err, flicker, errs });
        console.log(`  ${config.label.padEnd(36)} paths per frame ${(r.pathsPerFrame * r.sampleCount / 1e3).toFixed(0)}k, cells that want to trace ${(r.wantedPerFrame / 1e3).toFixed(1)}k`
          + ` (traceCellsMax ${(r.traceCellsMax / 1e3).toFixed(1)}k), err ${fmtErr(err)}, flicker ${flicker.toFixed(3)}${errs.length ? '  ERRORS ' + errs.join(' | ') : ''}`);
      }
    }
    const file = path.join(outDir, `adaptiveBench-sun-${Date.now()}.json`);
    fs.writeFileSync(file, JSON.stringify({ configs: configs.map(c => c.label), frames, refFrames, results }, null, 1));
    console.log('written', file);
  }

  if (command == 'resolve') {
    const still = flag('still');
    //--quality low|medium|high|max: the settings of the quality dropdown (QUALITY_SETTINGS of VirtualLightmap.ts), applied
    //before the turns. A config with vl.halfRes overrides its halfRes
    const quality = QUALITIES[option('quality', 'high')];
    const diffTaa = flag('diffTaa');
    const diff = flag('diff') || diffTaa;
    for (const viewName of viewNames) {
      const view = VIEWS[viewName];
      const { page, errs } = await open();
      let r = await page.evaluate(async (view, configs, frames, still, diff, diffTaa, quality) => {
        const b = window.__bench;
        b.vl.applyQuality(quality);
        b.mode('full');
        b.draw.taa.enabled.setValue(true);
        b.look(view);
        b.draw.dayCycle.enabled.setValue(!still);
        b.go();
        b.vl.resetLighting();
        await b.wait(still ? 15000 : 4000);
        const profiler = b.ic.renderer.profiler;
        const out = configs.map(() => []);
        const halfMs = configs.map(() => []);
        const turn = 8;
        //the frames a config was set in: the profiler reports a frame a few frames late, so the first of a turn is left out
        let current = -1, skip = 0;
        const cb = (totalMs, labels, passMs) => {
          //the resolve and its half resolution pass (halfRes)
          let ms = 0, found = false;
          labels.forEach((l, i) => { if (l.startsWith('blit resolveVirtualLightmap')) { ms += passMs[i]; found = true; if (l != 'blit resolveVirtualLightmap' && current >= 0) halfMs[current].push(passMs[i]); } });
          if (current >= 0 && skip-- <= 0 && found) out[current].push(ms);
        };
        profiler.addFrameCallback(cb);
        for (let f = 0; f < frames; f += turn) {
          for (let j = 0; j < configs.length; j++) {
            const c = (f / turn) % 2 ? configs.length - 1 - j : j;
            b.setResolve(configs[c].uniforms);
            current = -1;
            await b.wait(100);
            current = c; skip = 0;
            const start = out[c].length;
            while (out[c].length < start + turn) await b.wait(10);
          }
        }
        profiler.removeFrameCallback(cb);
        if (!diff) return { out, halfMs };
        //--diffTaa: with TAA and the stochastic levels, over 60 frames: the noise of the levels differs from frame to frame
        b.draw.taa.enabled.setValue(diffTaa);
        b.vl.stochasticLevels.setValue(diffTaa);
        b.draw.dayCycle.enabled.setValue(false);
        await b.wait(3000);
        await b.run(1);
        const images = {};
        for (const mode of ['full', 'sunVisibility']) {
          b.mode(mode);
          images[mode] = [];
          for (const config of configs) {
            b.setResolve(config.uniforms);
            await b.run(diffTaa ? 60 : 2);
            images[mode].push(b.toB64(await b.runGrab(1, view.crop)));
          }
        }
        return { out, images, halfMs };
      }, view, configs, frames, still, diff, diffTaa, quality);
      const images = r.images;
      const halfMs = r.halfMs;
      r = r.out;
      await page.close();
      const median = a => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
      console.log(`${viewName}${still ? ' still' : ''}${errs.length ? '  ERRORS ' + errs.join(' | ') : ''}`);
      const base = median(r[0]);
      configs.forEach((config, i) => {
        const m = median(r[i]);
        console.log(`  ${config.label.padEnd(36)} resolve ${m.toFixed(3)} ms (mean ${mean(r[i]).toFixed(3)}, ${r[i].length} frames) x${(m / base).toFixed(3)}${halfMs[i].length ? `, of which the half resolution pass ${median(halfMs[i]).toFixed(3)} ms` : ''}`);
      });
      if (images) {
        for (const mode in images) {
          const imgs = images[mode].map(fromB64);
          configs.forEach((config, i) => { const e = compare(imgs[i], imgs[0]); console.log(`  ${mode.padEnd(14)} ${config.label.padEnd(36)} against the first: ${fmtErr(e)}, over 8: ${(e.over8 * 100).toFixed(2)}%, mean ${mean(imgs[i]).toFixed(1)}`); });
        }
      }
    }
  }

  if (command == 'cost') {
    for (const viewName of viewNames) {
      const view = VIEWS[viewName];
      const { page, errs } = await open();
      const r = await page.evaluate(async (view, configs, runs) => {
        const b = window.__bench;
        b.mode('full');
        b.draw.taa.enabled.setValue(true);
        b.look(view);
        b.go();
        b.draw.dayCycle.enabled.setValue(true);
        const profiler = b.ic.renderer.profiler;
        const out = configs.map(() => ({ ms: [], passes: {} }));
        for (let run = 0; run < runs; run++) {
          for (let j = 0; j < configs.length; j++) {
            const c = run % 2 ? configs.length - 1 - j : j;
            await b.apply(configs[c].uniforms);
            //apply runs its frames and pauses
            b.go();
            b.vl.resetLighting();
            await b.wait(3000);
            const sums = {};
            let total = 0, n = 0;
            const cb = (totalMs, labels, passMs) => { total += totalMs; n++; labels.forEach((l, i) => sums[l] = (sums[l] ?? 0) + passMs[i]); };
            profiler.addFrameCallback(cb);
            await b.wait(5000);
            profiler.removeFrameCallback(cb);
            out[c].ms.push(total / n);
            for (const l in sums) out[c].passes[l] = (out[c].passes[l] ?? 0) + sums[l] / n / runs;
          }
        }
        return out;
      }, view, configs, runs);
      await page.close();
      console.log(`${viewName}${errs.length ? '  ERRORS ' + errs.join(' | ') : ''}`);
      configs.forEach((config, i) => {
        const p = r[i].passes;
        const pass = (name) => (p[name] ?? 0).toFixed(2);
        console.log(`  ${config.label.padEnd(36)} ${mean(r[i].ms).toFixed(2)} ms (${r[i].ms.map(x => x.toFixed(2)).join(' ')}), claim ${pass('claimVirtualLightmap')}, select ${pass('selectVirtualLightmap')}, trace ${pass('updateVirtualLightmap')}, visibility ${pass('visibilityVirtualLightmap')}, resolve ${pass('blit resolveVirtualLightmap')}`);
      });
    }
  }
} finally {
  if (browser) await browser.close();
  if (server) await server.close();
  removeTrees();
}

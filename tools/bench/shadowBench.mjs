// The sun visibility of the virtual lightmap at the edges of the shadows, against a per pixel reference, in headless
// Chrome at 1920x1080 without TAA, for several sources (see appBench.mjs) and shadow details.
//
//   node tools/bench/shadowBench.mjs [look|quality|cost|shots] [--sources sponza,work] [--details 4x,8x] [--laneRays 1]
//     [--set name=value,...] [--max] [--tpm texelsPerPixelMax] [--view sphere] [--configs 4x:0,8x:1] [--runs 3] [--chrome path] [--headful]
//
// look: a screenshot of the sunVisibility view of every view (see VIEWS) after 300 frames, to pick the crops
// quality, per source and shadow detail, in the crop of the view:
//   converge: the error after a reset, after 8 to 1024 frames
//   cameraMove: converged at the view, then the camera moves closer without a reset: the error after 1 to 64 frames
//   sunMove: converged, then the sun turns (sunAngleY) every frame: the error at the end, and the flicker, the mean change
//     from a frame to the next of the last frames
//   cost: the GPU ms per frame with the day cycle on, and the tile slots in use (traceArgs[6]). Each page its own GPU
//     clocks: compare with the cost command
// shots: per source and detail, the crop of the near view of --view after 64 frames, converged, and while the sun turns
// cost: per source, in 1 page, the GPU ms per frame of the configs (shadow detail:fineLaneRays) at the start view with
//   the day cycle on, in turns, --runs times
// The error is the mean of |visibility - reference| over the pixels of the edges (see edgeMask) and over the crop, in
// 1/255. The reference: every pixel traces pixelShadowSamples rays (pixelShadowRays at 2, which only the source with
// that in resolveVirtualLightmap.wgsl has: the reference comes from the last source) averaged over 256 frames
import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'vite';
import { repo, outDir, getArgs, getTree, removeTrees, launchChrome, safeName } from './shared.mjs';

const { args, option, flag } = getArgs();
const command = ['look', 'quality', 'cost', 'shots'].includes(args[0]) ? args[0] : 'quality';
const configs = option('configs', '4x:0,4x:1,8x:0,8x:1,8x:2,8x:4').split(',').map(x => x.split(':'));
const runs = parseInt(option('runs', '3'));
const sources = option('sources', 'sponza,work').split(',');
const details = option('details', '4x,8x').split(',');
const laneRays = option('laneRays', '');
//uniforms of the update and the resolve: name=value,...
const sets = option('set', '').split(',').filter(Boolean).map(x => x.split('=')).map(([k, v]) => [k, parseFloat(v)]);
const viewName = option('view', 'sphere');

const DETAILS = { off: 0, '2x': 1, '4x': 2, '8x': 3 };
//camera position, target and the crop of the screen (x, y, w, h)
const VIEWS = {
  sphere: { pos: [-5.2, 1.5, -2.4], target: [-3.2, .1, -1.1], near: [-4.2, .9, -1.8], crop: [560, 240, 800, 600] },
  cylinder: { pos: [1.2, 1.6, 1.6], target: [3, 0, .3], near: [2, .9, 1.1], crop: [560, 240, 800, 600] },
  //the start view of the app: the whole courtyard
  start: { pos: [10, 1.7, -.4], target: [-8, 3.5, -.4], near: [6, 1.7, -.4], crop: [0, 160, 1920, 920] },
};

const here = path.join(repo, 'tools/bench');
const mainFile = path.join(here, 'appBench.main.ts').replace(/\\/g, '/');
const servers = [];
let browser = null;

//in the page: frame by frame control of the loop, the params, and reading the canvas
const SETUP = `(() => {
  const b = window.__bench;
  b.wait = ms => new Promise(r => setTimeout(r, ms));
  b.draw = b.ic.irradianceCacheDraw;
  b.vl = b.draw.virtualLightmap;
  b.modeNames = Object.entries(b.draw.drawMode.options.selectOptions).sort((a, c) => a[1] - c[1]).map(e => e[0]);
  b.V3 = b.draw.camera.worldPosition.constructor;
  b.Profiler.setEnabled(true);
  const ic = b.ic, update = ic.update.bind(ic);
  b.frames = 0; b.target = Infinity; b.paused = false; b.beforeFrame = null; b.resolve = null;
  ic.update = (t) => {
    if (b.frames >= b.target) { b.paused = true; const r = b.resolve; b.resolve = null; r && r(); return; }
    if (b.beforeFrame) b.beforeFrame(b.frames);
    b.frames++;
    update(t);
    //a WebGPU canvas can only be read in the task that drew it
    if (b.frames == b.target && b.grabCrop) b.grabbed = b.grab(b.grabCrop);
  };
  //runs n frames and stops the loop, so the canvas keeps the last one
  b.run = (n) => new Promise(r => {
    b.target = b.frames + n; b.resolve = r;
    if (b.paused) { b.paused = false; requestAnimationFrame(t => ic.update(t)); }
  });
  //runs n frames and reads the crop of the last one
  b.runGrab = async (n, crop) => { b.grabCrop = crop; await b.run(n); b.grabCrop = null; return b.grabbed; };
  b.go = () => { b.target = Infinity; if (b.paused) { b.paused = false; requestAnimationFrame(t => ic.update(t)); } };
  b.setU = (name, v) => { for (const s of [...b.vl.updateShaders, b.vl.resolveMaterial]) if (s.hasUniform(name)) s.setFloat(name, v); };
  b.look = (v) => b.draw.camera.lookAt(new b.V3(...v.pos), new b.V3(...v.target));
  b.canvas = document.querySelector('canvas');
  //the mean of rgb per pixel of the crop, 0 to 255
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
  //the PIXEL_SHADOW_RAYS constant of the resolve, in the sources that have it
  b.setShadowRays = (on) => { const m = b.vl.resolveMaterial; if (m.constants.has('PIXEL_SHADOW_RAYS')) m.setConstant('PIXEL_SHADOW_RAYS', on); };
  b.mode = (name) => b.draw.drawMode.setValue(b.modeNames.indexOf(name));
  //the per pixel reference of the visibility: every pixel traces its rays, averaged over frames
  b.reference = async (crop, frames = 256) => {
    b.setU('pixelShadowRays', 2);
    b.setShadowRays(true);
    b.setU('pixelShadowSamples', 8);
    const sum = new Float32Array(crop[2] * crop[3]);
    for (let f = 0; f < frames; f++) {
      const g = await b.runGrab(1, crop);
      for (let i = 0; i < sum.length; i++) sum[i] += g[i];
    }
    for (let i = 0; i < sum.length; i++) sum[i] /= frames;
    b.setU('pixelShadowRays', 0);
    b.setShadowRays(false);
    return sum;
  };
  b.tiles = async () => (await b.ic.renderer.readBuffer(b.vl.traceArgsBuffer, Uint32Array))[6];
})()`;

const fromB64 = (s) => Float32Array.from(Buffer.from(s, 'base64'));
//the pixels of the edges of the shadows in the reference: between lit and shadowed, or next to a pixel that differs much
const edgeMask = (ref, w, h) => {
  const mask = new Uint8Array(ref.length);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, v = ref[i];
    const d = Math.max(Math.abs(v - ref[i - 1]), Math.abs(v - ref[i + 1]), Math.abs(v - ref[i - w]), Math.abs(v - ref[i + w]));
    if ((v > 6 && v < 249) || d > 24) mask[i] = 1;
  }
  return mask;
};
//the noise over the mask: the mean of |pixel - the mean of its 3x3|. A shift of an edge (the lag behind a moving sun)
//changes little of it
const roughness = (img, mask, w, h) => {
  let sum = 0, n = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    if (!mask[i]) continue;
    let m = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) m += img[i + dy * w + dx];
    sum += Math.abs(img[i] - m / 9);
    n++;
  }
  return n ? sum / n : 0;
};
const errors = (img, ref, mask) => {
  let edge = 0, edgeN = 0, all = 0;
  for (let i = 0; i < ref.length; i++) {
    const e = Math.abs(img[i] - ref[i]);
    all += e;
    if (mask[i]) { edge += e; edgeN++; }
  }
  return { edge: edgeN ? edge / edgeN : 0, all: all / ref.length, edgePixels: edgeN };
};

try {
  for (const source of sources) {
    const root = getTree(source);
    const server = await createServer({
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
    servers.push({ source, server, url: `http://127.0.0.1:${server.httpServer.address().port}/__bench.html` });
  }
  browser = await launchChrome(option, flag, [], { width: 1920, height: 1080 });

  const open = async (url) => {
    const page = await browser.newPage();
    const errs = [];
    page.on('pageerror', e => errs.push('pageerror ' + e.message));
    page.on('console', m => {
      if (['error', 'warn', 'warning'].includes(m.type()) && !m.text().includes('404') && !m.text().includes('powerPreference')) errs.push(`${m.type()} ${m.text().split(/\r?\n/)[0]}`);
    });
    await page.goto(url);
    await page.waitForFunction(() => window.__bench?.ready, { timeout: 120000, polling: 200 });
    await page.evaluate(SETUP);
    //the shaders compile while the first frames run
    await page.evaluate(async () => { const b = window.__bench; b.draw.taa.enabled.setValue(false); b.mode('sunVisibility'); await b.run(60); await b.wait(2000); });
    return { page, errs };
  };

  if (command == 'look') {
    const { page, errs } = await open(servers[servers.length - 1].url);
    for (const [name, v] of Object.entries(VIEWS)) {
      for (const which of ['pos', 'near']) {
        await page.evaluate(async (v, which) => {
          const b = window.__bench;
          b.draw.camera.lookAt(new b.V3(...v[which]), new b.V3(...v.target));
          b.vl.resetLighting();
          await b.run(300);
          await b.wait(200);
        }, v, which);
        const file = path.join(outDir, `look-${name}-${which}.png`);
        await page.screenshot({ path: file });
        console.log('shot', file);
      }
    }
    console.log(errs.length ? errs.join(' | ') : 'no errors');
    await page.close();
  }

  if (command == 'shots') {
    const v = VIEWS[viewName];
    const [x, y, width, height] = flag('full') ? [0, 0, 1920, 1080] : v.crop;
    for (const s of servers) {
      for (const detail of details) {
        const { page, errs } = await open(s.url);
        const shot = async (what) => {
          const file = path.join(outDir, `shadow-${viewName}-${safeName(s.source)}-${detail}-${option('draw', 'sunVisibility')}-${what}.png`);
          await page.screenshot({ path: file, clip: { x, y, width, height } });
          console.log('shot', file);
        };
        await page.evaluate(async (v, level, sets, drawMode) => {
          const b = window.__bench;
          b.setU('refineVisibility', level > 0 ? 1 : 0);
          b.setU('refineLevels', Math.max(level, 1));
          for (const [k, val] of sets) b.setU(k, val);
          b.draw.camera.lookAt(new b.V3(...v.near), new b.V3(...v.target));
          b.mode(drawMode);
          b.vl.resetLighting();
          await b.run(64);
        }, v, DETAILS[detail], sets, option('draw', 'sunVisibility'));
        await shot('64');
        await page.evaluate(async (n) => { await window.__bench.run(n); }, parseInt(option('settle', '448')));
        await shot('converged');
        await page.evaluate(async () => {
          const b = window.__bench;
          const angle = b.draw.dayCycle.sunAngleY.value;
          for (let f = 1; f <= 60; f++) { b.draw.dayCycle.sunAngleY.setValue(angle + f * .1); await b.run(1); }
        });
        await shot('moving');
        if (errs.length) console.log('ERRORS', errs.join(' | '));
        await page.close();
      }
    }
  }

  if (command == 'cost') {
    for (const s of servers) {
      const { page, errs } = await open(s.url);
      const r = await page.evaluate(async (configs, runs, DETAILS, sets) => {
        const b = window.__bench;
        b.mode('full');
        b.draw.taa.enabled.setValue(true);
        for (const [k, v] of sets) b.setU(k, v);
        b.go();
        b.draw.dayCycle.enabled.setValue(true);
        const profiler = b.ic.renderer.profiler;
        const out = configs.map(() => ({ ms: [], passes: {} }));
        for (let run = 0; run < runs; run++) {
          for (let j = 0; j < configs.length; j++) {
            const c = run % 2 ? configs.length - 1 - j : j;
            const [detail, rays] = configs[c];
            const level = DETAILS[detail];
            b.setU('refineVisibility', level > 0 ? 1 : 0);
            b.setU('refineLevels', Math.max(level, 1));
            b.setU('fineLaneRays', parseInt(rays));
            await b.wait(2500);
            const sums = {};
            let total = 0, frames = 0;
            const cb = (totalMs, labels, passMs) => { total += totalMs; frames++; labels.forEach((l, i) => sums[l] = (sums[l] ?? 0) + passMs[i]); };
            profiler.addFrameCallback(cb);
            await b.wait(4000);
            profiler.removeFrameCallback(cb);
            out[c].ms.push(total / frames);
            for (const l in sums) out[c].passes[l] = (out[c].passes[l] ?? 0) + sums[l] / frames / runs;
          }
        }
        out.tiles = await b.tiles();
        return out;
      }, configs, runs, DETAILS, sets);
      await page.close();
      const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
      console.log(`${s.source}${errs.length ? '  ERRORS ' + errs.join(' | ') : ''}`);
      configs.forEach(([detail, rays], i) => {
        const p = r[i].passes;
        const pass = (name) => (p[name] ?? 0).toFixed(2);
        console.log(`  ${detail} laneRays ${rays}: ${mean(r[i].ms).toFixed(2)} ms (${r[i].ms.map(x => x.toFixed(2)).join(' ')}), claim ${pass('claimVirtualLightmap')}, trace ${pass('updateVirtualLightmap')}, visibility ${pass('visibilityVirtualLightmap')}, resolve ${pass('blit resolveVirtualLightmap')}`);
      });
    }
  }

  if (command == 'quality') {
    const view = VIEWS[viewName];
    const crop = view.crop;
    const near = { pos: view.near, target: view.target };
    const sunFrames = 120, flickerFrames = 16, sunStep = .1;
    const steps = [8, 16, 32, 64, 128, 256, 512, 1024];
    const moveSteps = [1, 8, 32, 64];
    //the references from the last source, which has the reference mode: of the view, the near view, and the view
    //after the sun turned
    const refServer = servers[servers.length - 1];
    const refs = await (async () => {
      const { page, errs } = await open(refServer.url);
      const r = await page.evaluate(async (view, near, crop, sunFrames, sunStep) => {
        const b = window.__bench;
        b.look(view);
        b.vl.resetLighting();
        await b.run(256);
        const out = { view: b.toB64(await b.reference(crop)) };
        b.look(near);
        await b.run(64);
        out.near = b.toB64(await b.reference(crop));
        const angle = b.draw.dayCycle.sunAngleY.value;
        b.draw.dayCycle.sunAngleY.setValue(angle + sunFrames * sunStep);
        b.look(view);
        await b.run(64);
        out.sun = b.toB64(await b.reference(crop));
        b.draw.dayCycle.sunAngleY.setValue(angle);
        return out;
      }, view, near, crop, sunFrames, sunStep);
      if (errs.length) console.log('reference errors:', errs.join(' | '));
      await page.close();
      return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, fromB64(v)]));
    })();
    const masks = Object.fromEntries(Object.entries(refs).map(([k, v]) => [k, edgeMask(v, crop[2], crop[3])]));
    console.log(`edge pixels: view ${masks.view.reduce((s, x) => s + x, 0)}, near ${masks.near.reduce((s, x) => s + x, 0)}, sun ${masks.sun.reduce((s, x) => s + x, 0)}`);

    const results = [];
    for (const s of servers) {
      for (const detail of details) {
        const { page, errs } = await open(s.url);
        const r = await page.evaluate(async (view, near, crop, level, laneRays, steps, moveSteps, sunFrames, sunStep, flickerFrames, sets, max, tpm) => {
          const b = window.__bench;
          b.setU('refineVisibility', level > 0 ? 1 : 0);
          b.setU('refineLevels', Math.max(level, 1));
          if (laneRays !== '') b.setU('fineLaneRays', parseInt(laneRays));
          for (const [k, v] of sets) b.setU(k, v);
          //the quality max, as QUALITY_SETTINGS of VirtualLightmap.ts
          if (max) {
            b.vl.sizeParam.setValue(5);
            b.vl.texelsPerPixel.setValue(Math.sqrt(1 / 8));
            b.vl.sampleCount.setValue(32);
            b.vl.referenceCellSize.setValue(2);
            b.vl.traceSamplesMax.setValue(4096);
            b.vl.accumulationMax.setValue(2048);
          }
          if (tpm !== '' && b.vl.texelsPerPixelMax) b.vl.texelsPerPixelMax.setValue(parseFloat(tpm));
          const out = { converge: [], cameraMove: [], flicker: 0 };
          b.look(view);
          b.vl.resetLighting();
          let done = 0;
          for (const f of steps) {
            out.converge.push(b.toB64(await b.runGrab(f - done, crop)));
            done = f;
          }
          b.look(near);
          done = 0;
          for (const f of moveSteps) {
            out.cameraMove.push(b.toB64(await b.runGrab(f - done, crop)));
            done = f;
          }
          //converged again at the view, then the sun turns
          b.look(view);
          await b.run(512);
          const angle = b.draw.dayCycle.sunAngleY.value;
          let last = null, flicker = 0;
          for (let f = 1; f <= sunFrames; f++) {
            b.draw.dayCycle.sunAngleY.setValue(angle + f * sunStep);
            const g = await b.runGrab(1, crop);
            if (f > sunFrames - flickerFrames) {
              if (last) { let d = 0; for (let i = 0; i < g.length; i++) d += Math.abs(g[i] - last[i]); flicker += d / g.length; }
              last = g;
            }
          }
          out.sun = b.toB64(last);
          out.flickerMean = flicker / (flickerFrames - 1);
          b.draw.dayCycle.sunAngleY.setValue(angle);
          //the cost while the sun moves
          b.go();
          b.draw.dayCycle.enabled.setValue(true);
          await b.wait(3000);
          const profiler = b.ic.renderer.profiler;
          const sums = {};
          let total = 0, frames = 0;
          const cb = (totalMs, labels, passMs) => { total += totalMs; frames++; labels.forEach((l, i) => sums[l] = (sums[l] ?? 0) + passMs[i]); };
          profiler.addFrameCallback(cb);
          await b.wait(5000);
          profiler.removeFrameCallback(cb);
          out.ms = total / frames;
          out.passes = Object.fromEntries(Object.entries(sums).map(([k, v]) => [k, v / frames]));
          out.tiles = await b.tiles();
          b.draw.dayCycle.enabled.setValue(false);
          return out;
        }, view, near, crop, DETAILS[detail], laneRays, steps, moveSteps, sunFrames, sunStep, flickerFrames, sets, flag('max'), option('tpm', ''));
        await page.close();
        const converge = r.converge.map(x => errors(fromB64(x), refs.view, masks.view));
        const cameraMove = r.cameraMove.map(x => errors(fromB64(x), refs.near, masks.near));
        const sunImg = fromB64(r.sun);
        const sun = errors(sunImg, refs.sun, masks.sun);
        //the noise, over the edges of the reference, against that of the reference
        sun.rough = roughness(sunImg, masks.sun, crop[2], crop[3]);
        sun.refRough = roughness(refs.sun, masks.sun, crop[2], crop[3]);
        const converged = fromB64(r.converge[r.converge.length - 1]);
        const convergedRough = roughness(converged, masks.view, crop[2], crop[3]);
        const refRough = roughness(refs.view, masks.view, crop[2], crop[3]);
        const res = { source: s.source, detail, sets, converge, convergedRough, cameraMove, sun, flicker: r.flickerMean, ms: r.ms, passes: r.passes, tiles: r.tiles, errs };
        results.push(res);
        const f = (e) => e.edge.toFixed(1).padStart(5);
        console.log(`${s.source} ${detail}${flag('max') ? ' max' : ''}${option('tpm', '') !== '' ? ' tpm ' + option('tpm', '') : ''}${laneRays !== '' ? ' laneRays ' + laneRays : ''}${sets.length ? ' ' + sets.map(x => x.join('=')).join(',') : ''}:`
          + `\n  converge (edge err at ${steps.join('/')} frames): ${converge.map(f).join(' ')}, roughness ${convergedRough.toFixed(2)} (reference ${refRough.toFixed(2)})`
          + `\n  camera move (at ${moveSteps.join('/')}): ${cameraMove.map(f).join(' ')}`
          + `\n  sun move: edge err ${sun.edge.toFixed(1)}, all ${sun.all.toFixed(2)}, roughness ${sun.rough.toFixed(2)} (reference ${sun.refRough.toFixed(2)}), flicker ${r.flickerMean.toFixed(3)}`
          + `\n  day cycle: ${r.ms.toFixed(2)} ms, tiles ${r.tiles}, passes ${Object.entries(r.passes).filter(([, v]) => v > .05).map(([k, v]) => `${k} ${v.toFixed(2)}`).join(', ')}`
          + (errs.length ? `\n  ERRORS ${errs.join(' | ')}` : ''));
      }
    }
    const file = path.join(outDir, `shadowBench-${Date.now()}.json`);
    fs.writeFileSync(file, JSON.stringify({ sources, details, laneRays, view: viewName, results }, null, 1));
    console.log('written', file);
  }
} finally {
  if (browser) await browser.close();
  for (const s of servers) await s.server.close();
  removeTrees();
}

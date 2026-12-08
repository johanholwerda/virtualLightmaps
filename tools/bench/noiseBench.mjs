// The noise of the indirect light of the virtual lightmap in dark places, in headless Chrome at 1920x1080 without TAA,
// in 1 source (`work` by default, see appBench.mjs).
//
//   node tools/bench/noiseBench.mjs [--source work] [--views arcade] [--configs base,base:accumulationMax=8192]
//     [--frames 1500] [--gtFrames 4000] [--exposure 6] [--shots full,indirect] [--chrome path] [--headful]
//
// A config is a label, optionally with uniforms of the update and the resolve after a colon: x:accumulationMax=8192;y=1,
// or params of VirtualLightmap with vl. in front.
// Per view: the groundTruth after --gtFrames frames, then per config the lightmap from a reset after --frames frames, the
// light still. Per config and draw mode a screenshot of the crop, and for the full view against the groundTruth:
// -noise: the rms of a band of the frequencies of (lightmap - groundTruth): a box blur of PIXEL_RADIUS px (against the
//  noise of the groundTruth) minus one of BLUR_RADIUS px. The albedo and the shading are in both, so this is mostly the
//  blotches of the texels
// -bias: the mean of the box blur of (lightmap - groundTruth), the low frequencies: darker or brighter than it
// Both in 1/255 of the mean of rgb, after the exposure and the tone map, as the screen shows it. Over the whole crop and
// over the roi of the view.
// And the paths traced in the frames, and the frame and the paths from which fewer than .5% of the cells trace, and how
// close the cells that want to trace came to traceCellsMax: over it, texels that converge take the place of new ones.
import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'vite';
import { repo, outDir, getArgs, getTree, removeTrees, launchChrome, safeName } from './shared.mjs';

const { option, flag } = getArgs();
const source = option('source', 'work');
const viewNames = option('views', 'arcade').split(',');
const configs = option('configs', 'base').split(',').map(c => {
  const [label, sets = ''] = c.split(':');
  const uniforms = sets.split(';').filter(Boolean).map(x => x.split('=')).map(([k, v]) => [k, parseFloat(v)]);
  return { label: c, uniforms };
});
const frames = parseInt(option('frames', '1500'));
const gtFrames = parseInt(option('gtFrames', '4000'));
const exposure = parseFloat(option('exposure', '6'));
const shots = option('shots', 'full,indirect,converging').split(',');
const BLUR_RADIUS = 12;
const PIXEL_RADIUS = 2;

const VIEWS = {
  //under the arcade along the south side, as in adaptiveBench.mjs
  //roi: the dark wall on the left, in the crop
  arcade: { pos: [9, 1.5, 4.6], target: [-6, 1.2, 4.2], crop: [0, 0, 1920, 1080], roi: [0, 0, 600, 1080] },
  //the start view of the app: the whole courtyard, roi the sunlit floor
  start: { pos: [10, 1.7, -.4], target: [-8, 3.5, -.4], crop: [0, 160, 1920, 920], roi: [0, 600, 1920, 320] },
};

const here = path.join(repo, 'tools/bench');
const mainFile = path.join(here, 'appBench.main.ts').replace(/\\/g, '/');
let server = null;
let browser = null;

const SETUP = `(() => {
  const b = window.__bench;
  b.wait = ms => new Promise(r => setTimeout(r, ms));
  b.draw = b.ic.irradianceCacheDraw;
  b.vl = b.draw.virtualLightmap;
  b.modeNames = Object.entries(b.draw.drawMode.options.selectOptions).sort((a, c) => a[1] - c[1]).map(e => e[0]);
  b.V3 = b.draw.camera.worldPosition.constructor;
  const ic = b.ic, update = ic.update.bind(ic);
  b.frames = 0; b.target = Infinity; b.paused = false; b.resolve = null;
  ic.update = (t) => {
    if (b.frames >= b.target) { b.paused = true; const r = b.resolve; b.resolve = null; r && r(); return; }
    b.frames++;
    update(t);
    if (b.frames == b.target && b.grabCrop) b.grabbed = b.grab(b.grabCrop);
  };
  b.run = (n) => new Promise(r => {
    b.target = b.frames + n; b.resolve = r;
    if (b.paused) { b.paused = false; requestAnimationFrame(t => ic.update(t)); }
  });
  b.runGrab = async (n, crop) => { b.grabCrop = crop; await b.run(n); b.grabCrop = null; return b.grabbed; };
  b.setU = (name, v) => { for (const s of [...b.vl.updateShaders, b.vl.resolveMaterial]) if (s.hasUniform(name)) s.setFloat(name, v); };
  b.apply = async (uniforms) => {
    for (const [k, v] of uniforms) {
      if (k.startsWith('vl.')) b.vl[k.slice(3)].setValue(v);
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
  //full is virtualLightmap in older sources
  b.mode = (name) => b.draw.drawMode.setValue(Math.max(b.modeNames.indexOf(name), name == 'full' ? b.modeNames.indexOf('virtualLightmap') : -1));
  b.cells = () => { const c = b.vl.cellSize; return Math.ceil(1920 / c) * Math.ceil(1080 / c); };
  b.traceCellsMax = () => Math.max(1, Math.floor(b.vl.traceSamplesMax.value * 1000 / b.vl.sampleCount.value));
  //after a frame: the cells that traced paths in it (see VirtualLightmap.update)
  //and the cells that won their bid, which select_main holds to traceCellsMax (of this frame and the one before)
  b.traced = async () => { const a = await b.ic.renderer.readBuffer(b.vl.traceArgsBuffer, Uint32Array); return { paths: Math.min(a[3], b.traceCellsMax()), wanted: Math.max(a[4], a[5]) }; };
  b.setExposure = (e) => { for (const m of [b.vl.exposureMaterial, b.draw.groundTruth.exposureMaterial]) m.setFloat('exposure', e); };
})()`;

const fromB64 = (s) => Float32Array.from(Buffer.from(s, 'base64'));

//box blur of radius r, separable, clamped at the borders
const blur = (img, w, h, r) => {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    let s = 0;
    for (let x = -r; x <= r; x++) s += img[y * w + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      tmp[y * w + x] = s / (2 * r + 1);
      s += img[y * w + Math.min(w - 1, x + r + 1)] - img[y * w + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let y = -r; y <= r; y++) s += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = s / (2 * r + 1);
      s += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
};

//over the rect [x, y, w, h] of the crop, or all of it. The difference is blurred by PIXEL_RADIUS first, which takes off
//the noise of the groundTruth, per pixel, but not the blotches of the texels, which are several pixels wide
const measure = (img, gt, w, h, rect = [0, 0, w, h]) => {
  const d = new Float32Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = img[i] - gt[i];
  const band = blur(d, w, h, PIXEL_RADIUS);
  const low = blur(d, w, h, BLUR_RADIUS);
  let noise = 0, bias = 0, n = 0;
  const [rx, ry, rw, rh] = rect;
  for (let y = ry; y < ry + rh; y++) {
    for (let x = rx; x < rx + rw; x++) {
      const i = y * w + x;
      noise += (band[i] - low[i]) ** 2;
      bias += low[i];
      n++;
    }
  }
  return { noise: Math.sqrt(noise / n), bias: bias / n };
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
  browser = await launchChrome(option, flag, [], { width: 1920, height: 1080 });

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
    await page.evaluate(async (exposure) => { const b = window.__bench; b.draw.taa.enabled.setValue(false); b.setExposure(exposure); b.mode('full'); await b.run(60); await b.wait(2000); }, exposure);
    return { page, errs };
  };

  const results = [];
  for (const viewName of viewNames) {
    const view = VIEWS[viewName];
    const [, , w, h] = view.crop;
    //from the groundTruth of an earlier run when there is one: a run of these frames takes minutes
    const gtFile = path.join(outDir, `noise-gt-${viewName}-${gtFrames}-e${exposure}.bin`);
    let gt;
    if (fs.existsSync(gtFile)) {
      gt = new Float32Array(fs.readFileSync(gtFile).buffer.slice(0));
    } else {
      const { page, errs } = await open();
      const b64 = await page.evaluate(async (view, gtFrames) => {
        const b = window.__bench;
        b.look(view);
        b.mode('groundTruth');
        await b.run(gtFrames - 1);
        return b.toB64(await b.runGrab(1, view.crop));
      }, view, gtFrames);
      gt = fromB64(b64);
      fs.writeFileSync(gtFile, Buffer.from(gt.buffer));
      await page.screenshot({ path: path.join(outDir, `noise-${viewName}-groundTruth.png`), clip: { x: view.crop[0], y: view.crop[1], width: w, height: h } });
      if (errs.length) console.log('groundTruth errors:', errs.join(' | '));
      await page.close();
    }
    console.log(`${viewName}: groundTruth after ${gtFrames} frames`);
    for (const config of configs) {
      const { page, errs } = await open();
      const b64 = await page.evaluate(async (view, uniforms, frames) => {
        const b = window.__bench;
        await b.apply(uniforms);
        b.look(view);
        b.vl.resetLighting();
        //frame by frame, for the cells that traced
        const cells = b.cells();
        let paths = 0, convergedFrame = 0, convergedPaths = 0, overBudget = 0, wantedMax = 0;
        for (let f = 1; f < frames; f++) {
          await b.run(1);
          const t = await b.traced();
          paths += t.paths * b.vl.sampleCount.value;
          if (!convergedFrame && f > 8 && t.paths < cells * .005) { convergedFrame = f; convergedPaths = paths; }
          wantedMax = Math.max(wantedMax, t.wanted / b.traceCellsMax());
          if (t.wanted > b.traceCellsMax()) overBudget++;
        }
        return { img: b.toB64(await b.runGrab(1, view.crop)), paths, convergedFrame, convergedPaths, overBudget, wantedMax };
      }, view, config.uniforms, frames);
      const img = fromB64(b64.img);
      const m = measure(img, gt, w, h);
      const r = view.roi ? measure(img, gt, w, h, view.roi) : m;
      for (const mode of shots) {
        await page.evaluate(async (mode) => { const b = window.__bench; b.mode(mode); await b.run(2); await b.wait(200); }, mode);
        await page.screenshot({ path: path.join(outDir, `noise-${viewName}-${safeName(config.label)}-${mode}.png`), clip: { x: view.crop[0], y: view.crop[1], width: w, height: h } });
      }
      await page.close();
      const mpaths = (n) => (n / 1e6).toFixed(0) + 'M';
      results.push({ view: viewName, config: config.label, ...m, roiNoise: r.noise, roiBias: r.bias, paths: b64.paths, convergedFrame: b64.convergedFrame, convergedPaths: b64.convergedPaths, errs });
      console.log(`  ${config.label.padEnd(40)} noise ${m.noise.toFixed(3)} bias ${m.bias.toFixed(2)}, roi noise ${r.noise.toFixed(3)} bias ${r.bias.toFixed(2)}, `
        + `paths ${mpaths(b64.paths)}, converged at ${b64.convergedFrame || '-'} frames, ${mpaths(b64.convergedPaths)} paths, `
        + `budget: most wanted ${(b64.wantedMax * 100).toFixed(0)}% of traceCellsMax, over it in ${b64.overBudget} frames${errs.length ? '  ERRORS ' + errs.join(' | ') : ''}`);
    }
  }
  const file = path.join(outDir, `noiseBench-${Date.now()}.json`);
  fs.writeFileSync(file, JSON.stringify({ frames, gtFrames, exposure, results }, null, 1));
  console.log('written', file);
} finally {
  if (browser) await browser.close();
  if (server) await server.close();
  removeTrees();
}

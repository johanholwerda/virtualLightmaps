// The app itself in headless Chrome at 1920x1080, for several sources (`work`, the working tree, or a git ref, which is
// checked out in a git worktree under tools/bench/out for the run). Each source gets a dev server of its own.
//
//   npm run bench:app -- [timing|modes|shots] [--sources HEAD,work] [--runs 4] [--seconds 8] [--frames 1000]
//     [--mode groundTruth] [--halfRes]
//     [--chrome path] [--headful]
//
// timing (default): the GPU time per frame (Profiler) of
//   lightmap: the virtualLightmap draw mode with the day cycle on, so the texels keep taking samples and the work stays
//     the same over the frames (without it they converge and the tracing stops)
//   groundTruth: the path tracer of the whole screen
//   The sources run in alternating order, --runs times. A difference of a few % needs several runs: a run of the same
//   source varies by about 3%
// modes: every draw mode for a short while, its GPU time per frame and the errors and warnings of the page. A smoke test
//   of the shaders that include a changed file, not a benchmark: the lightmap modes converge faster when they are faster
// shots: groundTruth (or the draw mode of --mode) after --frames frames, switched to at the same frame number, so 2
//   sources that trace the same hits give the same image. Saves the screenshots to tools/bench/out and compares them to the first source
import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'vite';
import { repo, outDir, getArgs, getTree, removeTrees, launchChrome, safeName } from './shared.mjs';

const { args, option, flag } = getArgs();
const command = ['timing', 'modes', 'shots'].includes(args[0]) ? args[0] : 'timing';
const sources = option('sources', 'HEAD,work').split(',');
const runs = parseInt(option('runs', '4'));
const seconds = parseFloat(option('seconds', '8'));
const frames = parseInt(option('frames', '1000'));
const shotMode = option('mode', 'groundTruth');
//modes: with the half resolution resolve of the virtual lightmap (its halfRes param, on at the medium quality)
const halfRes = flag('halfRes');

const here = path.join(repo, 'tools/bench');
const mainFile = path.join(here, 'appBench.main.ts').replace(/\\/g, '/');
const servers = [];
let browser = null;
try {
  for (const source of sources) {
    const root = getTree(source);
    const server = await createServer({
      root,
      configFile: false,
      logLevel: 'warn',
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

  //a page of the app once it is loaded, with its errors and warnings (but the missing favicon) in errors
  const open = async (url) => {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push('pageerror ' + e.message));
    page.on('console', m => {
      //Chrome reports WGSL and validation errors as warn
      if (['error', 'warn', 'warning'].includes(m.type()) && !m.text().includes('404') && !m.text().includes('powerPreference')) errors.push(`${m.type()} ${m.text().split(/\r?\n/)[0]}`);
    });
    await page.goto(url);
    await page.waitForFunction(() => window.__bench?.ready, { timeout: 120000, polling: 200 });
    return { page, errors };
  };
  //in the page: the mean GPU ms per frame over ms, the total and per pass
  const COLLECT = `async (ms) => {
    const profiler = window.__bench.ic.renderer.profiler;
    const sums = {};
    let total = 0, frames = 0;
    const cb = (totalMs, labels, passMs) => {
      total += totalMs; frames++;
      labels.forEach((l, i) => sums[l] = (sums[l] ?? 0) + passMs[i]);
    };
    profiler.addFrameCallback(cb);
    await new Promise(r => setTimeout(r, ms));
    profiler.removeFrameCallback(cb);
    const passes = {};
    for (const l in sums) passes[l] = sums[l] / frames;
    return { frames, total: total / frames, passes };
  }`;
  const setup = `window.__bench.collect = ${COLLECT};
    window.__bench.wait = ms => new Promise(r => setTimeout(r, ms));
    window.__bench.draw = window.__bench.ic.irradianceCacheDraw;
    //name: index, see ParamGroup.toSelectObject
    window.__bench.modeNames = Object.entries(window.__bench.draw.drawMode.options.selectOptions).sort((a, b) => a[1] - b[1]).map(e => e[0]);
    window.__bench.Profiler.setEnabled(true);`;
  const mean = a => a.reduce((s, x) => s + x, 0) / a.length;

  if (command == 'timing') {
    const all = sources.map(() => []);
    for (let r = 0; r < runs; r++) {
      for (let i = 0; i < sources.length; i++) {
        const idx = r % 2 ? sources.length - 1 - i : i;
        const { page, errors } = await open(servers[idx].url);
        const res = await page.evaluate(async (setup, seconds) => {
          eval(setup);
          const b = window.__bench;
          await b.wait(3000);
          b.draw.dayCycle.enabled.setValue(true);
          await b.wait(3000);
          const lightmap = await b.collect(seconds * 1000);
          b.draw.dayCycle.enabled.setValue(false);
          b.draw.drawMode.setValue(b.modeNames.indexOf('groundTruth'));
          await b.wait(3000);
          const groundTruth = await b.collect(seconds * 1000);
          return { lightmap, groundTruth };
        }, setup, seconds);
        await page.close();
        all[idx].push(res);
        //a pipeline that failed draws nothing, and times nothing
        if (!(res.lightmap.total > 0 && res.groundTruth.total > 0)) errors.push('no GPU time: nothing was drawn');
        const top = (m) => Object.entries(m.passes).sort((a, b) => b[1] - a[1])[0];
        console.log(`run ${r} ${sources[idx]}: lightmap ${res.lightmap.total.toFixed(2)}ms (${top(res.lightmap)[0]} ${top(res.lightmap)[1].toFixed(2)}),`
          + ` groundTruth ${res.groundTruth.total.toFixed(2)}ms${errors.length ? '  ERRORS ' + errors.join(' | ') : ''}`);
      }
    }
    console.log('\nmean GPU ms per frame'.padEnd(26) + 'lightmap'.padStart(12) + 'groundTruth'.padStart(14));
    const base = all[0];
    sources.forEach((source, i) => {
      const l = mean(all[i].map(x => x.lightmap.total)), g = mean(all[i].map(x => x.groundTruth.total));
      const lb = mean(base.map(x => x.lightmap.total)), gb = mean(base.map(x => x.groundTruth.total));
      console.log(source.padEnd(25) + `${l.toFixed(2)}`.padStart(12) + `${g.toFixed(2)}`.padStart(14) + `   x${(l / lb).toFixed(3)} x${(g / gb).toFixed(3)}`);
    });
    const file = path.join(outDir, `appBench-${Date.now()}.json`);
    fs.writeFileSync(file, JSON.stringify({ sources, runs: all }, null, 1));
    console.log('written', file);
  }

  if (command == 'modes') {
    const results = [];
    for (const s of servers) {
      const { page, errors } = await open(s.url);
      const res = await page.evaluate(async (setup, halfRes) => {
        eval(setup);
        const b = window.__bench;
        if (halfRes) b.draw.virtualLightmap.halfRes.setValue(true);
        const out = [];
        for (let mode = 0; mode < b.modeNames.length; mode++) {
          b.draw.drawMode.setValue(mode);
          await b.wait(1500);
          //the first frames of a mode can wait on its shaders
          let res = await b.collect(1500);
          for (let tries = 0; res.frames < 5 && tries < 5; tries++) res = await b.collect(2000);
          out.push({ name: b.modeNames[mode], ms: res.frames ? res.total : NaN });
        }
        return out;
      }, setup, halfRes);
      await page.close();
      results.push({ res, errors });
    }
    console.log('mode'.padEnd(28) + sources.map(s => s.padStart(14)).join(''));
    results[0].res.forEach((m, i) => {
      //NaN (null through evaluate): no frame was timed
      console.log(m.name.padEnd(28) + results.map(r => (r.res[i].ms == null ? '-' : r.res[i].ms.toFixed(2) + 'ms').padStart(14)).join('')
        + (results.length > 1 ? '   ' + results.slice(1).map(r => 'x' + (r.res[i].ms / m.ms).toFixed(3)).join(' ') : ''));
    });
    sources.forEach((s, i) => console.log(`${s}: ${results[i].errors.length ? results[i].errors.join(' | ') : 'no errors'}`));
  }

  if (command == 'shots') {
    const shots = [];
    for (const s of servers) {
      const { page, errors } = await open(s.url);
      await page.evaluate(async (setup, frames, shotMode) => {
        eval(setup);
        const b = window.__bench;
        //the frame loop of IrradianceCache.update, wrapped (it requests this.update): groundTruth from frame 400 on, so
        //every source has the same random numbers, and the loop stops after `frames` frames of it, so the canvas keeps
        //that frame for the screenshot
        const ic = b.ic, time = ic.renderer.time, update = ic.update.bind(ic);
        await new Promise(resolve => {
          ic.update = (t) => {
            if (time.frameNumber == 400) b.draw.drawMode.setValue(b.modeNames.indexOf(shotMode));
            if (time.frameNumber >= 400 + frames) return resolve();
            update(t);
          };
        });
        await b.wait(500);
      }, setup, frames, shotMode);
      const file = path.join(outDir, `shot-${safeName(shotMode)}-${safeName(s.source)}.png`);
      await page.screenshot({ path: file });
      await page.close();
      shots.push(file);
      console.log('shot', s.source, file, errors.length ? 'ERRORS ' + errors.join(' | ') : '');
    }
    //compared in the browser, below the fps counter of the top left
    const page = await browser.newPage();
    for (let i = 1; i < shots.length; i++) {
      const diff = await page.evaluate(async (a, b) => {
        const load = async (b64) => {
          const bitmap = await createImageBitmap(await (await fetch('data:image/png;base64,' + b64)).blob());
          const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
          const ctx = canvas.getContext('2d');
          ctx.drawImage(bitmap, 0, 0);
          return ctx.getImageData(0, 150, bitmap.width, bitmap.height - 150).data;
        };
        const da = await load(a), db = await load(b);
        let sum = 0, over2 = 0, max = 0, lumA = 0, lumB = 0;
        for (let p = 0; p < da.length; p += 4) {
          let m = 0;
          for (let c = 0; c < 3; c++) {
            const d = Math.abs(da[p + c] - db[p + c]);
            sum += d;
            m = Math.max(m, d);
            lumA += da[p + c];
            lumB += db[p + c];
          }
          if (m > 2) over2++;
          max = Math.max(max, m);
        }
        const values = da.length / 4 * 3;
        return { mean: sum / values, over2: over2 / (da.length / 4), max, lumA: lumA / values, lumB: lumB / values };
      }, fs.readFileSync(shots[0]).toString('base64'), fs.readFileSync(shots[i]).toString('base64'));
      console.log(`${sources[i]} against ${sources[0]}: mean difference ${diff.mean.toFixed(3)}/255, pixels off by more than 2: `
        + `${(diff.over2 * 100).toFixed(3)}%, largest ${diff.max}, mean ${diff.lumA.toFixed(2)} and ${diff.lumB.toFixed(2)}`);
    }
    await page.close();
  }
} finally {
  if (browser) await browser.close();
  for (const s of servers) await s.server.close();
  removeTrees();
}

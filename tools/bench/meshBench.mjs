// The ray tracer of the Sponza mesh on its own: LightmapMesh.ts and rayTraceScene.wgsl of every source, in headless
// Chrome (WebGPU, timestamp queries). The first source makes a fixed set of rays: panoramas from 8 points in Sponza,
// a bounce ray from every hit and a sun ray from the hits (the workload of updateVirtualLightmap). Every source traces
// the same rays: its hits are checked against the first (distance, triangle, model, transmission, sky) and the GPU time
// of each set is timed in shuffled rounds. RESULT lines: the median ms, and the median ratio to the first [min-max].
// Identical sources differ by about 1% in the median.
//
//   npm run bench:mesh -- [--sources HEAD,work] [--rounds 9] [--target 60] [--views 8] [--w 512] [--h 256]
//     [--define NAME,NAME] [--chrome path] [--headful]
//
// --define: #defines for the shader of every source (see DefineUtils), like the #define MESH_STACK_SHARED of the compute
// shaders that trace
//
// A source: `work` (the working tree), a git ref, or a folder with a LightmapMesh.ts and a rayTraceScene.wgsl (to try
// a change without a commit). The results go to tools/bench/out/meshBench-<time>.json
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { build } from 'esbuild';
import { repo, outDir, getArgs, getFiles, launchChrome } from './shared.mjs';

const { option, flag } = getArgs();
const sources = option('sources', 'HEAD,work').split(',');
const config = {
  variants: sources,
  rounds: parseInt(option('rounds', '9')),
  views: parseInt(option('views', '8')),
  w: parseInt(option('w', '512')),
  h: parseInt(option('h', '256')),
  targetMs: parseFloat(option('target', '60')),
  defines: option('define', '').split(',').filter(d => d),
};

const MESH = 'src/irradianceCache/scene/LightmapMesh.ts';
const SHADER = 'src/irradianceCache/includes/rayTraceScene.wgsl';
const here = path.join(repo, 'tools/bench');
const www = path.join(outDir, 'meshBench');
fs.mkdirSync(www, { recursive: true });
for (const [index, source] of sources.entries()) {
  const files = getFiles(source, [MESH, SHADER]);
  const imports = (file) => JSON.stringify(file.replace(/\\/g, '/'));
  await build({
    stdin: {
      // createSponza of Scene.ts: the materials that are left out, the albedos and the curtains
      contents: `
        import GLBGeometry from ${imports(path.join(repo, 'src/irradianceCache/scene/GLBGeometry.ts'))};
        import LightmapMesh from ${imports(files[MESH])};
        import wgslText from ${imports(files[SHADER])};
        import LogGL from 'webGPU-framework/renderer/core/LogGL';
        import DefineUtils from 'webGPU-framework/renderer/material/shaderUtils/DefineUtils';
        export const wgsl = wgslText;
        export const preprocess = (code, defines) => DefineUtils.preprocess(code, new Map(defines.map(d => [d, true])));
        const STONE = [.8, .8, .8];
        const COLORS = {14: [.1, .7, .15], 15: [.1, .25, .85], 16: [.85, .1, .08], 17: [.1, .25, .85], 18: [.85, .1, .08], 19: [.1, .7, .15]};
        const T = Math.sqrt(.5);
        const TRANSMISSION = {14: T, 15: T, 16: T, 17: T, 18: T, 19: T};
        export function buildMesh(glb) {
          LogGL.ENABLED = false;
          const geometry = new GLBGeometry(glb, m => m.alphaMode == 'MASK' || m.alphaMode == 'BLEND');
          const materialColors = geometry.materials.map((_, i) => {
            const c = COLORS[i] ?? STONE;
            return LightmapMesh.packColor(c[0], c[1], c[2], TRANSMISSION[i] ?? 0);
          });
          const colors = geometry.triangleMaterials.map(m => materialColors[m]);
          const t0 = performance.now();
          const mesh = new LightmapMesh(geometry.positions, geometry.normals, geometry.uvs, geometry.indices, colors);
          const buildMs = performance.now() - t0;
          return { data: mesh.data, order: mesh.order, buildMs, triangleCount: mesh.triangleCount, bvhDepth: mesh.bvhDepth, parts: mesh.partCount,
            nodes: mesh.nodeCount4 ?? mesh.nodeCount.length, stack: mesh.stackNeed,
            center: [mesh.sourceCenter.x, mesh.sourceCenter.y, mesh.sourceCenter.z], sourceScale: mesh.sourceScale,
            half: [mesh.halfExtents.x, mesh.halfExtents.y, mesh.halfExtents.z] };
        }
      `,
      resolveDir: repo,
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'browser',
    outfile: path.join(www, `bundle-${index}.js`),
    alias: { 'webGPU-framework': path.join(repo, 'src/lib') },
    loader: { '.wgsl': 'text' },
    logLevel: 'warning',
  });
}

const glbPath = path.join(repo, 'src/irradianceCache/data/sponza/sponza.glb');
const page = '<!doctype html><html><head><meta charset="utf-8"></head><body><script type="module" src="/page.js"></script></body></html>';
const server = http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  if (url == '/') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(page);
    return;
  }
  const file = url == '/scene.glb' ? glbPath : url == '/page.js' ? path.join(here, 'meshBench.page.js') : path.join(www, path.basename(url));
  if (!fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : 'application/octet-stream', 'cache-control': 'no-store' });
  fs.createReadStream(file).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));

const browser = await launchChrome(option, flag, ['--enable-webgpu-developer-features']);
try {
  const tab = await browser.newPage();
  tab.on('console', m => { if (!m.text().includes('powerPreference')) console.log(m.text()); });
  tab.on('pageerror', e => console.log('[pageerror]', e.message));
  await tab.goto(`http://127.0.0.1:${server.address().port}/`);
  const result = await tab.evaluate(async (c) => window.runBench(c), config);
  const file = path.join(outDir, `meshBench-${Date.now()}.json`);
  fs.writeFileSync(file, JSON.stringify(result, null, 1));
  console.log('written', file);
} finally {
  await browser.close();
  server.close();
}

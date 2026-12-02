// The page of meshBench.mjs: builds the mesh of every source, makes the rays with the first one and times them all.
// Runs in Chrome, see meshBench.mjs
const log = (...a) => console.log(a.join(' '));
const SCALE = 1.25;
const MAX_DIST = 1e10;

const PRELUDE = /* wgsl */`
struct Uniforms { modelCount: f32, bvhModelCount: f32, rayCount: u32, pad: u32 }
@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(0) @binding(1) var<storage, read> rays: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> results: array<vec4<f32>>;
@group(0) @binding(7) var<storage, read> sceneBuffer: array<Model>;
@group(0) @binding(10) var<storage, read> bvhBuffer: array<BVHNode>;
`;
// a source whose rayTraceScene.wgsl declares `var<private> meshStackMax: u32` and raises it to stackSize at the pushes
// of traceMesh gets the deepest stack of the rays reported
const kernelFor = (wgsl) => KERNEL.replace('/*STACK*/', wgsl.includes('meshStackMax') ? 'meshStackMax = 0u;' : '').replace('/*STACKOUT*/', wgsl.includes('meshStackMax') ? 'f32(meshStackMax)' : '0.');
const KERNEL = /* wgsl */`
@compute @workgroup_size(64)
fn trace_main(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(num_workgroups) nwg: vec3<u32>) {
  let i = gid.x + gid.y * nwg.x * 64u;
  if (i >= uniforms.rayCount) { return; }
  let a = rays[2u * i];
  let b = rays[2u * i + 1u];
  hitModelIndex = 0xffffffffu;
  hitTriangle = 0xffffffffu;
  /*STACK*/
  let hit = traceRay(a.xyz, b.xyz, a.w > .5);
  let sky = isSky(a.xyz + b.xyz * hit.distance);
  results[3u * i] = vec4(hit.distance, bitcast<f32>(hitTriangle), bitcast<f32>(hitModelIndex), select(0., 1., sky));
  results[3u * i + 1u] = vec4(hit.normal, 0.);
  results[3u * i + 2u] = vec4(hit.transmission, /*STACKOUT*/);
}
`;

//the triangle of the source mesh of a hit: a mesh with an order (an older LightmapMesh) hits the triangles in BVH order
const sourceTriangle = (m, t) => m.order ? m.order[t] : t;

function mulberry32(a) {
  return () => {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

// Model struct of rayTraceScene.wgsl, 44 floats: world, inverse, quaternion, color + type, scale + pad
function modelData(pos, scale, color, type) {
  const f = new Float32Array(44);
  f.set([scale[0], 0, 0, 0, 0, scale[1], 0, 0, 0, 0, scale[2], 0, pos[0], pos[1], pos[2], 1], 0);
  f.set([1 / scale[0], 0, 0, 0, 0, 1 / scale[1], 0, 0, 0, 0, 1 / scale[2], 0, -pos[0] / scale[0], -pos[1] / scale[1], -pos[2] / scale[2], 1], 16);
  f.set([0, 0, 0, 1], 32);
  f.set([color[0], color[1], color[2], type], 36);
  f.set([scale[0], scale[1], scale[2], 0], 40);
  return f;
}

window.runBench = async (c) => {
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  const info = adapter.info;
  log('adapter', info.vendor, info.architecture, info.description, 'features', [...adapter.features].join(','));
  const device = await adapter.requestDevice({
    requiredFeatures: ['timestamp-query'],
    requiredLimits: { maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize, maxBufferSize: adapter.limits.maxBufferSize },
  });
  device.lost.then(i => log('DEVICE LOST', i.message));
  device.onuncapturederror = e => log('GPU ERROR', e.error.message);

  const glb = await (await fetch('/scene.glb')).arrayBuffer();
  const variants = [];
  const mod_has_stack = {};
  for (const [index, name] of c.variants.entries()) {
    const mod = await import(`/bundle-${index}.js`);
    let m = mod.buildMesh(glb.slice(0));
    const firstMs = m.buildMs;
    m = mod.buildMesh(glb.slice(0));
    log(name, 'triangles', m.triangleCount, 'parts', m.parts ?? '-', 'nodes', m.nodes, 'stack worst case', m.stack ?? '-', 'binary depth', m.bvhDepth, 'build ms', firstMs.toFixed(0), m.buildMs.toFixed(0), 'bytes', m.data.byteLength);
    const meshBuffer = device.createBuffer({ size: m.data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(meshBuffer, 0, m.data);
    device.pushErrorScope('validation');
    const wgsl = mod.preprocess(mod.wgsl, c.defines);
    const module = device.createShaderModule({ code: PRELUDE + wgsl + kernelFor(wgsl) });
    const ci = await module.getCompilationInfo();
    for (const msg of ci.messages) if (msg.type == 'error') log(name, 'WGSL', msg.lineNum, msg.message);
    const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'trace_main', constants: { TRACK_HIT_MODEL: 1 } } });
    const err = await device.popErrorScope();
    if (err) throw new Error(name + ': ' + err.message);
    mod_has_stack[name] = wgsl.includes('meshStackMax');
    variants.push({ name, m, meshBuffer, pipeline, buildMs: m.buildMs, buildMsCold: firstMs });
  }

  // the scene of Scene.ts: Sponza, the sphere, the cylinder and the sky
  const base = variants[0].m;
  const center = base.center.map(x => x * SCALE);
  const s = base.sourceScale * SCALE;
  const bmin = center.map((x, i) => x - base.half[i] * s), bmax = center.map((x, i) => x + base.half[i] * s);
  log('world bounds', bmin.map(x => x.toFixed(2)).join(','), '..', bmax.map(x => x.toFixed(2)).join(','));
  const farthest = Math.hypot(Math.abs(center[0]) + base.half[0] * s, Math.abs(center[1]) + base.half[1] * s, Math.abs(center[2]) + base.half[2] * s);
  const skyRadius = farthest + .5;
  const sceneData = new Float32Array(44 * 4);
  sceneData.set(modelData(center, [s, s, s], [1, 1, 1], 3), 0);
  sceneData.set(modelData([-3, .6, -1.1], [.6, .6, .6], [.9, .1, .1], 0), 44);
  sceneData.set(modelData([3, 1, .3], [.4, 1, .4], [.1, .1, .9], 2), 88);
  sceneData.set(modelData([0, 0, 0], [skyRadius, skyRadius, skyRadius], [1, 2, 4], 0), 132);
  const sceneBuffer = device.createBuffer({ size: sceneData.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(sceneBuffer, 0, sceneData);
  const bvhBuffer = device.createBuffer({ size: 64, usage: GPUBufferUsage.STORAGE });

  const querySet = device.createQuerySet({ type: 'timestamp', count: 2 });
  const queryResolve = device.createBuffer({ size: 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
  const queryRead = device.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });

  // a ray set: its buffers and bind groups per variant
  const makeSet = (name, rays) => {
    const count = rays.length / 8;
    const rayBuffer = device.createBuffer({ size: rays.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(rayBuffer, 0, rays);
    const resultBuffer = device.createBuffer({ size: count * 48, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const uniform = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const u = new ArrayBuffer(16);
    new Float32Array(u, 0, 2).set([4, 0]);
    new Uint32Array(u, 8, 1)[0] = count;
    device.queue.writeBuffer(uniform, 0, u);
    const groups = Math.ceil(count / 64);
    const gx = Math.min(groups, 32768), gy = Math.ceil(groups / gx);
    const bindGroups = variants.map(v => device.createBindGroup({
      layout: v.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniform } },
        { binding: 1, resource: { buffer: rayBuffer } },
        { binding: 2, resource: { buffer: resultBuffer } },
        { binding: 7, resource: { buffer: sceneBuffer } },
        { binding: 10, resource: { buffer: bvhBuffer } },
        { binding: 16, resource: { buffer: v.meshBuffer } },
      ],
    }));
    return { name, count, rays, rayBuffer, resultBuffer, bindGroups, gx, gy, repeat: 1 };
  };

  // the GPU time of `repeat` dispatches of the set with variant vi, in ms
  const time = async (set, vi, repeat) => {
    const enc = device.createCommandEncoder();
    //untimed work first, so the clocks are up when the timed pass starts
    const warm = enc.beginComputePass();
    warm.setPipeline(variants[vi].pipeline);
    warm.setBindGroup(0, set.bindGroups[vi]);
    for (let r = 0; r < Math.ceil(repeat / 2); r++) warm.dispatchWorkgroups(set.gx, set.gy);
    warm.end();
    const pass = enc.beginComputePass({ timestampWrites: { querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } });
    pass.setPipeline(variants[vi].pipeline);
    pass.setBindGroup(0, set.bindGroups[vi]);
    for (let r = 0; r < repeat; r++) pass.dispatchWorkgroups(set.gx, set.gy);
    pass.end();
    enc.resolveQuerySet(querySet, 0, 2, queryResolve, 0);
    enc.copyBufferToBuffer(queryResolve, 0, queryRead, 0, 16);
    device.queue.submit([enc.finish()]);
    await queryRead.mapAsync(GPUMapMode.READ);
    const t = new BigUint64Array(queryRead.getMappedRange().slice(0));
    queryRead.unmap();
    return Number(t[1] - t[0]) / 1e6;
  };

  const readResults = async (set, vi) => {
    await time(set, vi, 1);
    const read = device.createBuffer({ size: set.count * 48, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const enc = device.createCommandEncoder();
    enc.copyBufferToBuffer(set.resultBuffer, 0, read, 0, set.count * 48);
    device.queue.submit([enc.finish()]);
    await read.mapAsync(GPUMapMode.READ);
    const data = read.getMappedRange().slice(0);
    read.unmap();
    read.destroy();
    return data;
  };

  // --- the rays. Panoramas from points in Sponza, in 8x8 tiles, traced with the first source. Then the workload of
  // updateVirtualLightmap: a bounce ray (cosine) from every hit (closest hit), and a sun ray from the hits of both (any hit)
  const rnd = mulberry32(12345);
  const fx = (f, i) => bmin[i] + (bmax[i] - bmin[i]) * f;
  const viewPoints = [
    [fx(.5, 0), 1.7, fx(.5, 2)], [fx(.2, 0), 1.7, fx(.5, 2)], [fx(.8, 0), 1.7, fx(.45, 2)],
    [fx(.5, 0), 1.7, fx(.15, 2)], [fx(.3, 0), 1.7, fx(.85, 2)],
    [fx(.5, 0), 6.5, fx(.15, 2)], [fx(.7, 0), 6.5, fx(.85, 2)], [fx(.4, 0), 12, fx(.5, 2)],
  ].slice(0, c.views);
  const W = c.w, H = c.h;
  const primary = new Float32Array(viewPoints.length * W * H * 8);
  let k = 0;
  for (const p of viewPoints) {
    for (let ty = 0; ty < H; ty += 8) for (let tx = 0; tx < W; tx += 8) for (let y = ty; y < ty + 8; y++) for (let x = tx; x < tx + 8; x++) {
      const phi = (x + rnd()) / W * Math.PI * 2, theta = (y + rnd()) / H * Math.PI;
      primary.set([p[0], p[1], p[2], 0, Math.sin(theta) * Math.cos(phi), Math.cos(theta), Math.sin(theta) * Math.sin(phi), 0], k);
      k += 8;
    }
  }
  const primarySet = makeSet('primary', primary);
  const pres = new Float32Array(await readResults(primarySet, 0));

  const sun = [.35, 1, .12];
  const sl = Math.hypot(...sun);
  const sunDir = sun.map(x => x / sl);
  const sunRay = (out, p, n) => {
    // in the cone of the sun, radius .0047
    const a = rnd() * Math.PI * 2, r = Math.sqrt(rnd()) * .0047;
    let d = [sunDir[0] + Math.cos(a) * r, sunDir[1], sunDir[2] + Math.sin(a) * r];
    const l = Math.hypot(...d); d = d.map(x => x / l);
    out.push(p[0] + n[0] * 2e-3, p[1] + n[1] * 2e-3, p[2] + n[2] * 2e-3, 1, d[0], d[1], d[2], 0);
  };
  const bounceRay = (out, p, n) => {
    // cosine around n
    const a = rnd() * Math.PI * 2, r2 = rnd(), r = Math.sqrt(r2);
    const t = Math.abs(n[0]) > .9 ? [0, 1, 0] : [1, 0, 0];
    let u = [n[1] * t[2] - n[2] * t[1], n[2] * t[0] - n[0] * t[2], n[0] * t[1] - n[1] * t[0]];
    const ul = Math.hypot(...u); u = u.map(x => x / ul);
    const v = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
    const z = Math.sqrt(1 - r2), cx = Math.cos(a) * r, cy = Math.sin(a) * r;
    const d = [0, 1, 2].map(i => u[i] * cx + v[i] * cy + n[i] * z);
    out.push(p[0] + n[0] * 2e-3, p[1] + n[1] * 2e-3, p[2] + n[2] * 2e-3, 0, d[0], d[1], d[2], 0);
  };
  const hitsOf = (set, res) => {
    const hits = [];
    let sky = 0, tinted = 0;
    for (let i = 0; i < set.count; i++) {
      if (res[i * 12 + 3] > .5) { sky++; continue; }
      const ro = set.rays.subarray(i * 8, i * 8 + 3), rd = set.rays.subarray(i * 8 + 4, i * 8 + 7);
      const d = res[i * 12];
      let n = [res[i * 12 + 4], res[i * 12 + 5], res[i * 12 + 6]];
      if (n[0] * rd[0] + n[1] * rd[1] + n[2] * rd[2] > 0) n = n.map(x => -x);
      if (res[i * 12 + 8] < 1 || res[i * 12 + 9] < 1 || res[i * 12 + 10] < 1) tinted++;
      hits.push([[ro[0] + rd[0] * d, ro[1] + rd[1] * d, ro[2] + rd[2] * d], n]);
    }
    log(set.name, 'rays', set.count, 'sky', (sky / set.count * 100).toFixed(1) + '%', 'through curtain', (tinted / set.count * 100).toFixed(2) + '%');
    return hits;
  };
  const primaryHits = hitsOf(primarySet, pres);
  const bounce = [], shadow = [];
  for (const [p, n] of primaryHits) { bounceRay(bounce, p, n); sunRay(shadow, p, n); }
  const bounceSet = makeSet('bounce', new Float32Array(bounce));
  const bres = new Float32Array(await readResults(bounceSet, 0));
  const bounceHits = hitsOf(bounceSet, bres);
  for (const [p, n] of bounceHits) sunRay(shadow, p, n);
  const shadowSet = makeSet('shadow', new Float32Array(shadow));
  const sres = new Float32Array(await readResults(shadowSet, 0));
  {
    let lit = 0, tinted = 0;
    for (let i = 0; i < shadowSet.count; i++) {
      if (sres[i * 12 + 3] > .5) lit++;
      if (sres[i * 12 + 3] > .5 && sres[i * 12 + 8] < 1) tinted++;
    }
    log('shadow rays', shadowSet.count, 'reach sky', (lit / shadowSet.count * 100).toFixed(1) + '%', 'through curtain', (tinted / shadowSet.count * 100).toFixed(2) + '%');
  }
  const sets = [primarySet, bounceSet, shadowSet];

  // --- correctness against the first variant
  const baseResults = { primary: pres, bounce: bres, shadow: sres };
  const checks = {};
  for (let vi = 1; vi < variants.length; vi++) {
    const v = variants[vi];
    checks[v.name] = {};
    for (const set of sets) {
      const a = baseResults[set.name], b = new Float32Array(await readResults(set, vi));
      const au = new Uint32Array(a.buffer), bu = new Uint32Array(b.buffer);
      let dist = 0, tri = 0, model = 0, trans = 0, sky = 0;
      for (let i = 0; i < set.count; i++) {
        const o = i * 12;
        const isShadow = set.rays[i * 8 + 3] > .5;
        if ((a[o + 3] > .5) != (b[o + 3] > .5)) sky++;
        //a stopped shadow ray brings no light, its tint is unused (it depends on the order the passes are found in)
        if ((!isShadow || a[o + 3] > .5) && Math.max(Math.abs(a[o + 8] - b[o + 8]), Math.abs(a[o + 9] - b[o + 9]), Math.abs(a[o + 10] - b[o + 10])) > 1e-3) trans++;
        if (isShadow) continue;
        if (Math.abs(a[o] - b[o]) > 1e-4 * Math.max(1, a[o])) dist++;
        if (au[o + 2] != bu[o + 2]) model++;
        else if (au[o + 2] == 0 && sourceTriangle(base, au[o + 1]) != sourceTriangle(v.m, bu[o + 1])) tri++;
      }
      if (mod_has_stack[v.name]) {
        const hist = {};
        let max = 0;
        for (let i = 0; i < set.count; i++) { const d = b[i * 12 + 11]; hist[d] = (hist[d] ?? 0) + 1; max = Math.max(max, d); }
        const over = (k) => Object.entries(hist).filter(([d]) => +d > k).reduce((s, [, c]) => s + c, 0);
        log(v.name, set.name, 'deepest stack', max, 'rays over 12', over(12), 'over 14', over(14), 'over 16', over(16));
      }
      checks[v.name][set.name] = { dist, tri, model, trans, sky, of: set.count };
      log(v.name, set.name, 'mismatch: dist', dist, 'tri', tri, 'model', model, 'trans', trans, 'sky', sky, 'of', set.count);
    }
  }

  // --- timing: repeat so a measurement takes about targetMs, rounds interleaved in a shuffled order
  const warmStart = performance.now();
  while (performance.now() - warmStart < 3000) await time(bounceSet, 0, 4);
  for (const set of sets) {
    await time(set, 0, 4);
    const t = await time(set, 0, 4) / 4;
    set.repeat = Math.min(100, Math.max(1, Math.round(c.targetMs / t)));
    log(set.name, 'single dispatch ms', t.toFixed(3), 'Mrays/s', (set.count / t / 1e3).toFixed(0), 'repeat', set.repeat);
  }
  const times = {};
  for (const v of variants) times[v.name] = { primary: [], bounce: [], shadow: [] };
  for (let r = 0; r < c.rounds; r++) {
    const ordered = variants.map((_, i) => i).sort(() => rnd() - .5);
    for (const vi of ordered) for (const set of sets) {
      times[variants[vi].name][set.name].push(await time(set, vi, set.repeat) / set.repeat);
    }
  }
  const median = a => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
  const summary = {};
  for (const v of variants) {
    summary[v.name] = { buildMs: v.buildMs, buildMsCold: v.buildMsCold, nodes: v.m.nodes, depth: v.m.bvhDepth, bytes: v.m.data.byteLength };
    for (const set of sets) {
      const ratios = times[v.name][set.name].map((t, i) => t / times[variants[0].name][set.name][i]);
      const rs = [...ratios].sort((x, y) => x - y);
      summary[v.name][set.name] = { ms: median(times[v.name][set.name]), ratio: median(ratios), ratioMin: rs[0], ratioMax: rs[rs.length - 1] };
    }
    const s = summary[v.name];
    log('RESULT', v.name.padEnd(14), ['primary', 'bounce', 'shadow'].map(n => `${n} ${s[n].ms.toFixed(3)}ms x${s[n].ratio.toFixed(3)} [${s[n].ratioMin.toFixed(3)}-${s[n].ratioMax.toFixed(3)}]`).join('  '), 'build', s.buildMs.toFixed(0) + 'ms');
  }
  return { config: c, adapter: info.description, summary, checks, times };
};

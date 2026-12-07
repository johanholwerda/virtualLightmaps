Task: make `refineLevels` 3 of the virtual lightmap usable, by giving the finest visibility texels more samples per
frame (multi-pixel sampling). Work in a new branch off `sponza` (currently at a1e3872). Don't commit until I ask.

## Context

Repo: C:\projects\2026\virtualLightmap (WebGPU, TypeScript + WGSL, Sponza scene). Read ReadMe.md first, then
src/irradianceCache/virtualLightmap/: VirtualLightmap.ts, updateVirtualLightmap.wgsl, resolveVirtualLightmap.wgsl,
virtualLightmap.wgsl, and includes/pathTrace.wgsl. The comments in the code are detailed and explain the why; keep
writing comments in the same style.

How the lightmap works now, as far as this task goes:
- The screen is split into cells (~2.8x2.8 px at 1080p on "high"). Each frame a cell picks 1 random pixel
  (getCellPoint). Its texels (getCellTexels) are `indirectLevelOffset` (1) levels coarser than `texelsPerPixel`
  (0.25), so ~8x8 px. Those hold the indirect light (paths) and the sun visibility, each with its own count.
- Visibility is 1 word per texel in texelExtraBuffer: rgb 8/8/8 unorm, a 7-bit sample count, and a "varied" bit (set
  when a sample is >= .25 from the mean, see addVisibilitySample). Added lock-free with a compare exchange.
- Refinement: when one of the 4 texels the resolve interpolates at the cell's point varied (isCellVaried), claim_main
  inserts the tiles of the `refineLevels` levels below (getFineTexels) and the cell bids on the finest one
  (getFinestTexel, VISIBILITY_FINE flag in traceCells). Cells that don't refine still add their samples to fine
  texels whose tiles exist. The resolve reads visibility `refineLevels` below the texel level (getVisibilityLevel) and
  falls back to the texel level where fine texels have no samples.
- Passes: claim_main (bids), select_main (winners; cells that only won visibility go to a second list),
  trace_main (paths + visibility, traceLanes threads per cell, each lane 1 sun ray), visibility_main (sun rays only).
  Only 1 cell per texel per frame wins a bid.
- While the light changes, the history of a fine texel is capped by getRefinedDirect (a quarter per level).

## The problem

At refineLevels 3 the finest texels are ~1x1 px. A fine texel only gets a sample when a cell happens to pick a pixel
in it, about 1 frame in 8, and directAccumulationMax is 64 samples, so ~500 frames to converge. While the sun moves,
getRefinedDirect leaves it 1 sample of history: very noisy edges. refineLevels 2 (default, ~2x2 px) works well.

## Suggested approach (open to better ideas, discuss trade-offs before big changes)

A refined cell samples several pixels per frame instead of 1: each lane of the cell takes its own pixel in the cell
(hashed from cell, frame and lane), traces its sun ray(s) there, and adds the result to that pixel's finest texel (and
the levels in between) with addVisibilitySample, without a bid. Shadow rays are cheap compared with the paths.
Things to think through:
- which lane writes which texel; several lanes can hit the same fine texel (the compare exchange handles races)
- the random numbers / blue noise per texel (getTexelSeed, getVisibilitySampleNumber, sampleNumber)
- claim stamps (stampClaim) and drag resets (resetStaleTexel) for texels that got samples without a bid
- the history while the light changes (getRefinedDirect, getCountMax) now that the sample rate differs
- the cost in trace_main / visibility_main (a refined cell traces more rays), and traceSamplesMax
- the resolve: getVisibilityLevel / getPixelVisibility / fallback with 3 fine levels; the fineVisibility view

## How to test

- `npm run typecheck`
- `npm run bench:app -- modes --sources work`: every draw mode in headless Chrome, reports shader errors
- `npm run bench:app -- timing --sources sponza,work --runs 3`: GPU time with the day cycle on (per-pass times are in
  the JSON it writes to tools/bench/out)
- `npm run bench:app -- shots --mode <drawMode> --sources sponza,work`
- For custom checks, write puppeteer scripts like tools/bench/appBench.mjs (it exposes window.__bench: set the draw
  mode via draw.drawMode, uniforms via s.setFloat on virtualLightmap.updateShaders and resolveMaterial, reset with
  virtualLightmap.resetLighting(), camera via draw.camera.lookAt). Useful draw modes: sunVisibility, direct,
  fineVisibility (cyan = fine texels, orange = per-pixel shadow rays), converging, holes, groundTruth.
- Look at the shadows of the sphere (~(-3, .6, -1.1)) and the cylinder (~(3, 1, .3)) on the floor up close, converged,
  after a camera move without reset, and while the sun turns (dayCycle.sunAngleY). Compare refineLevels 2 vs 3, and
  against groundTruth. Report convergence speed, noise while moving, tile count (traceArgs[6]) and GPU time.

## Gotchas

- Shell: Git Bash on Windows; no Python. The update shader is at the limit of 10 storage buffers, and a storage
  binding is limited by the adapter (requested in Renderer.ts).
- Recent bug to not reintroduce: fine texels must cover the whole bilinear footprint of an edge (isCellVaried),
  else light "bites" into shadow edges, especially after a camera move.

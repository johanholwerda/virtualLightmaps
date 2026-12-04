# Shadow detail in the virtual lightmap

How the virtual lightmap gets sharp sun shadows while keeping the expensive indirect light coarse.
This describes the code as of commit `a1e3872` on branch `sponza`.
The code is in `src/irradianceCache/virtualLightmap/`:

- `virtualLightmap.wgsl`: the shared packing and the helpers.
- `updateVirtualLightmap.wgsl`: the claim, select, trace and visibility passes.
- `resolveVirtualLightmap.wgsl`: the per-pixel resolve.
- `VirtualLightmap.ts`: the parameters.

## The idea in short

1. **Store the sun as visibility, not as light.** A texel holds the fraction of the sun disc it can see, as rgb
   transmission (the curtains tint it). It holds no cosine and no sun color. The resolve multiplies by the sun
   color and by the cosine of each pixel's *shading* normal, so normal maps show per pixel at any texel size.
2. **Give the visibility its own count and history.** It converges in far fewer samples than the indirect light,
   and it can follow a moving sun more closely.
3. **Share coarse texels where the shadow doesn't change.** Indirect light and visibility live in the same texels,
   `indirectLevelOffset` (1) level coarser than the pixel's level. Across a fully lit or fully shadowed area that
   is enough.
4. **Refine only at shadow edges.** When a texel's visibility samples disagree, it gets a *varied* bit. Cells near
   such a texel insert tiles `refineLevels` (2) levels finer, and they sample the visibility there. The edge gets
   4x the resolution of the indirect light per side, and nothing else pays for it.
5. **Optionally trace per pixel at the edges.** With `pixelShadowRays`, pixels near a varied texel trace their own
   shadow rays in the resolve. TAA cleans up the noise.

At the `high` quality preset (`texelsPerPixel` = 0.25), a texel at the pixel's level is about 4x4 px. That gives
these sizes:

| texels | level | size on screen | holds |
|---|---|---|---|
| cell texels | pixel level + `indirectLevelOffset` | ~8x8 px | indirect light, plus visibility where it doesn't vary |
| fine texels | cell level − 1 (= pixel level) … cell level − `refineLevels` | ~4x4 px … ~2x2 px | visibility only, only near shadow edges |

The pixel's own level never holds cell texels. It only gets tiles as the first fine level, near shadow edges.

## 1. Storage: one word per texel

The visibility is the first word of the texel in `texelExtraBuffer`, at `getTexelExtraIndex`. With
`DIRECTIONAL_LIGHTMAP`, the word after it is the gradient of the indirect light. `packVisibility` /
`unpackVisibility` in `virtualLightmap.wgsl` lay the word out like this:

```
bits  0..23   rgb visibility, 8-bit unorm per channel
bits 24..30   sample count (7 bits, so at most VISIBILITY_COUNT_MAX = 127)
bit  31       VISIBILITY_VARIED: the samples disagreed, so a shadow edge is here
```

- **A single word** means a sample is added with a compare-exchange loop (`addVisibilitySample`,
  `VISIBILITY_TRIES` = 16). It needs no lock like the indirect `addTexelSample` does. If every try fails, the
  sample is dropped.
- **Dithered rounding.** A running average whose step is under half a unit would get stuck if it were rounded to
  the nearest value. A texel that is almost fully lit would then never reach 1. The dither is one value per texel
  per frame, shared by all three channels: separate dithers per channel turned grey penumbras into colored
  speckles.
- **Count of its own.** A texel can get visibility samples from cells of other levels (the fine texels below),
  so it can't share the indirect count. `directAccumulationMax` (64, at most 127) samples counts as converged.
  One sample is the mean of `traceLanes` sun rays from one point (`getSeededSunVisibility` in `pathTrace.wgsl`).
- Feed texels (the ray-hit cache) don't use this word. They store the combined light.

## 2. Which texels a cell uses

`getCellTexels` (in `updateVirtualLightmap.wgsl`) finds or inserts the cell's texel at
`floor(getLevel) + indirectLevelOffset`, plus `ancestorLevels` coarser levels above it. They hold:

- the indirect light (paths), and
- the visibility, wherever that doesn't vary.

Cells no longer allocate tiles at the pixel's own level. When they did, those tiles held only visibility that was
the same as the coarser texel above them, and they were most of the tiles (4x the count of the level above). The
pixel level now only gets tiles as the first fine level near shadow edges (section 4).

## 3. The varied bit: finding shadow edges

`addVisibilitySample` sets and clears `VISIBILITY_VARIED`:

- **Set** when a new sample differs from the texel's current mean by `VISIBILITY_VARIED_STEP` (0.25) or more in
  any channel. At a hard edge, single samples are 0 or 1 while the mean is in between. In a penumbra wider than
  the texel, samples stay close to the mean, so they don't trigger the bit.
- **Cleared** when the mean is all lit or all shadowed again, within `VISIBILITY_UNIFORM` (1.5/255) of 0 or 1. That
  means the edge has moved on.

An earlier version tested "mean is not 0 and not 1". That also refined the shadow behind the curtains, which is a
uniform grey across a texel and needs no detail. The step test, which compares each sample against the running
mean, skips it.

## 4. Refinement: fine texels at the edges

`claim_main` decides per cell, every frame.

### `isCellVaried`: test the bilinear footprint, not just the texel

A cell refines when **any of the 4 texels** that the resolve would interpolate at its point (at the cell level)
has the varied bit. Testing only the cell's own texel left a gap: a pixel just inside a shadow, in a texel that was
fully shadowed, had no fine texels. It fell back to the coarse level and picked up the grey of the varied texel
next to it. The result was bites of light along the outline of the fine tiles (fixed in `a1e3872`, at about 6% more
tiles in Sponza). `isPixelVaried` in the resolve uses the same footprint.

The varied bit is only ever read at the cell level. Fine texels collect the bit when samples are added, but nothing
reads it there, so refinement never recurses. A cell refines `refineLevels` levels at once, or not at all.

### `getFineTexels`: insert the levels, bid on the finest

- **Varied cell** (`insert = true`): it calls `findOrInsert` on the tiles of **every** level from cell level − 1
  down to cell level − `refineLevels`. That fills the levels in between, which the resolve's gather and
  `combine` use as priors. The cell then bids on the **finest** texel (`getFinestTexel`), and `claim_main` marks
  that bid in `traceCells` with the top bit (`VISIBILITY_FINE`). If the lightmap is full there, the cell falls back
  to bidding on its own texel.
- **Non-varied cell** (`insert = false`): it calls `find` only. If fine tiles already exist (another cell nearby
  refined), this cell's samples go into them too, so a fine tile has no holes and follows the light. `find`
  doesn't call `markUsed`, though.

**Lifetime.** Only `findOrInsert` marks a tile as used. So fine tiles are kept alive only by cells that are near a
varied texel. Once the shadow edge moves away, they go stale and are evicted like any tile that is out of view.
There is no separate pool or eviction for them.

### Samples flow coarse to fine

`addVisibilitySamples` adds one visibility sample to the following texels, in this order:

1. The cell's coarsest ancestor down to the cell texel.
2. Then each fine texel, from coarse to fine.

Each texel's stored value becomes the **prior** of the next. A texel with no samples starts from its parent as
at most `getVisibilitySeed()` samples (`seedCount / sampleCount`, at least 1), instead of from one noisy sample.

## 5. Who traces what: claim, select, trace

The update has 4 passes (see the comment above `claim_main`). A cell places two bids in `claimBuffer`, one for
the visibility (`CLAIM_VISIBILITY`) and one for the indirect light (`CLAIM_INDIRECT`). Both bids use the same
random key.

- If the cell doesn't refine, both bids are on **the same texel**, so the same cell wins both when it bids on
  both. It traces its sun rays together with its paths in `trace_main`.
- `select_main` puts cells that won only the visibility bid (`visibilityWon && !won`) into a second list.
  `visibility_main` traces those cells: sun rays only, so no thread in a workgroup waits on another thread's paths.
  A cell ends up there when:
  - it refined: it still bids on its coarse indirect texel, and another cell can win that one;
  - its texel's indirect light is already converged, so it placed no indirect bid;
  - it won the indirect bid but was dropped by the `traceCellsMax` random cut.
- A texel that already holds `directAccumulationMax` samples gets no visibility bid, unless the light is changing
  (see below). A converged shadow costs nothing.

Each sample traces `traceLanes` sun rays to random points on the sun disc (`sunRadius`). The rays are seeded per
texel (`getTexelSeed`, `getVisibilitySampleNumber`), so each texel walks its own low-discrepancy sequence.

## 6. Changing light, dragging and refresh

- **Separate history.** While the sun moves, `getCountMax` caps the visibility at `directChangeFrames` (8) frames
  of samples. The indirect light uses `changeFrames` (30). Shadows follow the sun closely with a little penumbra
  noise, and the bounce light stays smooth. With a single history, shadows either trailed copies of themselves or
  the bounce light was noisy.
- **Cap before adding.** `addVisibilitySample` limits the count to `countMax − 1` *before* it adds the sample.
  Otherwise the first sample after the light starts to move weighs only 1/64 against a converged texel, and moving
  shadows start late.
- **Fine texels get a quarter per level.** `getRefinedDirect` gives the finest fine texel the cell-level budget
  divided by 4<sup>`refineLevels`</sup> (at least 1). While the light is changing, `getLevelCountMax` then scales
  it up 4x for each coarser level (otherwise it returns the budget unchanged). Every level then holds the same number of *frames* of light. Computing the budget from the fine texel's
  own level instead doubled the frames the coarser texel held, and the shadow trailed where it was refined.
- **Dragging a model.** `resetStaleTexel` lowers the visibility count (`capVisibility`) of the cell texels and of
  any fine texels in the dragged model's influence. That includes its sun shadow, however far away.
- **Refresh after the light stops.** `refresh_main` reduces the visibility count to
  `directAccumulationMax * refreshFraction` on the *first* refresh only. The second refresh passes 255, which leaves
  the visibility alone: its short history means it lags very little.

## 7. Resolve: reading the shadow per pixel

`fs_main` in `resolveVirtualLightmap.wgsl` does the following:

1. `indirectLevel = getIndirectLevel(levelF)` is the cell texel level.
   `visibilityLevel = getVisibilityLevel(levelF)` is `indirectLevel − refineLevels` when `refineVisibility` is on.
2. It gathers the visibility at `visibilityLevel` with the usual machinery (`getLevelLighting` → `gather` /
   `combine`), using `directAccumulationMax` and `visibilityAncestorWeight` (4) instead of the indirect
   parameters. A gather weighs texels by their count, so missing fine texels simply drop out. `combine` leans on
   the next coarser level while counts are low.
3. If nothing was found at the fine levels (`w == 0`), it gathers again at `indirectLevel`. Most pixels, away from
   shadow edges, end up here.
4. The indirect and visibility gathers share the same noise, so with `stochasticLevels` they pick the finer or
   coarser level together.
5. The sun is `getSunLighting(ns, visibility)`, which is `directionalColor * directionalBrightness *
   max(dot(ns, L), 0) * visibility`, with the shading normal `ns`. It is mixed with the indirect light by
   `directionalProbability`, as the path tracer's `combineLighting` does. Where there is no visibility yet, 0.5 is
   used.

Because the cosine and the sun color are applied here, the stored visibility doesn't depend on the sun's color or
brightness. Only a change in sun direction or occluders invalidates it. The indirect texels hold bounced sunlight,
so they still depend on both.

## 8. Per-pixel shadow rays (`pixelShadowRays`, off by default)

If `isPixelVaried` finds a varied texel in the pixel's bilinear footprint at `indirectLevel`, `getPixelShadow`
traces `pixelShadowSamples` (4) shadow rays to the sun disc that frame. Their result replaces the lightmap
visibility. Shadow edges then become per-pixel and follow a moving sun immediately, and TAA averages the penumbra
noise.

Cost measured in `a5a0a6f` (Sponza, 1080p, converged): the resolve took 0.36 ms without the rays, 1.84 ms with 4
rays and 0.77 ms with 1 ray. With 1 ray, penumbras stay speckled after TAA.

## 9. Bounce lookups

`getCachedLighting` handles a path that ends on a surface. It reads that surface's texel at the **indirect level**
(the cell texels), never the fine ones. It combines the indirect light with `getSunLighting(n, visibility)` using
the *hit* normal, since rays don't see normal maps. Coarse visibility is fine for bounce light.

## 10. Parameters

Shared (`virtualLightmapShared` group):

| param | default | range | effect |
|---|---|---|---|
| `indirectLevelOffset` | 1 | 0–2 | how many levels the cell texels are coarser than the pixel level |
| `directAccumulationMax` | 64 | 4–127 | visibility samples at which a texel counts as converged |
| `refineVisibility` | on | | enables fine texels at shadow edges |
| `refineLevels` | 2 | 1–3 | how many levels below the cell texels to refine. 3 gives ~1 px texels at high, which converge slowly |

Update (`virtualLightmapUpdate` group):

| param | default | range | effect |
|---|---|---|---|
| `directChangeFrames` | 8 | 1–120 | frames of visibility history while the light changes (capped at `changeFrames`) |

Resolve (`virtualLightmapResolve` group):

| param | default | range | effect |
|---|---|---|---|
| `visibilityAncestorWeight` | 4 | 0–64 | how much a low-count visibility texel leans on its parent |
| `pixelShadowRays` | off | | per-pixel shadow rays where the footprint varied |
| `pixelShadowSamples` | 4 | 1–8 | rays per pixel per frame for the above |

Constants:

- `VISIBILITY_VARIED_STEP` (0.25): sets the varied bit.
- `VISIBILITY_UNIFORM` (1.5/255): clears it.
- `VISIBILITY_TRIES` (16): compare-exchange retries.
- `REFINE_LEVELS_MAX` (3).

## 11. Debug views

These are picked with the draw mode (`VirtualLightmapView`):

- **SUN_VISIBILITY**: the resolved visibility. White is lit; grey (0.5) means no samples yet.
- **DIRECT** / **INDIRECT**: the scene lit only by the sun or only by the bounce light.
- **FINE_VISIBILITY**: cyan where the pixel's visibility comes from a fine texel, orange where it traces its own
  shadow rays.
- **HOLES**: red where no texel covers the pixel, magenta where there is no visibility.
- **CONVERGING**: yellow where the pixel's visibility texel (the finest one with samples) or its indirect texel is
  still taking samples.

## Measured impact (from the commit messages)

These are snapshots in Sponza at 1080p in Chrome, so expect them to drift.

- `8276534`: indirect light one level coarser than the visibility. GPU time per frame with the day cycle went from
  19.7 to 13.8 ms (0.70x). Contact shading in corners got slightly softer.
- `f6101fb`: first refinement to 2x. 9.5% more tiles, contact shadows closer to ground truth, same frame time.
- `28f711f`: shared texels plus `refineLevels` = 2. 18041 tiles instead of 24761, and 0.94x the frame time with
  the day cycle on.
- `a1e3872`: footprint-based `isCellVaried`. 19150 tiles instead of 18065, and the bites along the edges are gone.

## How this differs from the 2026-12-03 proposal

`docs/direct-vs-indirect-resolution.txt` suggested a separate sparse pool of fine direct blocks, with a pointer
word per tile. The implementation doesn't use that. Fine visibility texels are ordinary tiles at finer levels of
the **same** hash map, found by `(face, level, tile)`, and evicted by the same rule as other tiles. The coarse texel
plays the role the proposal gave to the "ancestor": a uniform texel stops refinement, so no extra structure was
needed. The proposal's dilation concern is handled by the footprint test in `isCellVaried`.

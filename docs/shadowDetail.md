# Shadow detail in the virtual lightmap

How the virtual lightmap gets sharp sun shadows while keeping the expensive indirect light coarse.
This describes the code as of commit `ac41b99` on branch `sponza`.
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
   such a texel insert tiles up to `refineLevels` levels finer, and they sample the visibility there. The
   `shadowDetail` dropdown picks how many: `2x`, `4x` (default) or `8x` the resolution of the indirect light per
   side. Nothing else pays for it.
5. **Sample the fine texels from several pixels per cell.** A cell samples 1 pixel per frame, which leaves texels of
   about a pixel (`8x`) with a sample only every few frames. So each thread (lane) of a refined cell also traces
   `fineLaneRays` sun rays at a pixel of its own in the cell, for the fine texels there.
6. **Never finer than the screen.** `texelsPerPixelMax` (1) caps the fine texels at that many per screen pixel, as
   in MapWorld's sun detail. Finer texels would only take tiles and spread the samples thinner.
7. **Optionally trace per pixel at the edges.** With `pixelShadowRays`, pixels near a varied texel trace their own
   shadow rays in the resolve. TAA cleans up the noise.

At the `high` quality preset (`texelsPerPixel` = 0.25), a texel at the pixel's level is about 4x4 px. That gives
these sizes:

| texels | level | size on screen | holds |
|---|---|---|---|
| cell texels | pixel level + `indirectLevelOffset` | ~8x8 px | indirect light, plus visibility where it doesn't vary |
| fine texels | cell level − 1 (= pixel level) … cell level − refine levels | ~4x4 px (`2x`) … ~2x2 px (`4x`) … ~1x1 px (`8x`) | visibility only, only near shadow edges |

The level of a point is fractional and the texels are at the level rounded down, so a texel is between these sizes
and half of them. The pixel's own level never holds cell texels. It only gets tiles as the first fine level, near
shadow edges.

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
  speckles. It is a golden ratio step per frame from a random start per texel, not white noise. Every write rounds,
  and with white noise the rounding errors of many small writes add up like a random walk. The lane samples
  (section 5) make 8 times the writes, each a small step, which with white noise gave the fine texels about 1.5%
  noise in the penumbras. With the golden ratio steps the errors of successive frames cancel out.
- **Count of its own.** A texel can get visibility samples from cells of other levels (the fine texels below),
  so it can't share the indirect count. `directAccumulationMax` (64, at most 127) samples counts as converged.
  One sample is the mean of `traceLanes` (8) sun rays from one point (`getSeededSunVisibility` in
  `pathTrace.wgsl`).
- **Weighted samples.** `addVisibilitySample` takes a `weight`: 1 for the sample of a cell, `fineLaneRays /
  traceLanes` for a lane sample, its rays as a part of the rays of a cell sample. The count is a whole number, so a
  weight below 1 adds 1 to it with that chance (a hash of the texel, the frame and the thread). On average the count
  goes up by the weight, and stays in samples of `traceLanes` rays, as `directAccumulationMax` and the resolve take
  it. When a 1-ray lane sample counted as a full sample, a fine texel converged with an eighth of the rays and the
  resolve stopped leaning on the coarser level after a few frames.
- Feed texels (the ray-hit cache) don't use this word. They store the combined light.

## 2. Which texels a cell uses

`getCellTexels` (in `updateVirtualLightmap.wgsl`) finds or inserts the cell's texel at
`floor(getLevel) + indirectLevelOffset`, plus `ancestorLevels` coarser levels above it. They hold:

- the indirect light (paths), and
- the visibility, wherever that doesn't vary.

It also sets the number of fine levels of the point (`cellRefineLevels`, see section 4) for the functions that
follow it.

Cells no longer allocate tiles at the pixel's own level. When they did, those tiles held only visibility that was
the same as the coarser texel above them, and they were most of the tiles (4x the count of the level above). The
pixel level now only gets tiles as the first fine level near shadow edges (section 4).

## 3. The varied bit: finding shadow edges

`addVisibilitySample` sets and clears `VISIBILITY_VARIED`:

- **Set** when a new sample differs from the texel's current mean by `VISIBILITY_VARIED_STEP` (0.25) or more in
  any channel. At a hard edge, single samples are 0 or 1 while the mean is in between. In a penumbra wider than
  the texel, samples stay close to the mean, so they don't trigger the bit. Only samples of weight 1 (the samples of
  the cells) can set it: a lane sample of 1 or a few rays is 0 or 1 in any penumbra.
- **Cleared** when the mean is all lit or all shadowed again, within `VISIBILITY_UNIFORM` (1.5/255) of 0 or 1. That
  means the edge has moved on.

An earlier version tested "mean is not 0 and not 1". That also refined the shadow behind the curtains, which is a
uniform grey across a texel and needs no detail. The step test, which compares each sample against the running
mean, skips it.

## 4. Refinement: fine texels at the edges

`claim_main` decides per cell, every frame.

### How many fine levels: `getRefineShift` and `getPointRefineLevels`

The fine texels go `refineLevels` levels below the cell texels at most. `texelsPerPixelMax` can lower that:
`getRefineShift` is a fractional number of levels, as `SunDetail.getShift` in MapWorld:

```
shift = clamp(indirectLevelOffset + log2(texelsPerPixelMax / texelsPerPixel), 0, refineLevels)
```

`texelsPerPixelMax` is in texels per pixel of the real screen: `VirtualLightmap.getTexelsPerPixelMax` scales the
param by the screen height over the reference height of 1080. A 4K screen shows finer texels, so the cap is
looser there.

`getPointRefineLevels` gives the fine levels of a point at the fractional level `levelF`: from the cell level
(`floor(levelF) + indirectLevelOffset`) down to `floor(levelF + indirectLevelOffset − shift)`, at most
`refineLevels`. The resolve reads the visibility at `levelF + indirectLevelOffset − shift` and blends the 2 levels
around it (section 8), so it reads the levels the update fills.

At `high` the cap is 3 levels, so `8x` is not capped. At `max` (`texelsPerPixel` 0.35) and 1080p it is 2.5
levels: `8x` gave texels of 0.35 to 0.7 px there, 2 to 8 per pixel, which the screen can't show. Capped, `8x` at
`max` is between `4x` and `8x` by the distance, with fewer tiles and less error (section 12).

### `isCellVaried`: test the bilinear footprint, not just the texel

A cell refines when **any of the 4 texels** that the resolve would interpolate at its point (at the cell level)
has the varied bit. Testing only the cell's own texel left a gap: a pixel just inside a shadow, in a texel that was
fully shadowed, had no fine texels. It fell back to the coarse level and picked up the grey of the varied texel
next to it. The result was bites of light along the outline of the fine tiles (fixed in `a1e3872`, at about 6% more
tiles in Sponza). `isPixelVaried` in the resolve uses the same footprint.

The varied bit is only ever read at the cell level. Fine texels collect the bit when samples are added, but nothing
reads it there, so refinement never recurses. A cell refines all its fine levels at once, or not at all.

### `getFineTexels`: insert the levels, bid on the finest

- **Varied cell** (`insert = true`): it calls `findOrInsert` on the tiles of **every** fine level of the point,
  from cell level − 1 down to the finest. That fills the levels in between, which the resolve's gather and
  `combine` use as priors. The cell then bids on the **finest** texel (`getFinestTexel`), and `claim_main` marks
  that bid in `traceCells` with the top bit (`VISIBILITY_FINE`). If the lightmap is full there, the cell falls back
  to bidding on its own texel.
- **Non-varied cell** (`insert = false`): it calls `find` only. If fine tiles already exist (another cell nearby
  refined), this cell's samples go into them too, so a fine tile has no holes and follows the light. `find`
  doesn't call `markUsed`, though. Such a cell bids on its own texel, so its fine texels only get a sample when it
  wins that bid, and they get no lane samples (see the limitation in section 13).

**Lifetime.** Only `findOrInsert` marks a tile as used. So fine tiles are kept alive only by cells that are near a
varied texel. Once the shadow edge moves away, they go stale and are evicted like any tile that is out of view.
There is no separate pool or eviction for them. Their texels are cleared after a change of the sun they missed
(`resetStaleFine`, see section 7).

### Samples flow coarse to fine

`addVisibilitySamples` adds one visibility sample to the following texels, in this order:

1. The cell's coarsest ancestor down to the cell texel.
2. Then each fine texel, from coarse to fine.

Each texel's stored value becomes the **prior** of the next. A texel with no samples starts from its parent as
at most `getVisibilitySeed()` samples (`seedCount / sampleCount`, at least 1), instead of from one noisy sample.

## 5. Lane samples: several pixels per refined cell

A cell samples 1 random pixel per frame. At `8x` the finest texels are about a pixel and a cell at `high` is about
3x3 pixels, so a finest texel got a sample in about 1 frame of 9: some 500 frames to converge, and while the sun
moved it held 1 sample of up to 9 frames ago, so the edges flickered.

So every lane (thread) of a refined cell that won the bid of its finest texel also takes a pixel of the cell of its
own, and traces `fineLaneRays` sun rays there, for the fine texels of that pixel, without a bid:

- **The pixels** (`getLanePixel`) are spread over the cell: steps of the pixel count over the lanes, in rows from a
  random pixel per cell and frame. With more pixels than lanes every lane has a pixel of its own. With fewer (a
  cell of 2x2 pixels at `max`, 8 lanes) lanes share a pixel and take different rays.
- **The texels** (`getLaneTexels`): the fine texels of that pixel, at its own surface and level, found and never
  inserted. Not the cell texels, which get the samples of all the finest texels below them already. Nothing when the
  finest texel is converged and the light doesn't change, as a cell doesn't bid on it then. The count limits are
  those of the lane's own pixel (`getCountMax` of its point): at the edge of a model the pixels of a cell are on
  surfaces at other distances, whose texels get samples at other rates.
- **The rays** (`getLaneDirection`) walk a sequence of points on the sun per pixel: `getBlueNoise` with the pixel
  as the seed and dimension 2 (the cell samples use dimension 1), numbered by the frame. A pixel gets a lane sample
  about every frame, so the frame walks its sequence without gaps, and neighbouring pixels start far apart in it.
  Numbering by the texel's count, as the cell samples do, repeated rays: the count goes up by 1 per
  `traceLanes / fineLaneRays` lane samples only.
- **Weighted** by their rays (section 1), added from coarse to fine with the visibility of the pixel's cell texel as
  the prior (`addLaneSample`).
- **Only in `visibility_main`** (section 6). The lane samples need a second call site of the shadow rays and the
  lookups of the lane texels. In `trace_main` that made every path-tracing thread pay for them, even where no cell
  refines. `visibility_main` traces the sun ray of the cell and the lane rays in 1 loop, so 1 call site.
- **Drag resets and stamps**: the lanes reset stale texels as `claim_main` does for the fine texels of its pixel,
  and stamp the frame they were sampled in (section 7).

`fineLaneRays` is set by `shadowDetail`: 2 at `2x` and `4x`, 4 at `8x` (`SHADOW_DETAIL_LANE_RAYS`). At `4x`, 2 rays
are as good as 4 for half the rays. At `8x` the finest texels are a quarter of the size, so they get a quarter of
the lane samples, and 4 rays have about a third less error while the sun turns.

## 6. Who traces what: claim, select, trace

The update has 4 passes (see the comment above `claim_main`). A cell places two bids in `claimBuffer`, one for
the visibility (`CLAIM_VISIBILITY`) and one for the indirect light (`CLAIM_INDIRECT`). Both bids use the same
random key.

- If the cell doesn't refine, both bids are on **the same texel**, so the same cell wins both when it bids on
  both. It traces its sun rays together with its paths in `trace_main`.
- `select_main` puts cells into a second list that `visibility_main` traces: sun rays only, so no thread in a
  workgroup waits on another thread's paths. A cell goes there when it won the visibility bid and:
  - it refined (its visibility texel has `VISIBILITY_FINE`), whatever else it won: it has lane samples;
  - its texel's indirect light is already converged, so it placed no indirect bid;
  - it won the indirect bid but was dropped by the `traceCellsMax` random cut.
- A texel that already holds `directAccumulationMax` samples gets no visibility bid, unless the light is changing
  (see below). A converged shadow costs nothing.

Each cell sample traces `traceLanes` sun rays to random points on the sun disc (`sunRadius`). The rays are seeded
per texel (`getTexelSeed`, `getVisibilitySampleNumber`), so each texel walks its own low-discrepancy sequence.

## 7. Changing light, dragging and refresh

- **Separate history.** While the sun moves, `getCountMax` caps the visibility at `directChangeFrames` (4) frames
  of samples. The indirect light uses `changeFrames` (30). Shadows follow the sun closely with a little penumbra
  noise, and the bounce light stays smooth. With a single history, shadows either trailed copies of themselves or
  the bounce light was noisy.
- **Cap before adding.** `addVisibilitySample` limits the count to `countMax − weight` *before* it adds the
  sample. Otherwise the first sample after the light starts to move weighs only 1/64 against a converged texel, and
  moving shadows start late.
- **History from the sample rate.** `getDirectSamples` gives the samples held in `directChangeFrames` frames, from
  the rate at which the texels get samples (`getTexelRate`: the chance per frame that a cell picks a pixel in the
  texel, at most 1):
  - the finest fine texel: the frames times its rate, times `getLaneFactor` (1 + `fineLaneRays`) for the lane
    samples, at least 1. `getLevelCountMax` scales it up 4x for each coarser fine level. It is the same whether
    the cell itself refines or not, so all the cells that add to a fine texel hold it to the same samples
    (`CountMax.fineDirect`).
  - the texel of a refined cell: the samples of the winners of the finest texels below it, 4x per level, without
    the lanes (`CountMax.direct`). That of a cell that doesn't refine: at most 1 per frame
    (`getChangingSamples`).

  Before, the finest texel got a quarter per level of the samples of the cell texel, at least 1. But those texels
  get more than 1 sample per frame, so the finest held about 2 frames at `4x`. At `8x` it held 1 sample while it got
  one in 1 of 9 frames. `directChangeFrames` went from 8 to 4 with this change, so `4x` lags no more than it did.
- **Dragging a model.** `resetStaleTexel` lowers the visibility count (`capVisibility`) of the cell texels and of
  any fine texels in the dragged model's influence. That includes its sun shadow, however far away. Whether a texel
  was sampled since the drag is the frame of its claim. A fine texel gets that frame when a sample is added to it
  (`stampFine`), by a cell or by a lane, not when a cell bids: a cell that doesn't refine bids on its own texel, and
  only the winner adds to its fine texels.
- **Stale fine texels after the light stops.** Fine tiles are not aged by `markUsed` (see Lifetime), and below a
  converged cell texel their texels get no samples. So the fine tiles of where the shadow edges were before a change
  of the sun kept the old shadows. That includes the ones that come back in view when the camera returns or moves to
  another distance: the fine levels of one view are the cell levels of a closer one. Their samples were all the resolve
  read, so they showed as blocks of old light or shadow until they were evicted. Once the light stops, `resetStaleFine`
  clears any fine texel of the pixel of a cell or of a lane that was last sampled more than `directChangeFrames` frames
  of the change before its end (the frame of its claim). The resolve then shows the coarser visibility there until
  refined cells fill it again. Not while the light changes: there the fine texels of non-refined cells get a sample only
  every tens of frames by design. Cleared, they showed the coarser level in between, with 6% more error at `8x` and
  more flicker.
- **Refresh after the light stops.** `refresh_main` reduces the visibility count to
  `directAccumulationMax * refreshFraction` on the *first* refresh only. The second refresh passes 255, which leaves
  the visibility alone: its short history means it lags very little.

## 8. Resolve: reading the shadow per pixel

`fs_main` in `resolveVirtualLightmap.wgsl` does the following:

1. `indirectLevel = getIndirectLevel(levelF)` is the cell texel level.
   `visibilityLevel = getVisibilityLevel(levelF)` is `indirectLevel − getRefineShift()` when `refineVisibility` is
   on: the same shift as the update (section 4), so the gather blends the levels the update fills.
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

## 9. Per-pixel shadow rays (`pixelShadowRays`, off by default)

If `isPixelVaried` finds a varied texel in the pixel's bilinear footprint at `indirectLevel`, `getPixelShadow`
traces `pixelShadowSamples` (4) shadow rays to the sun disc that frame. Their result replaces the lightmap
visibility. Shadow edges then become per-pixel and follow a moving sun immediately, and TAA averages the penumbra
noise.

Cost measured in `a5a0a6f` (Sponza, 1080p, converged): the resolve took 0.36 ms without the rays, 1.84 ms with 4
rays and 0.77 ms with 1 ray. With 1 ray, penumbras stay speckled after TAA.

A `pixelShadowRays` uniform of 2, which the param doesn't set, traces every pixel: the reference that
`tools/bench/shadowBench.mjs` compares the lightmap against (section 12).

## 10. Bounce lookups

`getCachedLighting` handles a path that ends on a surface. It reads that surface's texel at the **indirect level**
(the cell texels), never the fine ones. It combines the indirect light with `getSunLighting(n, visibility)` using
the *hit* normal, since rays don't see normal maps. Coarse visibility is fine for bounce light.

## 11. Parameters

In the `virtualLightmap` group, next to `quality`:

| param | default | options | effect |
|---|---|---|---|
| `shadowDetail` | `4x` | `off`, `2x`, `4x`, `8x` | sets `refineVisibility`, `refineLevels` (1, 2, 3) and `fineLaneRays` (2, 2, 4) |

Shared (`virtualLightmapShared` group):

| param | default | range | effect |
|---|---|---|---|
| `indirectLevelOffset` | 1 | 0–2 | how many levels the cell texels are coarser than the pixel level |
| `directAccumulationMax` | 64 | 4–127 | visibility samples at which a texel counts as converged |
| `refineVisibility` | on | | enables fine texels at shadow edges. Set by `shadowDetail` |
| `refineLevels` | 2 | 1–3 | how many levels below the cell texels to refine at most. Set by `shadowDetail` |
| `texelsPerPixelMax` | 1 | 0.25–4 | the fine texels per screen pixel at most, along a side (section 4) |

Update (`virtualLightmapUpdate` group):

| param | default | range | effect |
|---|---|---|---|
| `directChangeFrames` | 4 | 1–120 | frames of visibility history while the light changes (capped at `changeFrames`) |
| `fineLaneRays` | 2 | 0–8 | sun rays per lane of a refined cell at a pixel of its own (section 5). 0: no lane samples. Set by `shadowDetail` |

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
- `SHADOW_DETAIL_LANE_RAYS` (0, 2, 2, 4) in `VirtualLightmap.ts`: the `fineLaneRays` of each `shadowDetail`.

## 12. Debug views and measuring

These are picked with the draw mode (`VirtualLightmapView`):

- **SUN_VISIBILITY**: the resolved visibility. White is lit; grey (0.5) means no samples yet.
- **DIRECT** / **INDIRECT**: the scene lit only by the sun or only by the bounce light.
- **FINE_VISIBILITY**: cyan where the pixel's visibility comes from a fine texel, orange where it traces its own
  shadow rays.
- **HOLES**: red where no texel covers the pixel, magenta where there is no visibility.
- **CONVERGING**: yellow where the pixel's visibility texel (the finest one with samples) or its indirect texel is
  still taking samples.

`tools/bench/shadowBench.mjs` measures the shadow detail in headless Chrome at 1920x1080, without TAA, against a
per-pixel reference (every pixel traces 8 rays, averaged over 256 frames):

- `quality`: the error at the edges after a reset (8 to 1024 frames), after the camera moves closer, and while the
  sun turns, with how rough it is. `--details`, `--laneRays`, `--set name=value`, `--max` (the quality max) and
  `--tpm` (`texelsPerPixelMax`) pick the settings, `--view` the camera.
- `cost`: the GPU time of settings in turns, in 1 page, with the day cycle on.
- `shots`: screenshots of the sun visibility after 64 frames, converged, and while the sun turns.
- `look`: screenshots of the views.

## Measured impact (from the commit messages)

These are snapshots in Sponza at 1080p in Chrome, so expect them to drift.

- `8276534`: indirect light one level coarser than the visibility. GPU time per frame with the day cycle went from
  19.7 to 13.8 ms (0.70x). Contact shading in corners got slightly softer.
- `f6101fb`: first refinement to 2x. 9.5% more tiles, contact shadows closer to ground truth, same frame time.
- `28f711f`: shared texels plus `refineLevels` = 2. 18041 tiles instead of 24761, and 0.94x the frame time with
  the day cycle on.
- `a1e3872`: footprint-based `isCellVaried`. 19150 tiles instead of 18065, and the bites along the edges are gone.
- `ac41b99`: `shadowDetail`, lane samples and `texelsPerPixelMax`. The error of the visibility at the edges of the
  sphere's shadow against per-pixel rays (in 1/255, `high`):

  | | after 64 frames | converged | while the sun turns |
  |---|---|---|---|
  | `4x` before | 3.4 | 3.0 | 13.3 |
  | `4x` | 3.3 | 3.3 | 11.8 |
  | `8x` before | 4.0 (converged after ~500 frames) | 2.7 | 33.3 |
  | `8x` | 3.0 | 2.8 | 13.2 |

  At `max` and 1080p, `8x` with the `texelsPerPixelMax` cap against without: 2.9 against 3.1 after 64 frames,
  13.8 against 15.4 while the sun turns, 45.5k tiles against 55.9k. Once converged the lane samples cost nothing.
  While the sun moves, about 0.1 ms per lane ray in `visibility_main`: +0.45 ms at `4x` in the day-cycle benchmark,
  up to about 0.9 ms with 4 rays where many edges are in view.

## 13. Known limitation: wide soft penumbras while the sun moves

Whether a texel is varied is decided by the noise of its samples, so in a wide soft penumbra (the shadow of the wall
on the floor of the courtyard) some cells refine and the ones next to them don't. The fine texels under the refined
cells get lane samples every frame. The ones under the other cells only get a sample when that cell wins the bid of
its own texel, so while the sun moves they lag and show as blotches between the fresh ones. Converged, or with the
sun still, they are fine. Tried and dropped:

- every cell inside an existing fine tile refines: fixes it, but costs 3 to 4 ms while the sun moves;
- emptying or capping fine texels that weren't sampled for a while: the texels around the edges turn grainy.

An edge test that tells a hard edge from a soft penumbra (and leaves the soft one unrefined) would fix it.

## How this differs from the 2026-12-03 proposal

`docs/direct-vs-indirect-resolution.txt` suggested a separate sparse pool of fine direct blocks, with a pointer
word per tile. The implementation doesn't use that. Fine visibility texels are ordinary tiles at finer levels of
the **same** hash map, found by `(face, level, tile)`, and evicted by the same rule as other tiles. The coarse texel
plays the role the proposal gave to the "ancestor": a uniform texel stops refinement, so no extra structure was
needed. The proposal's dilation concern is handled by the footprint test in `isCellVaried`.

MapWorld's sun detail (`SunDetail.ts` there) does keep a hash table of its own, of 4x4-texel tiles, with a count of
rays per texel. Here the fine texels share the tiles and the word format of the cell texels, so the lane samples
weigh their rays into the same sample count instead.

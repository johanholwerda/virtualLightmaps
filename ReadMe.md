# virtual dynamic lightmap

**[Live demo](https://johanholwerda.github.io/virtualLightmaps/)** (needs a browser with WebGPU). Quality is set to high by default. Set to medium or low for better performance.

Irradiance cache by storing a virtual lightmap that is accessed by a hash map. The quality seems to be higher than that of other irradiance cache methods. This is useful when pre-baked lightmaps would take too much memory or when the lightmap needs to be updated because of a change in scene geometry or lighting, or when a high lightmap resolution is needed when a surface is seen from up close. It has a LOD / mipmap structure so surfaces close by have more resolution than surfaces far away. The lightmap size and resolution in this example are set in a way that the lightmap cannot hold the whole scene so moving the camera around will continuously create and evict lightmap tiles. A larger scene would not bring the lighting quality down. The scene is continuously pathtraced while lightmap tiles are not converged. 

![Colonnade with colored walls bleeding light](docs/images/colonnade.webp)

![Courtyard with sunlight and colored boxes](docs/images/courtyard.webp)

![Helmet model on the floor in sun and shadow](docs/images/helmet.webp)

![Lightmap tiles](docs/images/tiles.webp)

How it works:

- The screen is split up in cells (4x4 pixels at 1080p, scaled with the resolution so the work doesn't grow with it).
- Each cell gets a random pixel in the cell, a different one every frame.
- From the surface under that pixel a hash is made of: the face of the model it is on (6 per primitive, a UV chart for a mesh), the texel level (texels sized so there are about `texelsPerPixel` texels per screen pixel, so coarser at a distance and at grazing angles) and the 8x8 texel tile of that face and level the pixel falls in.
- The hash is looked up in a hash map with linear probing. A tile that isn't there yet is inserted in an empty slot, or takes the slot of a tile that was unused for `evictFrames` frames. The slot is also where the texels of the tile are in the lightmap, so 1 lookup gives the whole tile. Only the tiles that are seen get a place, at the resolution they are seen at.
- The tiles of the 2 coarser levels above it are found or inserted too.
- The texels of a cell are `indirectLevelOffset` (1) levels coarser than `texelsPerPixel`: they hold the indirect light, which changes slower over a surface than the shadows, and the visibility of the sun, each with its own count. Every cell bids a random number on its texel for both, and only the highest bid of a texel traces this frame (the claim, select and trace passes). A texel that holds `accumulationMax` paths (`directAccumulationMax` samples of visibility) is converged and takes no more, so the cost follows the texels that are still converging, not the screen.
- Where the samples of the visibility of a texel varied (a shadow edge: a sample far from the mean of the ones before it), its cells add the tiles of the `refineLevels` (2) levels below and bid on the finest instead: the shadows get 4 times the resolution of the indirect light along a side where they change (`refineVisibility`). A uniform shadow through the curtains doesn't vary, so it isn't refined. Once the shadow moved on the tiles are no longer used and make place like ones out of view.
- The `shadowDetail` dropdown sets those levels: `off`, `2x`, `4x` (default) or `8x` the resolution of the indirect light. At `8x` the finest texels are about a pixel, and a cell picks a pixel in one only every few frames: so every thread (lane) of a refined cell also traces `fineLaneRays` sun rays (2, 4 at `8x`) at a pixel of the cell of its own, for the fine texels there, weighed by their rays. The fine texels converge in tens of frames instead of hundreds, and follow a moving sun, for about .1 ms per ray in Sponza at 1080p while the sun moves (and nothing once converged): .1 to .5 ms at `4x` (by how many shadow edges are in view), up to about .9 ms with 4 rays. The fine texels are never finer than `texelsPerPixelMax` (1) per screen pixel, as in MapWorld: at the quality max and 1080p `8x` is between `4x` and `8x` by the distance, finer would only take tiles and spread the samples thinner. How it all works: [docs/shadowDetail.md](docs/shadowDetail.md).
- The winner of an indirect texel traces `sampleCount` paths from its pixel, and the shadow rays to the sun when it won the visibility too. A cell that only won the visibility (refined, or its indirect light is converged) traces its shadow rays in a pass of its own. A path ends at its first hit, in the lighting the lightmap has there: the lightmap is its own radiance cache, so the bounces build up over the frames. That is the texel at the level the camera sees that point at, not a coarser one, as a coarse texel holds the light of the parts the camera saw, which can be the other side of a wall. Where a shadow edge goes through that texel the path traces the sun at the hit itself instead of taking the texel's average. If no tile is found at the hit point then it is created.
- The result goes into the running average of the texel and of its coarser texels. A new texel starts from the lighting of the coarser one instead of from its first noisy sample.
- With `adaptive` (off) the paths go to the coarsest of those levels first, as in MapWorld ("Coarse levels first"), and to a finer level only where a plane through the 3 x 3 full texels around the point is more than `adaptiveThreshold` (5%) of their luminance off, or where `adaptiveNearRays` (2) of the paths of a cell hit within `adaptiveNear` (2) texels of the level. Elsewhere the finer texels are filled from the coarser level, and while the light changes that level takes the paths of 1 cell per frame instead of those of the 4 or 16 texels below it. The `adaptive` draw mode shows what was filled. It is a constant of the shaders: off they compile without it and it takes no memory, a change compiles them again. In Sponza it is no better than fewer paths: with the day cycle the lightmap takes 6.5% less GPU time (10.6 instead of 11.3 ms at 1080p, high), but a lower `traceSamplesMax` saves as much with less flicker, and to converge it traces 17% fewer paths for a third more error in the indirect light, which a lower `accumulationMax` matches. Most surfaces of Sponza have something near, and the noise of the paths is much of what the fit sees.
- The resolve looks up the texels of every pixel in the 2 levels around the level of its texels (the visibility up to `refineLevels` finer where those have samples), interpolates the 4 nearest texels (never across faces) and blends the levels, or picks 1 by noise when TAA follows. A texel with few samples leans on the smoother coarser level. The sun is added per pixel: the visibility of the texels times the cosine of the shading normal, so the normal maps show at any texel size.
- With `pixelShadowRays` (off) the pixels whose texels varied trace `pixelShadowSamples` (4) shadow rays of their own every frame instead: shadow edges per pixel that follow a moving sun at once, the noise averaged by TAA. About 1.5 ms more for the resolve in Sponza at 1080p.
- A tile that is out of view keeps its lighting until its slot is needed. While the sun moves the texels hold a short history (`changeFrames`, and a shorter one for the shadows: `directChangeFrames`), and a dragged model only resets the texels it has influence on (around it and in its shadow).

Objects can be moved after clicking them, and the lightmap will update. The lightmap is also updated when the sun moves. Quality is lower while anything is moving. The lightmap might need a reset to remove artifacts. This part of the code can be improved.
The sampling of the scene is done with raytracing and this is most of the cost. Other irradiance caching techniques have been added to compare cost / quality but they are in a more WIP state.

## Running

```
npm i
npm run dev
```

Other commands: `npm run build` (to `dist`), `npm run preview` and `npm run typecheck`.


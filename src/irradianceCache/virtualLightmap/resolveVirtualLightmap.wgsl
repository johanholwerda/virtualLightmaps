
struct Uniforms {
	cameraPosition : vec3<f32>,
	inverseProjection : mat4x4<f32>,
	inverseView : mat4x4<f32>,
	resolution : vec2<f32>,
	exposure : f32,
	skyColor : vec3<f32>,
	//the world size of a pixel at distance 1
	pixelSize : f32,
	//lightmap texels per screen pixel, along a side
	texelsPerPixel : f32,
	//the size of the level 0 texels
	texelSizeMin : f32,
	//how much the texels grow at a grazing view angle, see getLevel
	levelAngle : f32,
	searchCount : u32,
	//the paths the coarser level counts as in the lighting shown for a level, see combine
	ancestorWeight : f32,
	//what is drawn: the lit scene, a part of its light or a debug view, one of the VIEW_ constants
	view : f32,
	accumulationMax : f32,
	//a pixel reads 1 of the 2 levels around its level instead of both, see getChannelsStochastic. Only with the TAA pass
	stochasticLevel : f32,
	//for the noise of stochasticLevel
	frame : f32,
	//of the update, for VIEW_FEED_TILES: the paths a feed texel holds and its size, see getFeedLevel
	rayFeedPaths : f32,
	feedTexelSize : f32,
	//for rayTraceScene.wgsl, see Scene.bind. lightDirection also for the sun, see getSunLighting in virtualLightmap.wgsl
	lightDirection : vec3<f32>,
	modelCount : f32,
	bvhModelCount : f32,
	//the sun of the path tracers, which the resolve adds to the indirect light of the texels: see fs_main
	directionalColor : vec3<f32>,
	directionalBrightness : f32,
	directionalProbability : f32,
	//the levels the indirect light is coarser than the sun visibility, see getIndirectLevel
	indirectLevelOffset : f32,
	//accumulationMax and ancestorWeight of the visibility, in samples: see getAccumulationMax
	directAccumulationMax : f32,
	visibilityAncestorWeight : f32,
	//1: the visibility a level finer, see getVisibilityLevel
	refineVisibility : f32,
	//the levels below the texels of the pixel of the finest visibility, see getVisibilityLevel
	refineLevels : f32,
	//the fine visibility texels per pixel of the screen at most, in texels per pixel of a screen referenceHeight high
	//as texelsPerPixel: see getRefineShift
	texelsPerPixelMax : f32,
	//angular radius of the sun, for getPixelShadow
	sunRadius : f32,
	//1: the pixels whose texels varied trace their own shadow rays, see getPixelShadow
	pixelShadowRays : f32,
	//the shadow rays of such a pixel per frame
	pixelShadowSamples : f32,
	//texels along the side of the lightmap, which is square
	lightmapSize : u32,
	//the tiles the lightmap has room for: the slots of tileBuffer
	tileCount : u32,
}

/*
the code of the debug views and of pixelShadowRays is only in the pipeline while it is used: else it takes registers
from every pixel, so fewer are in flight to hide the waits of the reads of the texels. At 4K the shadow rays made the
resolve about 1.12 times slower while they were off, the debug views about 1.04 times. See VirtualLightmap.draw
 */
//the resolve draws another view than VIEW_FULL, the one of uniforms.view. False: VIEW_FULL
override DEBUG_VIEWS: bool = false;
//pixelShadowRays is on, see getPixelShadow
override PIXEL_SHADOW_RAYS: bool = false;

//the values of uniforms.view, see VirtualLightmapView in VirtualLightmap.ts
//the scene lit by the indirect light and the sun
const VIEW_FULL = 0u;
//lit by the indirect light only, of the texels as they are: without getRelighting. VIEW_BENT_NORMALS is with it
const VIEW_INDIRECT = 1u;
//lit by the sun only: with VIEW_BENT_NORMALS it is VIEW_FULL
const VIEW_DIRECT = 2u;
//the light of VIEW_FULL without the albedo
const VIEW_LIGHTING = 3u;
//the visibility of the sun as it is, white where it is lit, without the cosine and the color of the sun
const VIEW_SUN_VISIBILITY = 4u;
//over VIEW_FULL: the tiles of the level of the pixel in a color each, their texels as a checkerboard
const VIEW_TILES = 5u;
//over VIEW_FULL: the level of the pixel in a color
const VIEW_LEVELS = 6u;
//over VIEW_FULL: the texels that still take samples, that hold less than accumulationMax, of the visibility or of the
//indirect light, in yellow
const VIEW_CONVERGING = 7u;
//over VIEW_FULL: the pixels whose visibility is of a fine texel (see refineVisibility) in cyan, the ones that trace
//their own shadow rays (see getPixelShadow) in orange
const VIEW_FINE_VISIBILITY = 8u;
//over VIEW_FULL: the pixels no texel covers in red, the ones without visibility of the sun in magenta
const VIEW_HOLES = 9u;
//only the feed tiles instead of the lighting, see getFeedColor
const VIEW_FEED_TILES = 10u;
//the lightmap itself instead of the scene, see getLightmapColor
const VIEW_LIGHTMAP = 11u;
//over VIEW_FULL: where the adaptive update filled the indirect texel of the pixel from a coarser level, see
//getAdaptiveColor
const VIEW_ADAPTIVE = 12u;
//lit by the indirect light only, relit for the shading normal as in VIEW_FULL (see getRelighting): with VIEW_DIRECT it
//is VIEW_FULL. Without DIRECTIONAL_LIGHTMAP as VIEW_INDIRECT
const VIEW_BENT_NORMALS = 13u;

struct VertexInput {
  @location(0) position : vec3<f32>,
  @location(1) uv : vec2<f32>,
};

struct VertexOutput {
  @builtin(position) position : vec4<f32>,
  @location(0) uv : vec2<f32>,
}

@group(0) @binding(0) var<uniform> uniforms : Uniforms;
@group(0) @binding(1) var<storage, read> tileBuffer : array<u32>;
//per texel the sun visibility, and with DIRECTIONAL_LIGHTMAP the gradient of its light: see texelExtraBuffer in
//updateVirtualLightmap.wgsl
@group(0) @binding(2) var<storage, read> texelExtraBuffer : array<u32>;
@group(0) @binding(3) var<storage, read> lightingBuffer : array<vec2<u32>>;
@group(0) @binding(4) var normalDepthTexture: texture_2d<u32>;
//alpha 0 is the sky
@group(0) @binding(5) var albedoTexture: texture_2d<f32>;
@group(0) @binding(6) var modelTexture: texture_2d<u32>;
@group(0) @binding(7) var<storage, read> sceneBuffer : array<Model>;
//the normal with the normal maps, that getRelighting lights the pixel with. See includes/gBuffer.wgsl
@group(0) @binding(8) var shadingNormalTexture: texture_2d<u32>;
@group(0) @binding(10) var<storage, read> bvhBuffer : array<BVHNode>;

@vertex
fn vs_main(input: VertexInput) -> VertexOutput {
	var output : VertexOutput;
	output.position = vec4(input.position, 1.0);
	output.uv = input.uv;
	return output;
}

//the slot of a tile, TILE_NONE when it doesn't exist. Only reads, the resolve never inserts tiles
fn findTile(surface: u32, level: u32, tile: vec2<u32>) -> u32 {
	let keySlot = getTileKey(surface, level, tile);
	let key = keySlot.x;
	var index = keySlot.y;
	for(var i = 0u; i < uniforms.searchCount; i++){
		let existing = tileBuffer[index];
		if(existing == key){
			return index;
		}
		if(existing == 0u){
			break;
		}
		index = getNextSlot(index);
	}
	return TILE_NONE;
}

/*
the texels hold 2 kinds of light, each with its own count (see texelExtraBuffer in updateVirtualLightmap.wgsl), which the
functions below read and blend alike, and together (see Channels): visibility false the indirect light, a count of paths, true the visibility of the
sun, a count of samples. The pixel reads them at 2 levels, see fs_main
 */

/*
lighting: rgb and the count w, the rgb either times w (gather, combine) or not (normalizeLighting).
gradient: of the indirect light with DIRECTIONAL_LIGHTMAP (see texelExtraBuffer in updateVirtualLightmap.wgsl), not over
its luminance, and times w like the rgb: so the texels and the levels blend it like the rgb, and dividing it by the
luminance of the rgb at the end is the gradient of the blend. 0 without DIRECTIONAL_LIGHTMAP and for the visibility
 */
struct Lighting {
	lighting : vec4<f32>,
	gradient : vec3<f32>,
}

//accumulationMax of the kind
fn getAccumulationMax(visibility: bool) -> f32 {
	return select(uniforms.accumulationMax, uniforms.directAccumulationMax, visibility);
}

//ancestorWeight of the kind
fn getAncestorWeight(visibility: bool) -> f32 {
	return select(uniforms.ancestorWeight, uniforms.visibilityAncestorWeight, visibility);
}

/*
the 4 texels of a level nearest to the surface point, that gather interpolates bilinearly: their indices in
lightingBuffer (as getTexelIndex, TILE_NONE where the tile doesn't exist) and their bilinear weights. The texels are
clamped to the face, so the lighting of another face never blends in. The 4 texels are mostly in 1 tile, which is then
looked up once: only at the border of a tile the other tiles are looked up too, each once. Both kinds of light of a
texel are at its index, so the 2 kinds share the lookups, see Channels
 */
struct Footprint {
	indices : vec4<u32>,
	bilinear : vec4<f32>,
}

//the index of a texel of a footprint, at its place in its tile
fn getFootprintIndex(tileIndex: u32, tileTexel: vec2<u32>) -> u32 {
	return select((tileIndex * TILE_SIZE + tileTexel.y) * TILE_SIZE + tileTexel.x, TILE_NONE, tileIndex == TILE_NONE);
}

fn getFootprint(surface: Surface, level: u32) -> Footprint {
	let q = surface.position / getTexelSize(level) - .5;
	let base = vec2<i32>(floor(q));
	let f = fract(q);
	let last = getTexelCount(surface, level) - 1;
	let texel0 = vec2<u32>(clamp(base, vec2(0), last));
	let texel1 = vec2<u32>(clamp(base + 1, vec2(0), last));

	//the tiles of the 4 texels: 00, 10, 01 and 11
	let t0 = texel0 / TILE_SIZE;
	let t1 = texel1 / TILE_SIZE;
	let i00 = findTile(surface.id, level, t0);
	var i10 = i00;
	var i01 = i00;
	var i11 = i00;
	if(t1.x != t0.x){
		i10 = findTile(surface.id, level, vec2(t1.x, t0.y));
		i11 = i10;
	}
	if(t1.y != t0.y){
		i01 = findTile(surface.id, level, vec2(t0.x, t1.y));
		i11 = i01;
		if(t1.x != t0.x){
			i11 = findTile(surface.id, level, t1);
		}
	}

	let p0 = texel0 % TILE_SIZE;
	let p1 = texel1 % TILE_SIZE;
	let indices = vec4(getFootprintIndex(i00, p0), getFootprintIndex(i10, vec2(p1.x, p0.y)), getFootprintIndex(i01, vec2(p0.x, p1.y)), getFootprintIndex(i11, p1));
	return Footprint(indices, vec4((1. - f.x) * (1. - f.y), f.x * (1. - f.y), (1. - f.x) * f.y, f.x * f.y));
}

//the light of a kind of the texel at index (see getFootprintIndex): rgb and its count. Nothing when its tile doesn't exist
fn loadTexel(index: u32, visibility: bool) -> vec4<f32> {
	if(index == TILE_NONE){
		return vec4(0.);
	}
	if(visibility){
		return unpackVisibility(texelExtraBuffer[getTexelExtraIndex(index)]);
	}
	return unpackLighting(lightingBuffer[index]);
}

//the gradient of the light of a texel, times the luminance of lighting: its lighting of loadTexel
fn loadGradient(index: u32, lighting: vec4<f32>) -> vec3<f32> {
	if(index == TILE_NONE || lighting.a == 0.){
		return vec3(0.);
	}
	return unpackGradient(texelExtraBuffer[getTexelExtraIndex(index) + 1u]) * getLuminance(lighting.rgb);
}

/*
the light of a kind of the 4 texels of a footprint, bilinearly.
The weight of a texel is also its count, so a new texel with a few noisy samples fades in. Up to GATHER_COUNT_MAX of
the accumulationMax of the kind: above that the texels count the same, else the lighting would stay close to that of
the texel with the most samples until they all are resolved, as blocks instead of a gradient.
Returns the lighting times the count, and the count: the counts of the texels, interpolated
 */
const GATHER_COUNT_MAX = .25;

fn gather(footprint: Footprint, visibility: bool) -> Lighting {
	//written out per texel, a loop over the 4 is a little slower
	let i = footprint.indices;
	let l00 = loadTexel(i.x, visibility);
	let l10 = loadTexel(i.y, visibility);
	let l01 = loadTexel(i.z, visibility);
	let l11 = loadTexel(i.w, visibility);

	let bilinear = footprint.bilinear;
	let counts = vec4(l00.a, l10.a, l01.a, l11.a);
	let weights = bilinear * min(counts, vec4(getAccumulationMax(visibility) * GATHER_COUNT_MAX));
	let weight = weights.x + weights.y + weights.z + weights.w;
	if(weight == 0.){
		return Lighting(vec4(0.), vec3(0.));
	}
	let count = dot(bilinear, counts);
	let sum = l00.rgb * weights.x + l10.rgb * weights.y + l01.rgb * weights.z + l11.rgb * weights.w;
	var gradient = vec3(0.);
	if(DIRECTIONAL_LIGHTMAP && !visibility){
		gradient = loadGradient(i.x, l00) * weights.x + loadGradient(i.y, l10) * weights.y
			+ loadGradient(i.z, l01) * weights.z + loadGradient(i.w, l11) * weights.w;
	}
	let scale = count / weight;
	return Lighting(vec4(sum * scale, count), gradient * scale);
}

//the count of a level at which the coarser level no longer counts, in ancestorWeights: see combine
const PRIOR_FADE = 8.;
//and as a part of accumulationMax, whichever is less. A resolved texel holds accumulationMax: when PRIOR_FADE
//ancestorWeights is that many or more (the low quality) it would never be without the coarser level, which is a
//lookup of a level more for every pixel
const PRIOR_FADE_ACCUMULATION = .75;

//the count from which a level is shown as it is, without the coarser level
fn getPriorEnd(visibility: bool) -> f32 {
	return min(getAncestorWeight(visibility) * PRIOR_FADE, getAccumulationMax(visibility) * PRIOR_FADE_ACCUMULATION);
}

//the lighting of a level, leaning on the smoother coarser level while it has few samples, like combine of resolveSpatialHash.wgsl.
//The weight of the coarser level fades out towards getPriorEnd: a level that holds that many is not noisy, the coarser
//one would only blur it. Alpha 0 when neither has lighting
fn combine(fine: Lighting, coarse: Lighting, visibility: bool) -> Lighting {
	let priorEnd = getPriorEnd(visibility);
	let f = fine.lighting;
	let c = coarse.lighting;
	if(f.w >= priorEnd || c.w == 0.){
		return fine;
	}
	let priorWeight = min(c.w, getAncestorWeight(visibility)) * (1. - f.w / priorEnd);
	let coarseScale = priorWeight / c.w;
	return Lighting(vec4(f.xyz + c.xyz * coarseScale, f.w + priorWeight), fine.gradient + coarse.gradient * coarseScale);
}

//the lighting of gather or combine without the count in the rgb and in the gradient
fn normalizeLighting(l: Lighting) -> Lighting {
	if(l.lighting.w == 0.){
		return Lighting(vec4(0.), vec3(0.));
	}
	let scale = 1. / l.lighting.w;
	return Lighting(vec4(l.lighting.xyz * scale, l.lighting.w), l.gradient * scale);
}

/*
the 2 kinds of light of the texels together, at a level or at the levels around levelF, as the functions below read them:
the indirect light and the visibility of the sun. They share the tile lookups of a level (getFootprint), the probes of
the hash table. Each kind is combined with its own prior, filled from another level where it has nothing and blended as
on its own, so it is the same as a lookup of that kind alone. A level that only 1 kind needs (its prior, or where it has
nothing) loads the texels of that kind only: the 2 kinds are in different buffers, and loads of the other kind that
change nothing made it as slow as separate lookups. So the probes are not most of the cost: the shared lookup of the
visibility at the level of the texels saved about .03 ms of the .1 ms it took (Sponza, 1080p)
 */
struct Channels {
	indirect : Lighting,
	visibility : Lighting,
}

//the kinds of the texels at a level: x the indirect light, y the visibility. Nothing for a kind that is false
fn gatherChannels(surface: Surface, level: u32, kinds: vec2<bool>) -> Channels {
	let footprint = getFootprint(surface, level);
	var c = Channels(Lighting(vec4(0.), vec3(0.)), Lighting(vec4(0.), vec3(0.)));
	if(kinds.x){
		c.indirect = gather(footprint, false);
	}
	if(kinds.y){
		c.visibility = gather(footprint, true);
	}
	return c;
}

//combine of each kind. A kind of coarse that wasn't gathered changes nothing
fn combineChannels(fine: Channels, coarse: Channels) -> Channels {
	return Channels(combine(fine.indirect, coarse.indirect, false), combine(fine.visibility, coarse.visibility, true));
}

fn normalizeChannels(c: Channels) -> Channels {
	return Channels(normalizeLighting(c.indirect), normalizeLighting(c.visibility));
}

//the kinds of c that lean on the coarser level, see combine. indirect: c has the indirect light, else the visibility only
fn getPriorKinds(c: Channels, indirect: bool) -> vec2<bool> {
	return vec2(indirect && c.indirect.lighting.w < getPriorEnd(false), c.visibility.lighting.w < getPriorEnd(true));
}

//the kinds of c without lighting, see getPriorKinds
fn getEmptyKinds(c: Channels, indirect: bool) -> vec2<bool> {
	return vec2(indirect && c.indirect.lighting.w == 0., c.visibility.lighting.w == 0.);
}

//the kinds of c without lighting from other
fn fillEmpty(c: Channels, other: Channels) -> Channels {
	var r = c;
	if(c.indirect.lighting.w == 0.){
		r.indirect = other.indirect;
	}
	if(c.visibility.lighting.w == 0.){
		r.visibility = other.visibility;
	}
	return r;
}

//the normalized lighting of 2 levels, the coarser one at t. A level without lighting doesn't fade to black
fn blendLevels(c0: Lighting, c1: Lighting, t: f32) -> Lighting {
	let count = max(c0.lighting.w, c1.lighting.w);
	let w0 = select(0., 1. - t, c0.lighting.w > 0.);
	let w1 = select(0., t, c1.lighting.w > 0.);
	if(w0 + w1 == 0.){
		let has0 = c0.lighting.w > 0.;
		return Lighting(vec4(select(c1.lighting.xyz, c0.lighting.xyz, has0), count), select(c1.gradient, c0.gradient, has0));
	}
	let w = 1. / (w0 + w1);
	return Lighting(vec4((c0.lighting.xyz * w0 + c1.lighting.xyz * w1) * w, count), (c0.gradient * w0 + c1.gradient * w1) * w);
}

//between the 2 levels around levelF, so there is no seam where the level changes. indirect: see getPriorKinds
fn getChannels(surface: Surface, levelF: f32, indirect: bool) -> Channels {
	let level = u32(levelF);
	let kinds = vec2(indirect, true);
	let l0 = gatherChannels(surface, level, kinds);
	let l1 = gatherChannels(surface, level + 1u, kinds);
	let c0 = normalizeChannels(combineChannels(l0, l1));
	//the third level is only the prior of the second: not looked up where that needs none, which is most pixels once
	//the lighting has converged
	var c1 = l1;
	let prior = getPriorKinds(l1, indirect);
	if(any(prior)){
		c1 = combineChannels(l1, gatherChannels(surface, level + 2u, prior));
	}
	c1 = normalizeChannels(c1);
	let t = fract(levelF);
	return Channels(blendLevels(c0.indirect, c1.indirect, t), blendLevels(c0.visibility, c1.visibility, t));
}

/*
1 of the 2 levels around levelF instead of both, the coarser one with the chance of its weight in getChannels. Over
the pixels and the frames that is the same blend, the TAA pass averages it: so only with that pass, without it the
noise shows where the levels differ (at the edge of a shadow). A level less to look up for every pixel, the resolve
is about 1.5 times faster.
noise: 0 to 1, different per pixel and per frame. indirect: see getPriorKinds
 */
fn getChannelsStochastic(surface: Surface, levelF: f32, noise: f32, indirect: bool) -> Channels {
	let levelBase = u32(levelF);
	let coarser = noise < fract(levelF);
	let level = levelBase + select(0u, 1u, coarser);
	var c = gatherChannels(surface, level, vec2(indirect, true));
	//the level above it is only its prior, like the third level in getChannels
	let prior = getPriorKinds(c, indirect);
	if(any(prior)){
		c = combineChannels(c, gatherChannels(surface, level + 1u, prior));
	}
	//a level without lighting doesn't show as a hole when the other one has it. The finer one already had the coarser as its prior
	if(coarser && any(getEmptyKinds(c, indirect))){
		c = fillEmpty(c, gatherChannels(surface, levelBase, getEmptyKinds(c, indirect)));
	}
	//neither, nor the level above: with the adaptive update the paths go to the level above those first, the 2 below it
	//have nothing while it fills (see getAdaptiveLevel in updateVirtualLightmap.wgsl). getChannels has it as the prior
	//of the coarser level
	if(ADAPTIVE_LIGHTMAP && any(getEmptyKinds(c, indirect))){
		c = fillEmpty(c, gatherChannels(surface, levelBase + 2u, getEmptyKinds(c, indirect)));
	}
	return normalizeChannels(c);
}

//getChannels or getChannelsStochastic, by uniforms.stochasticLevel
fn getLevelChannels(surface: Surface, levelF: f32, noise: f32, indirect: bool) -> Channels {
	if(uniforms.stochasticLevel > .5){
		return getChannelsStochastic(surface, levelF, noise, indirect);
	}
	return getChannels(surface, levelF, indirect);
}

/*
the pixel has fine visibility texels (see getVisibilityLevel): the footprint at the level below its texels (level, the
level of getIndirectLevel) has a tile. The update adds the tiles of all the fine levels of a point together (see
getFineTexels in updateVirtualLightmap.wgsl), and the footprint of a level is inside that of the level above it: so
without a tile there, the finer levels have none either. Most pixels are not at the edge of a shadow: 1 lookup instead
of the 2 or 3 gathers of the fine levels that find nothing, each a probe of the hash table up to an empty slot. The
resolve was about 1.1 times faster
 */
fn hasFineTiles(surface: Surface, level: u32) -> bool {
	return level > 0u && any(getFootprint(surface, level - 1u).indices != vec4(TILE_NONE));
}

//the level of the texels of a pixel at levelF, of its indirect light and its visibility where that doesn't vary:
//indirectLevelOffset coarser than the level of the pixel, see getCellTexels
//in updateVirtualLightmap.wgsl
fn getIndirectLevel(levelF: f32) -> f32 {
	return min(levelF + round(uniforms.indirectLevelOffset), f32(LEVEL_MAX));
}

//the levels the finest visibility texels are below the texels of a pixel: refineLevels with refineVisibility, less where
//those would be finer than texelsPerPixelMax. As getRefineShift of updateVirtualLightmap.wgsl, which fills them
fn getRefineShift() -> f32 {
	if(uniforms.refineVisibility < .5){
		return 0.;
	}
	let cap = round(uniforms.indirectLevelOffset) + log2(uniforms.texelsPerPixelMax / uniforms.texelsPerPixel);
	return clamp(cap, 0., clamp(round(uniforms.refineLevels), 1., 3.));
}

/*
the level of the visibility of a pixel at levelF: that of its texels (getIndirectLevel, the indirect light), with
refineVisibility getRefineShift below it, the texels at up to 8 times the resolution. Those are only there where the
visibility varies (see getFineTexels in updateVirtualLightmap.wgsl): where they have no samples the gather and combine
fall back to the levels above them, and in fs_main to the level of the texels of the pixel. The update fills the fine
levels down to this level rounded down (see getPointRefineLevels in updateVirtualLightmap.wgsl), so the 2 levels
the gather blends around it
 */
fn getVisibilityLevel(levelF: f32) -> f32 {
	return max(getIndirectLevel(levelF) - getRefineShift(), 0.);
}

//the visibility texel of the pixel at the level of its texels, or the finest of its fine texels that has samples: rgb
//and the samples it holds. For VIEW_CONVERGING and VIEW_FINE_VISIBILITY. fine: it is a fine texel
struct PixelVisibility {
	visibility : vec4<f32>,
	fine : bool,
}

fn getPixelVisibility(surface: Surface, levelF: f32) -> PixelVisibility {
	let base = u32(getIndirectLevel(levelF));
	let refineLevels = base - min(u32(getVisibilityLevel(levelF)), base);
	for(var i = refineLevels; i > 0u; i--){
		if(base < i){
			continue;
		}
		let texel = getTexel(surface, base - i);
		let tileIndex = findTile(surface.id, base - i, texel / TILE_SIZE);
		if(tileIndex != TILE_NONE){
			let v = unpackVisibility(texelExtraBuffer[getTexelExtraIndex(getTexelIndex(tileIndex, texel))]);
			if(v.a > 0.){
				return PixelVisibility(v, true);
			}
		}
	}
	let texel = getTexel(surface, base);
	let tileIndex = findTile(surface.id, base, texel / TILE_SIZE);
	if(tileIndex == TILE_NONE){
		return PixelVisibility(vec4(0.), false);
	}
	return PixelVisibility(unpackVisibility(texelExtraBuffer[getTexelExtraIndex(getTexelIndex(tileIndex, texel))]), false);
}

/*
with DIRECTIONAL_LIGHTMAP: the indirect light of a texel is for the smooth normal n of its surface, this is what it is
for the shading normal ns, as a factor. 1 where they are the same.
g: the gradient of the light of the texel over its luminance, see texelExtraBuffer in updateVirtualLightmap.wgsl. The
change to first order: ns tilts from n by its part along the surface. So the normal maps get the bounce light that
comes more from 1 side per pixel, also where the texels are larger than their bumps. Not light from 2 opposite sides,
see texelExtraBuffer. The sun is not in it: the texels hold its visibility, and fs_main takes the cosine of ns to it.
Where ns leans away from the light the first order goes below 0, as if all of the light came from 1 direction: the
gradient is up to 1 / GRADIENT_COSINE_MIN long (light through an opening low on 1 side), so a bump that leans a little
away from it would be black. The light it misses is the rest (the sky, the bounce of the other side), which the
gradient can't tell apart. So below 1 it falls off as 1 / (1 - x) instead: the same value and slope at 0, but never
0, half at x = -1
 */
fn getRelighting(n: vec3<f32>, ns: vec3<f32>, g: vec3<f32>) -> f32 {
	let x = dot(ns - n * dot(ns, n), g);
	return select(1. / (1. - x), 1. + x, x >= 0.);
}

//interleaved gradient noise, moved every frame: a repeat of 64 frames
fn getNoise(coord: vec2<u32>) -> f32 {
	let p = vec2<f32>(coord) + 5.588238 * (uniforms.frame % 64.);
	return fract(52.9829189 * fract(dot(p, vec2(.06711056, .00583715))));
}

/*
pixelShadowRays: the texels the pixel interpolates the visibility of at the level of its texels varied (see
isVisibilityVaried and addVisibilitySample in updateVirtualLightmap.wgsl): a shadow has an edge there. All 4 of the
bilinear footprint, not only the texel of the pixel: the gather blends a varied texel into the pixels of its
neighbours too
 */
fn isPixelVaried(surface: Surface, level: u32) -> bool {
	let indices = getFootprint(surface, level).indices;
	var varied = false;
	for(var i = 0u; i < 4u; i++){
		varied = varied || (indices[i] != TILE_NONE && isVisibilityVaried(texelExtraBuffer[getTexelExtraIndex(indices[i])]));
	}
	return varied;
}

//a direction to the sun disc, like sampleSunDirection of pathTrace.wgsl (which the resolve doesn't include, it has the
//rest of the path tracer). r: uniform random numbers
fn getSunDirection(r: vec2<f32>) -> vec3<f32> {
	let l = uniforms.lightDirection;
	let cosTheta = 1. - r.x * (1. - cos(uniforms.sunRadius));
	let sinTheta = sqrt(max(1. - cosTheta * cosTheta, 0.));
	let phi = 6.28318530718 * r.y;
	let t = normalize(cross(l, select(vec3(0., 1., 0.), vec3(1., 0., 0.), abs(l.y) > .5)));
	let b = cross(l, t);
	return normalize((t * cos(phi) + b * sin(phi)) * sinTheta + l * cosTheta);
}

/*
pixelShadowRays: the visibility of the sun of the pixel at p with normal n, traced: pixelShadowSamples shadow rays to
random points of the sun disc, like getSeededSunVisibility of pathTrace.wgsl. For the pixels whose texels varied (see
isPixelVaried), instead of the visibility of the texels: where a shadow has an edge it is sharp per pixel, and it
follows the sun every frame. The noise of the penumbra is averaged by the TAA pass.
noise: 0 to 1 per pixel and frame, the first random number of the first ray. The others from a hash
 */
fn getPixelShadow(p: vec3<f32>, n: vec3<f32>, coord: vec2<u32>, noise: f32) -> vec3<f32> {
	let count = u32(clamp(uniforms.pixelShadowSamples, 1., 16.));
	var sum = vec3(0.);
	for(var i = 0u; i < count; i++){
		let h = tilePcg(coord.x ^ tilePcg(coord.y ^ tilePcg(u32(uniforms.frame) * 16u + i)));
		//the first number of the first ray is the interleaved gradient noise, the rest: golden ratio steps from it
		let r = vec2(fract(noise + f32(i) * .618034), f32(h >> 8u) / 16777216.);
		let l = getSunDirection(r);
		if(dot(n, l) > 0.){
			sum += getShadowTransmission(p + n * MIN_DIST, l);
		}
	}
	return sum / f32(count);
}

//the lightmap as it is stored: the tile slots in rows, a square in the middle of the screen with black borders next to it.
//The lighting without the albedo, the sun as on a surface that faces it. A slot is where the hash of its tile put it, so
//neighbouring tiles are not neighbours on a face. Red tiles are empty slots, black texels are in a tile but no pixel
//sampled them yet
fn getLightmapColor(uv: vec2<f32>) -> vec3<f32> {
	let side = min(uniforms.resolution.x, uniforms.resolution.y);
	let p = (uv * uniforms.resolution - (uniforms.resolution - side) * .5) / side;
	if(any(p < vec2(0.)) || any(p >= vec2(1.))){
		return vec3(0.);
	}
	let tilesPerSide = uniforms.lightmapSize / TILE_SIZE;
	let texel = vec2<u32>(p * f32(uniforms.lightmapSize));
	let tile = texel / TILE_SIZE;
	let tileIndex = tile.y * tilesPerSide + tile.x;
	if(tileBuffer[tileIndex] == 0u){
		return vec3(.5, 0., 0.);
	}
	let texelIndex = getTexelIndex(tileIndex, texel);
	//either can be missing: a texel gets its visibility and its indirect light from the cells of other levels
	let lighting = unpackLighting(lightingBuffer[texelIndex]);
	let visibility = unpackVisibility(texelExtraBuffer[getTexelExtraIndex(texelIndex)]);
	let indirect = select(vec3(0.), lighting.rgb, lighting.a > 0.);
	let sun = getSunLighting(uniforms.lightDirection, select(vec3(0.), visibility.rgb, visibility.a > 0.));
	return toneMap(mix(indirect, sun, uniforms.directionalProbability) * uniforms.exposure);
}

//the unlit albedo of VIEW_FEED_TILES
const FEED_UNLIT = .04;

/*
VIEW_FEED_TILES: the lighting of the feed texel of the pixel, the one a ray that hits here ends in or feeds when the
tiles of the cells have no lighting (see getCachedLighting in updateVirtualLightmap.wgsl). The texel as it is, not
interpolated, so its size shows.
-no feed texel, or one without paths: the albedo unlit, dark
-a texel that is still filling (less than rayFeedPaths paths): its lighting, more yellow the fewer paths it holds
-a full one: its lighting, as the rays read it
What is in view only has the paths of the frames before the cells had lighting there: after that the rays end in the
tiles of the cells. Look at what was out of view before
 */
fn getFeedColor(surface: Surface, albedo: vec3<f32>) -> vec3<f32> {
	let unlit = albedo * FEED_UNLIT;
	let feedLevel = getFeedLevel();
	let texel = getTexel(surface, feedLevel);
	let tileIndex = findTile(surface.id, feedLevel | FEED_LEVEL, texel / TILE_SIZE);
	if(tileIndex == TILE_NONE){
		return unlit;
	}
	//the count without the lock bit of addTexelSample, its sign
	let lighting = abs(unpackLighting(lightingBuffer[getTexelIndex(tileIndex, texel)]));
	if(lighting.a == 0.){
		return unlit;
	}
	let c = toneMap(albedo * lighting.rgb * uniforms.exposure);
	//less yellow the more paths it holds
	let missing = 1. - min(lighting.a / max(uniforms.rayFeedPaths, 1.), 1.);
	return mix(c, vec3(1., 1., 0.), .5 * missing);
}

//the 2 words of the lighting of the texel of the surface point at a level, 0 without a tile: for the flags of the
//adaptive update, TEXEL_FILLED and TEXEL_NEAR of virtualLightmap.wgsl
fn loadLightingWords(surface: Surface, level: u32) -> vec2<u32> {
	let texel = getTexel(surface, level);
	let tileIndex = findTile(surface.id, level, texel / TILE_SIZE);
	if(tileIndex == TILE_NONE){
		return vec2(0u);
	}
	return lightingBuffer[getTexelIndex(tileIndex, texel)];
}

/*
VIEW_ADAPTIVE: c tinted by what the adaptive update did with the indirect texel of the pixel (see getAdaptiveLevel in
updateVirtualLightmap.wgsl): green filled from 2 levels above, yellow from the level above, red traced because the
paths of the texel above it hit something near (TEXEL_NEAR). As it is where it is traced as its light is no steady
gradient, or was never filled
 */
fn getAdaptiveColor(c: vec3<f32>, surface: Surface, level: u32) -> vec3<f32> {
	let texel = loadLightingWords(surface, level);
	let parent = loadLightingWords(surface, level + 1u);
	if((texel.y & TEXEL_FILLED) != 0u){
		return mix(c, select(vec3(1., 1., 0.), vec3(0., 1., 0.), (parent.y & TEXEL_FILLED) != 0u), .5);
	}
	if((parent.x & TEXEL_NEAR) != 0u){
		return mix(c, vec3(1., 0., 0.), .5);
	}
	return c;
}

@fragment
fn fs_main(input: VertexOutput) -> @location(0) vec4<f32> {
	let view = select(VIEW_FULL, u32(uniforms.view), DEBUG_VIEWS);
	if(view == VIEW_LIGHTMAP){
		return vec4(getLightmapColor(input.uv), 1.);
	}
	let coord = vec2<u32>(input.uv * uniforms.resolution);

	//the sky has no texels, it is emissive
	let albedo = textureLoad(albedoTexture, coord, 0);
	if(albedo.a == 0.){
		return vec4(toneMap(uniforms.skyColor * uniforms.exposure), 1.);
	}

	let normalDepth = loadNormalDepth(normalDepthTexture, coord);
	let uv = (vec2<f32>(coord) + .5) / uniforms.resolution;
	let worldPosition = depthToPosition(normalDepth.w, uv * 2. - 1.);
	let model = unpackModelTriangle(textureLoad(modelTexture, coord, 0).x);
	let surface = getSurface(model.x, model.y, worldPosition, normalDepth.xyz);

	let levelF = getLevel(worldPosition, normalDepth.xyz);
	if(view == VIEW_FEED_TILES){
		return vec4(getFeedColor(surface, albedo.xyz), 1.);
	}
	//the indirect light at the level of the texels of the pixel (see getIndirectLevel), the visibility of the sun at
	//finer ones where it varies (see getVisibilityLevel), else at that level too. The same noise, so the stochastic
	//levels of both pick the finer or the coarser one together. Both kinds at the level of the texels in 1 lookup, see
	//Channels
	let noise = getNoise(coord);
	let indirectLevel = getIndirectLevel(levelF);
	let visibilityLevel = getVisibilityLevel(levelF);
	let channels = getLevelChannels(surface, indirectLevel, noise, true);
	let texelLighting = channels.indirect;
	var visibility = channels.visibility.lighting;
	//the fine texels, where there are (see hasFineTiles) and they have samples
	if(visibilityLevel < indirectLevel && hasFineTiles(surface, u32(indirectLevel))){
		let fine = getLevelChannels(surface, visibilityLevel, noise, false).visibility.lighting;
		if(fine.w > 0.){
			visibility = fine;
		}
	}
	//its own shadow rays where a shadow has an edge, see getPixelShadow. Every pixel at a pixelShadowRays of 2, which
	//the param doesn't set: a reference of the visibility for tools/bench/shadowBench.mjs
	let traced = PIXEL_SHADOW_RAYS && uniforms.pixelShadowRays > .5 && (uniforms.pixelShadowRays > 1.5 || isPixelVaried(surface, u32(indirectLevel)));
	if(traced){
		visibility = vec4(getPixelShadow(worldPosition, normalDepth.xyz, coord, noise), max(visibility.w, 1.));
	}
	let lighting = texelLighting.lighting;
	//the sun visibility as it is, half where it has none yet
	if(view == VIEW_SUN_VISIBILITY){
		return vec4(select(vec3(.5), visibility.rgb, visibility.w > 0.), 1.);
	}
	//no texel yet, only the case for a few frames after a reset or a disocclusion: the albedo with a dim light
	var l = vec3(.5);
	if(lighting.w > 0.){
		let ns = loadShadingNormal(shadingNormalTexture, coord);
		var indirect = lighting.xyz;
		//not in VIEW_INDIRECT: that shows the light of the texels themselves
		if(DIRECTIONAL_LIGHTMAP && view != VIEW_INDIRECT){
			let luminance = getLuminance(indirect);
			if(luminance > 0.){
				indirect *= getRelighting(normalDepth.xyz, ns, texelLighting.gradient / luminance);
			}
		}
		//the sun with the cosine of the shading normal, so the normal maps show per pixel. Where the surface itself faces
		//away from the sun the visibility is 0, see getSeededSunVisibility in pathTrace.wgsl. Half where it has none yet.
		//Combined like combineLighting of pathTrace.wgsl
		//the parts the mix weighs, so VIEW_BENT_NORMALS and VIEW_DIRECT add up to VIEW_FULL
		let sun = getSunLighting(ns, select(vec3(.5), visibility.rgb, visibility.w > 0.));
		if(view == VIEW_INDIRECT || view == VIEW_BENT_NORMALS){
			l = indirect * (1. - uniforms.directionalProbability);
		}else if(view == VIEW_DIRECT){
			l = sun * uniforms.directionalProbability;
		}else{
			l = mix(indirect, sun, uniforms.directionalProbability);
		}
	}
	//the lighting has no albedo, see getLighting in pathTrace.wgsl
	if(view == VIEW_LIGHTING){
		return vec4(toneMap(l * uniforms.exposure), 1.);
	}
	var c = toneMap(albedo.xyz * l * uniforms.exposure);
	if(view == VIEW_HOLES && lighting.w == 0.){
		c = vec3(1., 0., 0.);
	}else if(view == VIEW_HOLES && visibility.w == 0.){
		c = vec3(1., 0., 1.);
	}
	let level = u32(levelF);
	if(view == VIEW_LEVELS){
		c = mix(c, fract(vec3(f32(level)) * vec3(.31, .57, .73)), .5);
	}
	//the tiles of the level of the pixel, and its texels as a checkerboard
	if(view == VIEW_TILES){
		let texel = getTexel(surface, level);
		let tile = texel / TILE_SIZE;
		let tileColor = vec3<f32>((vec3(tileHash(tile.x ^ tileHash(tile.y ^ tileHash(surface.id)))) >> vec3(0u, 8u, 16u)) & vec3(255u)) / 255.;
		c = mix(c, tileColor * select(.7, 1., (texel.x + texel.y) % 2u == 0u), .5);
	}
	//the pixels whose visibility is of a fine texel (see getFineTexels in updateVirtualLightmap.wgsl) in cyan, the ones
	//that trace their own shadow rays (see getPixelShadow) in orange
	if(view == VIEW_FINE_VISIBILITY){
		if(traced){
			c = mix(c, vec3(1., .5, 0.), .5);
		}else if(getPixelVisibility(surface, levelF).fine){
			c = mix(c, vec3(0., 1., 1.), .5);
		}
	}
	//without the adaptive update as VIEW_FULL
	if(ADAPTIVE_LIGHTMAP && view == VIEW_ADAPTIVE){
		c = getAdaptiveColor(c, surface, u32(indirectLevel));
	}
	if(view == VIEW_CONVERGING){
		//the visibility texel of the pixel, and its indirect texel
		let pixelVisibility = getPixelVisibility(surface, levelF).visibility;
		let indirectLevel = u32(getIndirectLevel(levelF));
		let indirectTexel = getTexel(surface, indirectLevel);
		let indirectTile = findTile(surface.id, indirectLevel, indirectTexel / TILE_SIZE);
		let visibilityConverging = pixelVisibility.a > 0. && pixelVisibility.a < uniforms.directAccumulationMax;
		let indirectConverging = indirectTile != TILE_NONE
			&& unpackLighting(lightingBuffer[getTexelIndex(indirectTile, indirectTexel)]).a < uniforms.accumulationMax;
		if(visibilityConverging || indirectConverging){
			c = mix(c, vec3(1., 1., 0.), .5);
		}
	}
	return vec4(c, 1.);
}

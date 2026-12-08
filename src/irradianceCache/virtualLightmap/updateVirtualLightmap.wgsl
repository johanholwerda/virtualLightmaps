override WORK_GROUP_SIZE_X: u32;
override WORK_GROUP_SIZE_Y: u32;
//the threads of a workgroup of trace_main
override TRACE_GROUP_SIZE: u32;
//true: a new tile takes the place of the first unused tile of its probe sequence instead of the one that was unused the
//longest, see findOrInsert
override EVICT_FIRST: bool = false;
//the threads of trace_main that count near hits, TRACE_GROUP_SIZE with ADAPTIVE_LIGHTMAP, else 1: nearSums takes no
//workgroup memory then
override NEAR_SUM_COUNT: u32 = 1u;

struct Uniforms {
	resolution : vec2<f32>,
	inverseProjection : mat4x4<f32>,
	inverseView : mat4x4<f32>,
	cameraPosition : vec3<f32>,
	frame : f32,
	//the world size of a pixel at distance 1
	pixelSize : f32,
	//lightmap texels per screen pixel, along a side
	texelsPerPixel : f32,
	//the size of the level 0 texels: 1 / the most texels per m
	texelSizeMin : f32,
	//how much the texels grow at a grazing view angle, see getLevel
	levelAngle : f32,
	lightDirection : vec3<f32>,
	//angular radius of the sun, see sampleSunDirection
	sunRadius : f32,
	directionalColor : vec3<f32>,
	modelCount : f32,
	//the first models are static and in the BVH, see traceRay
	bvhModelCount : f32,
	bounceCount : i32,
	directionalBrightness : f32,
	directionalProbability : f32,
	sampleCount : u32,
	//the paths the running average of a texel holds, see addSample
	accumulationMax : f32,
	//1: the sun or the sky moves (the day cycle), so a texel that holds accumulationMax paths keeps taking them. 0: it
	//takes no more, it is resolved. Not for a model that is dragged, see dragState
	lightChanging : u32,
	//the paths a resolved texel goes back to when the light stops changing, see refresh_main
	refreshCount : f32,
	//the paths a texel that took no samples since the last refresh goes back to, see refresh_main
	refreshCountIdle : f32,
	//1: the paths end at their first hit in the lighting the lightmap has there, see getCachedLighting
	cacheBounces : u32,
	//coarser levels that accumulate the samples too, at most ANCESTOR_LEVELS_MAX
	ancestorLevels : u32,
	//the paths of the coarser lighting a new texel starts with
	seedCount : f32,
	//the frames a tile has to be unused before another one can take its place, when there is no empty slot
	evictFrames : f32,
	searchCount : u32,
	//the threads of trace_main per cell, a divisor of TRACE_GROUP_SIZE. Follows sampleCount, see VirtualLightmap.getTraceLanes
	traceLanes : u32,
	//the frames of light a texel holds while the light changes, at every level: see getChangingSamples
	changeFrames : f32,
	//the screen height as a part of the one pixelSize is for
	pixelScale : f32,
	//the first and the last frame of the last time the light changed, the last is this frame while it does. Both 0 when
	//it never did. See getStaleFrames
	lightChangeStart : u32,
	lightChangeEnd : u32,
	//the first frame of the light that is within a tenth of the light now, 0 when it never changed more: the lighting
	//of a texel sampled before it is of another light, see isStaleBounce
	lightJumpFrame : u32,
	//the model that is dragged as a capsule: its center at the start of the drag and now, and its radius. See getDragInfluence
	dragFrom : vec3<f32>,
	dragRadius : f32,
	dragTo : vec3<f32>,
	//1: a model is dragged, see getCountMax
	dragState : u32,
	//the index of the dragged model in sceneBuffer
	dragModel : u32,
	//how far the dragged model reaches: times the part of the hemisphere of a texel it covers
	dragInfluence : f32,
	//the highest reset frame of the strokes, 0 when there is none
	dragStrokeEnd : u32,
	//the last DRAG_STROKE_COUNT drags, each as the capsule around the whole drag: A is its start and radius, B its end
	//and its reset frame, 0 for no stroke: a texel that was last sampled before that frame is reset, see resetStaleTexel.
	//The frame after the drag ended, or some frames ago for the drag that is going on
	dragStrokeA0 : vec4<f32>,
	dragStrokeB0 : vec4<f32>,
	dragStrokeA1 : vec4<f32>,
	dragStrokeB1 : vec4<f32>,
	dragStrokeA2 : vec4<f32>,
	dragStrokeB2 : vec4<f32>,
	dragStrokeA3 : vec4<f32>,
	dragStrokeB3 : vec4<f32>,
	//the model of each stroke
	dragStrokeModels : vec4<f32>,
	//1: a dragged model changes the lighting where it has influence only. 0: everywhere, see getCapsuleInfluence
	dragLocal : u32,
	//the most cells that trace in a frame, see select_main
	traceCellsMax : u32,
	//the paths a feed texel holds, 0: no feed. See getCachedLighting
	rayFeedPaths : f32,
	//the size of the feed texels in m, see getFeedLevel
	feedTexelSize : f32,
	//the part of the workgroups of trace_main whose paths feed full feed texels too, see feedRefreshing
	feedRefresh : f32,
	//changeFrames for the sun visibility of a texel, see getCountMax
	directChangeFrames : f32,
	//the levels the texels of the indirect light of a cell are coarser than those of its visibility, see getCellTexels
	indirectLevelOffset : u32,
	//accumulationMax of the visibility, in samples: a texel that holds them takes no more while the light doesn't change
	directAccumulationMax : f32,
	//the samples of visibility a resolved texel goes back to when the light stops changing, see refresh_main
	refreshVisibilityCount : f32,
	//1: the visibility has texels refineLevels levels finer where its samples vary, see getFineTexels
	refineVisibility : u32,
	//the levels below the texels of a cell its fine visibility texels go, see getFineTexels
	refineLevels : u32,
	//the sun rays of every lane of a refined cell at a pixel of its own, for the fine texels there. 0: none, the fine
	//texels only get the samples of the pixel of the cell. See getLaneTexels
	fineLaneRays : u32,
	//the fine visibility texels per pixel of the screen at most, along a side, in texels per pixel of a screen
	//referenceHeight high as texelsPerPixel: see getRefineShift
	texelsPerPixelMax : f32,
	//with ADAPTIVE_LIGHTMAP (see getAdaptiveLevel): the rms the indirect light of a level may be off a steady gradient,
	//as a part of its luminance, before the finer level is traced, see fitTexels
	adaptiveThreshold : f32,
	//and the finer level is traced where adaptiveNearRays of the paths of a cell hit within adaptiveNear texels of the
	//level, see trace_main
	adaptiveNear : f32,
	adaptiveNearRays : u32,
	//screen pixels along a side of the cells, see getCellSize in VirtualLightmap.ts
	cellSize : u32,
	//texels along the side of the lightmap, which is square
	lightmapSize : u32,
	//the tiles the lightmap has room for: the slots of tileBuffer
	tileCount : u32,
}

const DRAG_STROKE_COUNT = 4u;
//the paths a texel keeps when it is reset where a stroke has all the influence, see resetStaleTexel. Next to nothing: the
//lighting it holds can be that of the sun where there is a shadow now, many times brighter, so even a percent of it
//left in the texel shows
const DRAG_RETURN_PATHS = .25;
//a ray hit in a tile that is out of view since a stroke with more influence than this is not cached, see getCachedLighting
const DRAG_BOUNCE_INFLUENCE = .05;
//the least a surface counts as facing a dragged model, see getCapsuleInfluence
const DRAG_BOUNCE_FACING = .25;

const ANCESTOR_LEVELS_MAX = 4u;
//the highest path count of a texel while the light changes: an f16 has steps of 8 up to here, less than a sample weighs
const CHANGING_COUNT_MAX = 16384.;
//the paths a texel holds at least while the light changes, in samples
const CHANGING_SAMPLES_MIN = 4.;
//a ray hit in a texel that missed more than this many times changeFrames of the changing light is not cached, see isStaleBounce
const STALE_BOUNCE = 4.;

@group(0) @binding(0) var<uniform> uniforms : Uniforms;
//per tile slot: the checksum of the tile, 0 when empty
@group(0) @binding(1) var<storage, read_write> tileBuffer : array<atomic<u32>>;
//the frame a tile was last used in
@group(0) @binding(2) var<storage, read_write> tileTimeBuffer : array<atomic<u32>>;
/*
per tile slot TILE_SIZE x TILE_SIZE texels: running average of the lighting (rgb) and the sample count it holds (a), as 4 x f16.
2 words per texel (rg and ba, see packLighting), atomic for the lock of addTexelSample.
The lighting of the texels of the cells is their indirect light only, the light of their paths: the sun is in
texelExtraBuffer, as its visibility. The feed texels (see getCachedLighting) hold all the light of a hit point, as
the paths read it
 */
@group(0) @binding(3) var<storage, read_write> lightingBuffer : array<atomic<u32>>;
/*
per texel what lightingBuffer has no room for, at getTexelExtraIndex (virtualLightmap.wgsl):
-the sun visibility, the running average of getSeededSunVisibility (pathTrace.wgsl) and the samples it holds, packed
 by packVisibility, see addVisibilitySample. The resolve lights a pixel with it and the cosine of its own shading
 normal (see getSunLighting), so the sun shows the normal maps per pixel at any texel size, its color can change
 without the texels having to follow, and it can have a shorter history than the indirect light while the light
 changes, see getCountMax. With a count of its own: where the shadows have an edge the cells sample the visibility
 of finer texels than their own (see getFineTexels), not their indirect light. And the bit that its samples varied,
 see isVisibilityVaried. Not for the feed texels
-then with DIRECTIONAL_LIGHTMAP the gradient of the indirect light, how the irradiance changes when the normal tilts.
For the resolve to light every pixel with its own normal (see getRelighting in resolveVirtualLightmap.wgsl), so the
normal maps show at any texel size.
The irradiance at normal n is the integral of the radiance L(w) times max(n.w, 0). Tilted by a small t along the
surface it changes by t . the integral of L(w) times the part of w along the surface: light from the side a bump
leans to brightens it, the more the closer that light is to the horizon. The paths sample w with the cosine, so per
path that is its luminance times the part of w along the surface over its cosine (getLightGradient). A vector along
the surface, 0 for light that is the same from every side, 1 / the cosine along the surface for light from 1 direction.
First order only: light from 2 opposite sides (the sky above a wall and a sunlit floor below it) has little gradient,
while a bump that leans either way gets more of it.
Stored over the luminance of the lighting of the texel, so it is a running average with the same weights as the
lighting, and a count that is scaled (ageTile, capTexel, refresh_main) leaves it as it is. See packGradient in
virtualLightmap.wgsl and addTexelSample.
Atomic like lightingBuffer, written under the lock of the texel. Both are only read for a texel with paths: a texel of
a tile that took the place of another one (findOrInsert) still has the gradient of that tile here. Its visibility is
cleared then, so a feed tile, which never writes it, has none: VIEW_LIGHTMAP of the resolve adds it to all tiles
 */
@group(0) @binding(4) var<storage, read_write> texelExtraBuffer : array<atomic<u32>>;
@group(0) @binding(5) var normalDepthTexture: texture_2d<u32>;
@group(0) @binding(6) var modelTexture: texture_2d<u32>;
@group(0) @binding(7) var<storage, read> sceneBuffer : array<Model>;
//the normal with the normal maps that the paths of a cell start around, see includes/gBuffer.wgsl
@group(0) @binding(8) var shadingNormalTexture: texture_2d<u32>;
@group(0) @binding(10) var<storage, read> bvhBuffer : array<BVHNode>;
//per texel 2 words: the highest bid of the cells that sample its visibility this frame, then of the ones that trace its
//indirect light, see claim_main and getClaimIndex. Their frame is also when the texel was last sampled, see resetStaleTexel
@group(0) @binding(11) var<storage, read_write> claimBuffer : array<atomic<u32>>;
//5 lists with a slot per cell (the last one only with ADAPTIVE_LIGHTMAP), in the 1 buffer as the shader is at the limit of 10 storage buffers. See getCellSlot
//-the cells that trace paths, that won the bid of their indirect texel, x | y << 16
//-the cells that only trace the visibility of the sun, that won the bid of their visibility texel only
//-per cell the texel it bids on for its visibility this frame (a texel index of getTexelIndex), TILE_NONE when it has
// none. From claim_main to select_main and the trace passes, which then don't have to look up the texel again
//-the same for its indirect light
//-per cell the texel its paths go to, written with the bid on its indirect texel: see TraceTexel
@group(0) @binding(12) var<storage, read_write> traceCells : array<u32>;
//0 to 2 the workgroups of trace_main (x, y, z), 3 the count of its cells. Copied to the indirect buffer, which can't be
//bound as storage in the same dispatch.
//4 and 5: the cells that won the bid of their indirect texel, of the even and of the odd frames. So of this frame and
//of the previous one, which select_main uses to stay within traceCellsMax.
//6: the tile slots in use, for the log. Here as the shader is at the limit of storage buffers.
//7 the count of the cells of visibility_main, 8 to 10 its workgroups.
//12 to 15: the cells of the screen by what they did, for the debug panel (rayGraph), see stats_main
@group(0) @binding(13) var<storage, read_write> traceArgs : array<atomic<u32>, 16>;

//the frames the light changed in since a tile was last used, in lastUsed: a tile only gets samples while it is in view,
//so this is how far its lighting is behind. 0 when the light never changed, so then nothing here does anything
fn getStaleFrames(lastUsed: u32) -> f32 {
	let first = max(lastUsed, uniforms.lightChangeStart);
	return f32(max(uniforms.lightChangeEnd, first) - first);
}

/*
the lighting a texel or a feed tile last sampled in frame lastSampled holds is of a light that is no longer there, so it
is not the cached lighting of a ray hit (see getCachedLighting):
-it missed more than STALE_BOUNCE times changeFrames frames of the changing light (the day cycle)
-or it was sampled before lightJumpFrame: the light was more than a tenth off the light now (see
 VirtualLightmap.updateLightJump). The frames alone didn't tell: a quick drag of the sun under the horizon is fewer
 frames than that, and the day light the texels out of view held was 100 times the light of the night. The paths kept
 bringing it back, bounce after bounce, as light where there was none
 */
fn isStaleBounce(lastSampled: u32) -> bool {
	if(uniforms.lightChangeEnd == 0u){
		return false;
	}
	return getStaleFrames(lastSampled) > uniforms.changeFrames * STALE_BOUNCE || lastSampled < uniforms.lightJumpFrame;
}

//the surface point of the cell whose texels are looked up, for resetStaleTexel. Set by getCellTexels
var<private> cellPosition: vec3<f32>;
var<private> cellNormal: vec3<f32>;
var<private> cellModel: u32;

//the path counts of the texels of a tile times scale, at least 1 so they keep their lighting as a start. The texels then
//follow the new samples fast, and the resolve shows the coarser level until they have some (see combine). The same
//for the samples of their visibility
fn ageTile(tileIndex: u32, scale: f32) {
	let start = tileIndex * TILE_SIZE * TILE_SIZE;
	for(var t = 0u; t < TILE_SIZE * TILE_SIZE; t++){
		//blue and the count
		let ba = &lightingBuffer[(start + t) * 2u + 1u];
		let v = unpack2x16float(atomicLoad(ba));
		if(v.y > 1.){
			atomicStore(ba, pack2x16float(vec2(v.x, max(v.y * scale, 1.))));
		}
		scaleVisibilityCount(start + t, scale, 1.);
	}
}

//the sample count of the visibility of a texel times scale, at least countMin. Not atomic with the samples that are
//added meanwhile: one of them can get lost, like the lighting of ageTile
fn scaleVisibilityCount(index: u32, scale: f32, countMin: f32) {
	let word = &texelExtraBuffer[getTexelExtraIndex(index)];
	let v = atomicLoad(word);
	let count = f32((v >> 24u) & 0x7Fu);
	let scaled = max(floor(count * scale), countMin);
	if(count > scaled){
		atomicStore(word, (v & 0x80FFFFFFu) | (u32(scaled) << 24u));
	}
}

//the tile is used this frame. Most cells of a tile find it already marked: a store by all of them would queue on the 1 address.
//A tile that comes back in view after the sun moved holds the lighting of when it left: its texels count for less
//the longer ago that is, see ageTile. Only by the thread that replaces the old time.
//frame: this frame for a tile that is in view, the previous one for a tile the rays feed (see getFeedStamp)
fn markUsed(index: u32, frame: u32) {
	let last = atomicLoad(&tileTimeBuffer[index]);
	if(last >= frame){
		return;
	}
	let stale = getStaleFrames(last);
	if(last == 0u || stale <= uniforms.changeFrames){
		atomicStore(&tileTimeBuffer[index], frame);
	}else if(atomicExchange(&tileTimeBuffer[index], frame) == last){
		ageTile(index, uniforms.changeFrames / stale);
	}
}

//the slots from its first one a new tile can take the place of an unused tile in, while there still is an empty slot
//further on. See findOrInsert
const EVICT_NEAR = 4u;

/*
the slot of a tile, which is also where its texels are in lightingBuffer. Linear probing, like findOrInsert of updateSpatialHash.wgsl.
-first the search for the key, up to the first empty slot (the key is never after one: slots are only taken over, never emptied)
-not found: the empty slot, so a tile that is out of view keeps its lighting while there is room
-no empty slot: the tile of the probe sequence that was unused the longest (at least evictFrames) makes place, its lighting cleared.
 The compare exchange makes sure only 1 thread takes it. The ages are only read when the key is not found
Every cell searches its tiles every frame, and a tile at the end of the probe sequence takes searchCount loads to find.
In a lightmap that is full the tiles ended up anywhere in their sequence, half of searchCount loads on average, which
made claim_main 2.5 times slower than in an empty one. So a new tile stays near its first slot:
-an unused tile in the first EVICT_NEAR slots makes place before an empty slot further on is taken
-without an empty slot the unused ones in the first EVICT_NEAR slots go first, the rest only when there is none
So some tiles that are out of view lose their lighting before the lightmap is full.
EVICT_FIRST: the first unused tile of the sequence makes place, whatever its age over evictFrames. The tiles are then as
near their first slot as they can be, a full lightmap is as fast as an empty one (2 loads per search instead of 3).
But a tile that is out of view for a second is as likely to go as one that is for a minute.
Not the same as an EVICT_NEAR of 1: that looks at the first slot only and then takes the oldest of all the others,
which is anywhere in the sequence (4.3 loads)
 */
//stamp: the frame the tile is marked as used in, see markUsed
fn findOrInsert(surface: u32, level: u32, tile: vec2<u32>, stamp: u32) -> u32 {
	let keySlot = getTileKey(surface, level, tile);
	let key = keySlot.x;
	let frame = u32(uniforms.frame);
	var index = keySlot.y;
	var i = 0u;
	for(; i < uniforms.searchCount; i++){
		let existing = atomicLoad(&tileBuffer[index]);
		if(existing == key){
			markUsed(index, stamp);
			return index;
		}
		if(existing == 0u){
			break;
		}
		index = getNextSlot(index);
	}

	//no key, and no empty slot near: only now the ages are worth reading, so the hit path doesn't load tileTimeBuffer.
	//Scan the same slots again from the first one. With an empty slot only the near ones, else all, but the far ones
	//only when no near one can go
	let near = min(EVICT_NEAR, uniforms.searchCount);
	var evictIndex = TILE_NONE;
	var evictKey = 0u;
	if(i >= near){
		var evictAge = u32(uniforms.evictFrames);
		let scanCount = select(near, uniforms.searchCount, i >= uniforms.searchCount);
		var scanIndex = keySlot.y;
		for(var s = 0u; s < scanCount; s++){
			if(evictIndex != TILE_NONE && (EVICT_FIRST || s == near)){
				break;
			}
			let existing = atomicLoad(&tileBuffer[scanIndex]);
			if(existing == key){
				markUsed(scanIndex, stamp);
				return scanIndex;
			}
			if(existing != 0u){
				let age = frame - min(atomicLoad(&tileTimeBuffer[scanIndex]), frame);
				if(age > evictAge){
					evictAge = age;
					evictIndex = scanIndex;
					evictKey = existing;
				}
			}
			scanIndex = getNextSlot(scanIndex);
		}
	}

	//retried while the weak compare exchange fails spuriously
	if(evictIndex != TILE_NONE){
		for(var j = 0u; j < 4u; j++){
			let cmp = atomicCompareExchangeWeak(&tileBuffer[evictIndex], evictKey, key);
			if(cmp.exchanged){
				markUsed(evictIndex, stamp);
				let start = evictIndex * TILE_SIZE * TILE_SIZE;
				for(var t = 0u; t < TILE_SIZE * TILE_SIZE; t++){
					atomicStore(&lightingBuffer[(start + t) * 2u], 0u);
					atomicStore(&lightingBuffer[(start + t) * 2u + 1u], 0u);
					//the visibility too, so a feed tile has none for VIEW_LIGHTMAP of the resolve, see texelExtraBuffer
					atomicStore(&texelExtraBuffer[getTexelExtraIndex(start + t)], 0u);
				}
				return evictIndex;
			}
			//another thread inserted the same tile there
			if(cmp.old_value == key){
				markUsed(evictIndex, stamp);
				return evictIndex;
			}
			//another tile took it: the empty slot below, if there is one
			if(cmp.old_value != evictKey){
				break;
			}
		}
	}

	//the empty slot, or the next ones if other threads filled it meanwhile. A spurious failure retries the same slot:
	//skipping it would leave an empty slot before the key, where find stops
	for(; i < uniforms.searchCount; i++){
		let cmp = atomicCompareExchangeWeak(&tileBuffer[index], 0u, key);
		if(cmp.exchanged){
			atomicAdd(&traceArgs[6], 1u);
		}
		if(cmp.exchanged || cmp.old_value == key){
			markUsed(index, stamp);
			return index;
		}
		if(cmp.old_value != 0u){
			index = getNextSlot(index);
		}
	}
	return TILE_NONE;
}

fn find(surface: u32, level: u32, tile: vec2<u32>) -> u32 {
	let keySlot = getTileKey(surface, level, tile);
	let key = keySlot.x;
	var index = keySlot.y;
	for(var i = 0u; i < uniforms.searchCount; i++){
		let existing = atomicLoad(&tileBuffer[index]);
		if(existing == key){
			return index;
		}
		if(existing == 0u){
			return TILE_NONE;
		}
		index = getNextSlot(index);
	}
	return TILE_NONE;
}

//weight: the paths the sample is the average of. That of a cell is sampleCount paths, so it weighs sampleCount: the count
//is in paths, and a higher sampleCount resolves a texel in fewer frames. That of a ray is 1 path, see getIndirectPathSum.
//The count is capped at countMax, so the average keeps following changes in the scene
fn addSample(accumulated: vec4<f32>, lighting: vec3<f32>, weight: f32, countMax: f32) -> vec4<f32> {
	return vec4(mix(accumulated.rgb, lighting, weight / (accumulated.a + weight)), min(accumulated.a + weight, countMax));
}

/*
the most paths the texel of a cell holds while the light changes: the ones it gets in changeFrames frames.
With accumulationMax paths at every level the levels are behind the light by different times: a texel gets a sample in
the frames a cell picks a pixel in it, a texel of the level above gets those of the 4 texels below it. So a coarser
level followed the light 4 times faster per level, and within a level the texels that are small on screen were slower
than the large ones. The resolve blends 2 levels, so a moving shadow showed as copies of itself, the fresh one in the
blocks of the coarser texels.
Now every texel holds changeFrames frames of light: the fine texel the samples below, a coarser one 4 times that per
level (see trace_main), so they all are as far behind.
In samples, a sample of a cell is sampleCount paths. frames: changeFrames, or directChangeFrames for the sun
visibility. levelOffset: of the texel, from the level of the point: indirectLevelOffset for the indirect light, its
texels get the samples of every cell that covers them
 */
fn getChangingSamples(point: CellPoint, frames: f32, levelOffset: i32) -> f32 {
	return max(frames * getTexelRate(point, levelOffset), CHANGING_SAMPLES_MIN);
}

//the chance per frame that a cell picks a pixel in the texel levelOffset levels from the level of the point: 1 of the
//pixels of a cell per frame, and 1 cell per texel, so at most 1
fn getTexelRate(point: CellPoint, levelOffset: i32) -> f32 {
	let level = u32(max(i32(getLevel(point.worldPosition, point.n)) + levelOffset, 0));
	let toCamera = uniforms.cameraPosition - point.worldPosition;
	let d = max(length(toCamera), 1e-6);
	//the screen pixels the texel covers: less along the view direction at an angle
	let texelPixels = getTexelSize(level) * uniforms.pixelScale / (uniforms.pixelSize * d);
	let area = texelPixels * texelPixels * abs(dot(point.n, toCamera)) / d;
	return min(area / f32(uniforms.cellSize * uniforms.cellSize), 1.);
}

/*
how much the dragged model can change the lighting of the point of a cell, 0 to 1. The model is a capsule: a sphere
around it, from where it was at the start of the drag to where it is now, so what it left counts too.
-the model itself: 1, its texels move with it
-in its sun shadow, however far: 1, for every surface there and not only the ones that face the sun. The distance to
 the capsule as seen from the sun, with a margin of its radius for the bounce light around the shadow
-else the part of the hemisphere of the point the sphere covers, times dragInfluence: what it can occlude or reflect.
 That is the square of its angular size times the cosine to it. The size is added to the cosine: a floor right next to
 the model sees its center near the horizon, but not the model
 */
fn getDragInfluence(point: CellPoint) -> f32 {
	let model = unpackModelTriangle(textureLoad(modelTexture, point.coord, 0).x).x;
	return getCapsuleInfluence(point.worldPosition, point.n, model, uniforms.dragFrom, uniforms.dragTo, uniforms.dragRadius, uniforms.dragModel);
}

//the influence of a model that went from start to end on the point p with normal n of the model model, see getDragInfluence
fn getCapsuleInfluence(p: vec3<f32>, n: vec3<f32>, model: u32, start: vec3<f32>, end: vec3<f32>, r: f32, dragModel: u32) -> f32 {
	//not local: the whole scene counts as changed. Every texel in view gets the short history during the drag, and every
	//texel is reset after it, when it is next used
	if(uniforms.dragLocal == 0u || model == dragModel){
		return 1.;
	}
	let ab = end - start;
	let ap = p - start;

	let t = clamp(dot(ap, ab) / max(dot(ab, ab), 1e-8), 0., 1.);
	let toModel = ab * t - ap;
	let d = max(length(toModel), 1e-6);
	let size = min(r / d, 1.);
	//not 0 for a surface that faces away from the model: it gets the light the surfaces around it bounce, which do face it
	let facing = clamp(dot(n, toModel) / d + size, DRAG_BOUNCE_FACING, 1.);
	let occlusion = size * size * facing * uniforms.dragInfluence;

	//the same without the part along the sun direction. Whatever the normal: a surface in the shadow that faces away
	//from the sun is lit by the bounce of the ones that face it, a floor that was in the sun lights what stands on it.
	//For the same reason up to a radius outside the shadow
	let l = uniforms.lightDirection;
	var shadow = 0.;
	let flatAB = ab - l * dot(ab, l);
	let flatAP = ap - l * dot(ap, l);
	let ts = clamp(dot(flatAP, flatAB) / max(dot(flatAB, flatAB), 1e-8), 0., 1.);
	let toCaster = ab * ts - ap;
	let ahead = dot(toCaster, l);
	//only what is between the point and the sun
	if(ahead > 0.){
		let side = length(toCaster - l * ahead);
		shadow = 1. - smoothstep(r, r * 2. + ahead * uniforms.sunRadius, side);
	}
	return min(max(occlusion, shadow), 1.);
}

/*
the most influence on a point of the strokes whose reset frame is after lastSampled: the drags the lighting that was
sampled then knows nothing of, or not all. A stroke is the whole drag, and it stays after the drag
 */
fn getStrokeInfluence(p: vec3<f32>, n: vec3<f32>, model: u32, lastSampled: u32) -> f32 {
	return getStaleInfluence(getStrokeInfluences(p, n, model), lastSampled);
}

//the influence of a stroke (see getCapsuleInfluence) below which resetStaleTexel changes nothing: the cap of the count
//of a texel it is reset to, DRAG_RETURN_PATHS / its third power, is then above the most a texel can hold
//(CHANGING_COUNT_MAX), and above that of the visibility. Most cells of a view are not near a stroke
const DRAG_INFLUENCE_MIN = .025;
//the part of the frames a cell resets the 4 texels around its point instead of its own, see resetStaleTexels
const FOOTPRINT_CHANCE = .25;

//the reset frame of stroke i, 0 for no stroke, see dragStrokeB0
fn getStrokeResetFrame(i: u32) -> u32 {
	switch i {
		case 1u: { return u32(uniforms.dragStrokeB1.w); }
		case 2u: { return u32(uniforms.dragStrokeB2.w); }
		case 3u: { return u32(uniforms.dragStrokeB3.w); }
		default: { return u32(uniforms.dragStrokeB0.w); }
	}
}

//the influence of each stroke on a point, see getCapsuleInfluence: 0 for no stroke
fn getStrokeInfluences(p: vec3<f32>, n: vec3<f32>, model: u32) -> vec4<f32> {
	var influences = vec4(0.);
	for(var i = 0u; i < DRAG_STROKE_COUNT; i++){
		var a = uniforms.dragStrokeA0;
		var b = uniforms.dragStrokeB0;
		switch i {
			case 1u: { a = uniforms.dragStrokeA1; b = uniforms.dragStrokeB1; }
			case 2u: { a = uniforms.dragStrokeA2; b = uniforms.dragStrokeB2; }
			case 3u: { a = uniforms.dragStrokeA3; b = uniforms.dragStrokeB3; }
			default: {}
		}
		if(b.w > 0.){
			influences[i] = getCapsuleInfluence(p, n, model, a.xyz, b.xyz, a.w, u32(uniforms.dragStrokeModels[i]));
		}
	}
	return influences;
}

//the most of influences (of getStrokeInfluences) of the strokes whose reset frame is after lastSampled
fn getStaleInfluence(influences: vec4<f32>, lastSampled: u32) -> f32 {
	var influence = 0.;
	for(var i = 0u; i < DRAG_STROKE_COUNT; i++){
		if(getStrokeResetFrame(i) > lastSampled){
			influence = max(influence, influences[i]);
		}
	}
	return influence;
}

/*
the most paths the indirect texel of a cell holds (count), and the most samples of visibility the texel of the cell holds
(direct) and its finest fine texel (fineDirect, see getFineTexels).
levels, directLevels: they are held below their maximum, by a change of the light, and a coarser texel holds 4 times
that per level, see trace_main
 */
struct CountMax {
	count : f32,
	levels : bool,
	direct : f32,
	directLevels : bool,
	fineDirect : f32,
}

/*
-accumulationMax paths, directAccumulationMax samples of visibility: a texel that holds them is resolved and takes no more
-while the sun moves the samples of changeFrames frames, see getChangingSamples
-while a model is dragged those too, but only where it has influence: divided by the influence, so less of it is a
 longer history, up to the maximum where the texel is as without the drag. The rest of the scene stays resolved and
 traces nothing. After the drag the texels there are reset, see resetStaleTexel
The sun visibility the same with directChangeFrames: a shadow that moves is sharp and needs few samples, the indirect
light changes slowly and is noisy. With 1 history for both the shadows trailed copies of themselves, or the bounce
light was noisy.
refined: the cell bids on its finest fine visibility texel (see getFineTexels), so the texel of the cell gets the
samples of the winners of all the finest texels below it, see getDirectSamples.
traceLevel: the level above the texel of the cell that its paths go to (ADAPTIVE_LIGHTMAP, see getAdaptiveLevel), 0
without it. count is then of that texel: while the light changes the cells bid on it, it gets the samples of 1 of
its cells per frame, so it holds the samples of changeFrames frames at its own rate. Not 4 times those of the texel of
the cell per level, as an ancestor of 4 texels that each trace: it would hold 4 times the frames per level
 */
fn getCountMax(point: CellPoint, refined: bool, traceLevel: u32) -> CountMax {
	let paths = f32(uniforms.sampleCount);
	let directFrames = min(uniforms.directChangeFrames, uniforms.changeFrames);
	let offset = i32(getIndirectOffset() + traceLevel);
	if(uniforms.lightChanging != 0u){
		let direct = min(getDirectSamples(point, directFrames, refined), vec2(uniforms.directAccumulationMax));
		return CountMax(getChangingSamples(point, uniforms.changeFrames, offset) * paths, true, direct.x, true, direct.y);
	}
	var result = CountMax(uniforms.accumulationMax, false, uniforms.directAccumulationMax, false, uniforms.directAccumulationMax);
	if(uniforms.dragState == 0u){
		return result;
	}
	let influence = getDragInfluence(point);
	if(influence <= 0.){
		return result;
	}
	let count = getChangingSamples(point, uniforms.changeFrames, offset) * paths / influence;
	if(count < uniforms.accumulationMax){
		result.count = count;
		result.levels = true;
	}
	let direct = getDirectSamples(point, directFrames, refined) / influence;
	if(direct.x < uniforms.directAccumulationMax){
		result.direct = direct.x;
		result.fineDirect = min(direct.y, uniforms.directAccumulationMax);
		result.directLevels = true;
	}
	return result;
}

/*
the samples of visibility held in frames of the light, by the texel of the cell (x) and by its finest fine texel (y),
from the rate at which they get samples:
-the finest texel gets the sample of the cell that wins its bid in the frames a refined cell picks a pixel in it (see
 getTexelRate), and the lane samples of the refined cells around it (see getLaneTexels), which come to fineLaneRays
 samples per such cell: getLaneFactor times that. A level above it gets the samples of the 4 below it, see
 getLevelCountMax. At least 1 sample, not the CHANGING_SAMPLES_MIN of getChangingSamples: that times 4 per level held
 far more frames at the texel of the cell, and a moving shadow trailed behind where the shadows were refined. The same
 whether the cell itself refines or not, so all the cells that add to a fine texel hold it to the same samples
-the texel of a refined cell gets the samples of the winners of the finest texels below it, not of the lanes: 4 times
 the sample of a finest texel per level. That of a cell that doesn't refine 1 per frame at most, see getChangingSamples.
This used to be a quarter per level of the samples of the texel of the cell for the finest texel, at least 1. Those
texels get more than 1 sample per frame, so the finest held about 2 frames at refineLevels 2, and at refineLevels 3 it
held 1 sample while it got one in 1 of 9 frames (cells of 3 x 3 pixels): the edges of the shadows flickered
 */
fn getDirectSamples(point: CellPoint, frames: f32, refined: bool) -> vec2<f32> {
	let offset = i32(getIndirectOffset());
	let refine = getPointRefineLevels(getLevel(point.worldPosition, point.n));
	let fineRate = getTexelRate(point, offset - i32(refine));
	let fine = max(frames * fineRate * getLaneFactor(), 1.);
	if(refined){
		return vec2(max(frames * fineRate * exp2(2. * f32(refine)), CHANGING_SAMPLES_MIN), fine);
	}
	return vec2(getChangingSamples(point, frames, offset), fine);
}

//the samples per frame a fine texel gets as a part of those of the cell that wins its bid: 1 and the lane samples of the
//cell, which weigh fineLaneRays / traceLanes each (see getLaneWeight), so fineLaneRays together
fn getLaneFactor() -> f32 {
	return 1. + f32(uniforms.fineLaneRays);
}

//the samples a lane sample counts as, see addVisibilitySample
fn getLaneWeight() -> f32 {
	return f32(uniforms.fineLaneRays) / f32(uniforms.traceLanes);
}

//the samples the visibility texel a cell bid on holds at most: its finest fine texel when refined, else its own texel
fn getBidDirect(countMax: CountMax, refined: bool) -> f32 {
	return select(countMax.direct, countMax.fineDirect, refined);
}

//the most of a texel levels above the one of countMax (below it when negative), see CountMax. At least 1
fn getLevelCountMax(countMax: f32, changing: bool, levels: i32, limit: f32) -> f32 {
	return select(countMax, clamp(countMax * exp2(2. * f32(levels)), 1., limit), changing);
}

/*
the indirect lighting of a texel or of a sample: rgb and the path count, see lightingBuffer. gradient: the gradient of
that light (see texelExtraBuffer), not over its luminance, so it averages like the rgb does. 0 without DIRECTIONAL_LIGHTMAP
 */
struct Texel {
	lighting : vec4<f32>,
	gradient : vec3<f32>,
}

//the word of loadVisibility, with the varied bit
fn loadVisibilityWord(index: u32) -> u32 {
	return atomicLoad(&texelExtraBuffer[getTexelExtraIndex(index)]);
}

//the sun visibility of the texel at index, a texel index of getTexelIndex: rgb and the samples it holds, see texelExtraBuffer
fn loadVisibility(index: u32) -> vec4<f32> {
	return unpackVisibility(atomicLoad(&texelExtraBuffer[getTexelExtraIndex(index)]));
}

//the sign bit of the sample count of a texel, which is never negative: set while a thread adds a sample to the texel
const TEXEL_LOCK = 0x80000000u;
//the times a thread tries to get the lock of a texel before its sample is dropped
const TEXEL_LOCK_TRIES = 64u;

//the texel at index, a texel index of getTexelIndex. Without the lock bit: a locked texel would read as a negative count
fn loadLighting(index: u32) -> vec4<f32> {
	return unpackLighting(vec2(atomicLoad(&lightingBuffer[index * 2u]), atomicLoad(&lightingBuffer[index * 2u + 1u]) & ~TEXEL_LOCK));
}

/*
adds a sample to a texel and returns the texel. A texel of a coarser level gets the samples of all the finer texels below it
in the same frame, 4 per level: as a plain read and write most of them got lost, the threads read the same count and the
last write won. So the texel is locked for the update, with the sign bit of its count.
The update is inside the loop, in the branch of the thread that got the lock: the threads of a workgroup run in step, so
one that leaves the loop with the lock waits there until the others leave it too, which they don't without the lock.
A new texel starts from prior, the texel of the level above, as at most seedCount paths. A texel that was filled from
a coarser level (TEXEL_FILLED, see fillTexel) starts from that lighting the same way: it is traced from now on, and
its fill counted as many paths as the coarser level has, which the first samples would hardly move. The sample clears
the flag, TEXEL_NEAR stays, and is set by near (see trace_main): under the lock, a sample of another cell stores the word.
When the lock is not got the sample is dropped and prior is returned.
weight: the paths of the sample, countMax: the paths the texel holds at most, see addSample.
withGradient: the gradient of the sample goes in texelExtraBuffer too, see Texel
 */
fn addTexelSample(index: u32, sample: Texel, weight: f32, prior: Texel, countMax: f32, withGradient: bool, near: bool) -> Texel {
	let rg = &lightingBuffer[index * 2u];
	let ba = &lightingBuffer[index * 2u + 1u];
	let gradientIndex = getTexelExtraIndex(index) + 1u;
	var result = prior;
	for(var i = 0u; i < TEXEL_LOCK_TRIES; i++){
		let unlocked = atomicLoad(ba) & ~TEXEL_LOCK;
		if(atomicCompareExchangeWeak(ba, unlocked, unlocked | TEXEL_LOCK).exchanged){
			let rgOld = atomicLoad(rg);
			var texel = Texel(unpackLighting(vec2(rgOld, unlocked)), vec3(0.));
			if(withGradient){
				texel.gradient = unpackGradient(atomicLoad(&texelExtraBuffer[gradientIndex])) * getLuminance(texel.lighting.rgb);
			}
			if(texel.lighting.a == 0. && prior.lighting.a > 0.){
				texel = Texel(vec4(prior.lighting.rgb, min(prior.lighting.a, uniforms.seedCount)), prior.gradient);
			}else if(ADAPTIVE_LIGHTMAP && (unlocked & TEXEL_FILLED) != 0u){
				texel.lighting.a = min(texel.lighting.a, uniforms.seedCount);
			}
			//the weight of the sample in the average, see addSample
			let t = weight / (texel.lighting.a + weight);
			texel.lighting = addSample(texel.lighting, sample.lighting.rgb, weight, countMax);
			let packed = packLighting(texel.lighting);
			if(withGradient){
				texel.gradient = mix(texel.gradient, sample.gradient, t);
				//over the luminance as it is stored
				let luminance = getLuminance(unpackLighting(packed).rgb);
				atomicStore(&texelExtraBuffer[gradientIndex], packGradient(select(vec3(0.), texel.gradient / luminance, luminance > 0.)));
			}
			var rgFlags = 0u;
			if(ADAPTIVE_LIGHTMAP){
				rgFlags = (rgOld & TEXEL_NEAR) | select(0u, TEXEL_NEAR, near);
			}
			atomicStore(rg, packed.x | rgFlags);
			//the count is positive, so this releases the lock. Without TEXEL_FILLED: the texel is traced now
			atomicStore(ba, packed.y & ~TEXEL_LOCK);
			result = texel;
			break;
		}
	}
	return result;
}

//the times addVisibilitySample tries to swap in its sample before it is dropped
const VISIBILITY_TRIES = 16u;

//how far a channel of a sample of visibility is from the mean of the samples before it for the texel to be varied,
//see addVisibilitySample. A sample is the mean of traceLanes sun rays from 1 point: in a penumbra that is wider than
//the texel the samples are close to their mean, at the edge of a shadow they are 0 or 1
const VISIBILITY_VARIED_STEP = .25;
//how far from 0 and 1 the channels of the visibility of a texel are not all shadow or all light: a rounding step and
//a half of packVisibility
const VISIBILITY_UNIFORM = 1.5 / 255.;

/*
adds a sample of sun visibility (rgb, see getSeededSunVisibility) to a texel and returns its visibility, rgb and the
samples it holds. The visibility is 1 word, so no lock like addTexelSample: a compare exchange, which tries again with
the word another thread wrote meanwhile.
A new texel starts from prior, the visibility of the texel of the level above, as at most getVisibilitySeed samples.
Not when its first sample is VISIBILITY_VARIED_STEP or more from prior (a sample of a cell, see weight): the coarser
texel is mostly light where this one is in shadow, or the other way. Its samples can be of another part of it, from a
view of before: the coarse texels of the floor of a colonnade of Sponza, filled from the courtyard, held the sunlit
floor between the columns. The texels of the hallway behind, seen after the camera went there, started from that and
kept getVisibilitySeed / directAccumulationMax of it once resolved: a few percent of the sun in the shadow, which is
many times the bounce light there, as bright speckled patches on the floor. The seed is for a texel that is as its
coarser one, so a first sample that differs that much replaces it. Medium, 1080p: none of those patches left, at
low a spot of a few hundred pixels of the 4600
countMax: the samples it holds at most, also before the sample is added: when the light starts to change a resolved
texel holds directAccumulationMax, and its first sample of the changing light weighed 1 of those, so a moving shadow
started behind. Returns prior when the sample is dropped.
The varied bit (isVisibilityVaried) is set by a sample that is VISIBILITY_VARIED_STEP or more from the mean of the
samples before it: the visibility is not the same over the texel, its cells refine it (see getFineTexels). Cleared
when the texel is all light or all shadow again, the edge moved on. The mean was the test before: not 0 and not 1. But
the shadow through the curtains is the same over a texel while it is neither, those texels were refined for nothing.
weight: the samples the sample counts as, its sun rays as a part of traceLanes: 1 for the sample of a cell, less for a
lane sample (see getLaneTexels). The count is whole, so a part of 1 adds 1 with that chance, the salt of the thread
apart: the count goes up by the weight on average, and stays in samples of traceLanes rays, as directAccumulationMax and
the resolve take it. A sample of 1 ray that counted as 1 converged a fine texel with an eighth of the rays: about twice
the noise of the texels of the cells, and the resolve stopped leaning on the coarser level after a few frames.
A sample that weighs less than 1 doesn't set the varied bit: 1 ray or a few are 0 or 1 in any penumbra, far from the
mean, while the step is for the mean of traceLanes rays
 */
fn addVisibilitySample(index: u32, sample: vec3<f32>, prior: vec4<f32>, countMax: f32, weight: f32, salt: u32) -> vec4<f32> {
	let word = &texelExtraBuffer[getTexelExtraIndex(index)];
	var old = atomicLoad(word);
	//from the texel and the frame. The same for the 3 channels: apart they rounded a grey visibility to a color, which
	//showed as colored speckles in the penumbras. A golden ratio step per frame from a random start per texel, not white
	//noise: every write rounds, and the errors of white noise add up over the writes like a random walk. A lane sample
	//(weight 1 / 8) moves the average by a fraction of a step of the 8 bits, so a fine texel takes 8 times the writes:
	//its noise was half again that of the texels of the cells, about 1.5% in the penumbras. The steps of the golden
	//ratio are spread evenly, so the errors of the writes of successive frames cancel out
	let dither = vec3(f32((tileHash(index) + u32(uniforms.frame) * 2654435769u) >> 8u) / 16777216.);
	//for the whole count, see weight
	let countDither = f32(tileHash(index ^ tileHash(u32(uniforms.frame) ^ tileHash(salt ^ 0x85EBCA6Bu))) >> 8u) / 16777216.;
	for(var i = 0u; i < VISIBILITY_TRIES; i++){
		var v = unpackVisibility(old);
		var varied = isVisibilityVaried(old) && v.a > 0.;
		if(v.a == 0. && prior.a > 0. && (weight < 1. || all(abs(sample - prior.rgb) < vec3(VISIBILITY_VARIED_STEP)))){
			v = vec4(prior.rgb, min(prior.a, getVisibilitySeed()));
		}
		if(weight >= 1. && v.a > 0. && any(abs(sample - v.rgb) >= vec3(VISIBILITY_VARIED_STEP))){
			varied = true;
		}
		let count = min(v.a, max(countMax - weight, 0.));
		v = vec4(mix(v.rgb, sample, weight / (count + weight)), floor(count + weight + countDither));
		if(all(v.rgb <= vec3(VISIBILITY_UNIFORM)) || all(v.rgb >= vec3(1. - VISIBILITY_UNIFORM))){
			varied = false;
		}
		let packed = packVisibility(v, dither, varied);
		let cmp = atomicCompareExchangeWeak(word, old, packed);
		if(cmp.exchanged){
			//as it is stored, for the prior of the finer texels
			return unpackVisibility(packed);
		}
		old = cmp.old_value;
	}
	return prior;
}

//the samples of the visibility of the texel of the level above that a new texel starts with: seedCount is in paths
fn getVisibilitySeed() -> f32 {
	return select(0., max(round(uniforms.seedCount / f32(uniforms.sampleCount)), 1.), uniforms.seedCount > 0.);
}

//the feed texel of the hit point of the last getCachedLighting that found no lighting in the tiles of the cells.
//feedOn: there is a feed (rayFeedPaths), the rest is only set then
var<private> feedOn: bool;
//what the feed texel holds, alpha 0 when it has no paths or no tile yet
var<private> feedLighting: vec4<f32>;
//the lighting changes at the hit point now: the sun moves, or a dragged model is near
var<private> feedChanging: bool;
//its face and its tile (TILE_NONE when it has none yet), see getFeedTexel
var<private> feedSurface: Surface;
var<private> feedTile: u32;

/*
the paths of this workgroup all feed the texel of their first hit, also when it is full: set by trace_main for
feedRefresh of the workgroups, others every frame. So a full texel keeps following the lighting of the texels its
paths end in: its first samples are from when the feed around it was still empty, with less bounce light.
Per workgroup and not per path: a path that feeds takes 1 or 2 rays more, and the threads of a workgroup wait on the
one that takes the most. A few of those paths in every workgroup made all of them take those steps, nearly empty. Now
they are together, in workgroups where every thread has them
 */
var<private> feedRefreshing: bool;

/*
the last getCachedLighting found a texel whose visibility varied (isVisibilityVaried): the edge of a shadow goes
through it, so the mean of its visibility is not that of the hit point. It returned the indirect light of the texel
only, and the path traces the sun at the hit itself, see getIndirectPathSum: with the chance directionalProbability
a sun ray, else the indirect light, which is the combineLighting of the 2 on average.
The texel can be up to ancestorLevels coarser than the level of the hit, and filled from another view, which saw
another part of it: the coarse texels of a colonnade of Sponza, filled from the courtyard, had the sunlit floor and
columns between the arches, and the paths of the hallway behind took that sun as bounce light where the hit point
was in shadow. Bright smudges on its vaults, and the hallway half again as bright as the path traced reference,
for good: the texels there were resolved. 1080p, the hallway after the camera came from the start view: its mean went
from 1.5 to 1.25 times the reference (12 bounces) at medium, the vaults from 1.65 to 1.25, and the smudges were gone;
at high from 1.35 to 1.15, at low from 1.6 to 1.2. The sun rays are only of the paths that hit such a texel
 */
var<private> cachedSunTraced: bool;

//ADAPTIVE_LIGHTMAP: the paths of getIndirectPathSum whose first ray hits within pathNearDistance, counted in
//pathNearHits. Set by trace_main, 0 without it: no path is near then
var<private> pathNearDistance: f32;
var<private> pathNearHits: u32;

//the frame a feed tile is marked as used in, see markUsed: the previous one, so it is not replaced by another tile for
//evictFrames, like a tile that is in view
fn getFeedStamp() -> u32 {
	return max(u32(uniforms.frame), 1u) - 1u;
}

/*
the lighting the lightmap has at a hit point: the texel at the level the camera sees it at, not a coarser one when that
has none. A texel holds the mean of the pixels that sampled it, and a coarse one that the camera saw part of holds that
part: in Sponza the ones at the arcades seen from the start view hold the light of their side of the courtyard. Paths
from the gallery after the camera went there hit their dark side, and the gallery stayed 1.23 times the reference (24
bounces) at low and medium, 1.17 at high; with this 1.15 and 1.1. A reset there 0.75 -> 0.87 times at low, 0.83 -> 0.91
at medium, 0.87 -> 0.91 at high: those texels bring the paths of a reset to an end before the cache has their bounces.
The same GPU time with the day cycle on.
The lightmap is a radiance cache for the paths of getIndirectPathSum, like the hash map of updateSpatialHash.wgsl.
The model of the hit is hitModelIndex of rayTraceScene.wgsl.
A texel that is out of view gets no samples of the cells, so after the light changed it holds the light of when it left:
the bounce light of what is behind the camera would stay that of an earlier time of the day. Such a texel is no hit, see
isStaleBounce. Per texel by the frame of its claim, the frame it was last sampled in (see getLastSampled), not per tile:
a tile in view has texels that are not, the underside of a sphere next to its top. Those kept the bounce of the sunlit
floor after the sun went down, and lit the floor under the sphere red with it.
A texel whose visibility varied returns its indirect light only, the path traces the sun: see cachedSunTraced.

The feed (rayFeedPaths): the cells only fill the tiles of what is in view, so a path that hits something else found
no lighting and went on for up to bounceCount bounces. The feed is a second set of tiles that the rays fill
themselves, for the hit points the tiles of the cells have nothing for. See getIndirectPathSum for how.
-in tiles of their own (FEED_LEVEL): a texel of a tile of the cells that the camera doesn't see (behind an edge, next
 to one that is seen) would hold the few noisy paths of the rays, and the resolve blends it with its neighbours
-at 1 level for the whole scene, see getFeedLevel: the level of the cells follows the distance to the camera, so a
 surface would get other feed tiles whenever the camera moves, each starting empty
When the tiles of the cells have no lighting this returns none, and sets the feed texel of the hit point: feedOn and
the vars with it. A feed tile is kept while rays look at it, and a stale one is reset
 */
fn getCachedLighting(p: vec3<f32>, n: vec3<f32>) -> vec4<f32> {
	feedOn = false;
	cachedSunTraced = false;
	if(uniforms.cacheBounces == 0u){
		return vec4(0.);
	}
	let surface = getSurface(hitModelIndex, hitTriangle, p, n);
	//the level of the indirect light of a cell that sees it, see getCellTexels. The visibility of the same texel: it is
	//coarser than that of the cell, but this is bounce light
	let level = u32(getLevel(p, n)) + getIndirectOffset();
	//only read when the light changed or a model was dragged: the times of the tiles of the cells are written by
	//claim_main, not in this pass
	let checkTime = uniforms.lightChangeEnd != 0u || uniforms.dragStrokeEnd != 0u;
	let hitTexel = getTexel(surface, level);
	let tileIndex = find(surface.id, level, hitTexel / TILE_SIZE);
	if(tileIndex != TILE_NONE){
		let texelIndex = getTexelIndex(tileIndex, hitTexel);
		var stale = false;
		if(checkTime){
			let lastSampled = getLastSampled(getClaimIndex(texelIndex, CLAIM_INDIRECT));
			//or not sampled since a drag that changed the lighting here, see resetStaleTexel. Per texel too: the floor
			//under a dragged sphere is in a tile in view, but has no pixels
			stale = isStaleBounce(lastSampled) ||
				(lastSampled < uniforms.dragStrokeEnd && getStrokeInfluence(p, n, hitModelIndex, lastSampled) > DRAG_BOUNCE_INFLUENCE);
		}
		let lighting = loadLighting(texelIndex);
		let visibilityWord = loadVisibilityWord(texelIndex);
		let visibility = unpackVisibility(visibilityWord);
		//both, else the feed
		if(!stale && lighting.a > 0. && visibility.a > 0.){
			//the sun is traced at the hit point, see cachedSunTraced
			if(isVisibilityVaried(visibilityWord)){
				cachedSunTraced = true;
				return lighting;
			}
			//its indirect light and its sun, combined like the paths combine them (see combineLighting in
			//pathTrace.wgsl). The cosine of the hit normal: the rays don't see the normal maps
			let sun = getSunLighting(n, visibility.rgb);
			return vec4(combineLighting(lighting.rgb, sun), lighting.a);
		}
	}
	if(uniforms.rayFeedPaths <= 0.){
		return vec4(0.);
	}

	feedOn = true;
	feedSurface = surface;
	feedLighting = vec4(0.);
	feedChanging = uniforms.lightChanging != 0u;
	if(!feedChanging && uniforms.dragState != 0u){
		feedChanging = getCapsuleInfluence(p, n, hitModelIndex, uniforms.dragFrom, uniforms.dragTo, uniforms.dragRadius, uniforms.dragModel) > DRAG_BOUNCE_INFLUENCE;
	}
	let feedLevel = getFeedLevel();
	let texel = getTexel(surface, feedLevel);
	feedTile = find(surface.id, feedLevel | FEED_LEVEL, texel / TILE_SIZE);
	if(feedTile == TILE_NONE){
		return vec4(0.);
	}
	if(checkTime){
		let used = atomicLoad(&tileTimeBuffer[feedTile]);
		var stale = isStaleBounce(used);
		if(!stale && used < uniforms.dragStrokeEnd){
			stale = getStrokeInfluence(p, n, hitModelIndex, used) > DRAG_BOUNCE_INFLUENCE;
		}
		//its texels keep their lighting as a start, as 1 path. Only by the thread that replaces the old time
		if(stale && atomicExchange(&tileTimeBuffer[feedTile], getFeedStamp()) == used){
			ageTile(feedTile, 0.);
		}
	}
	//the tile stays while rays look at it
	markUsed(feedTile, getFeedStamp());
	feedLighting = loadLighting(getTexelIndex(feedTile, texel));
	return vec4(0.);
}

//the feed texel of the hit point of the last getCachedLighting, which set feedOn, to add a sample to. Its tile is added
//when it is not in the lightmap yet. TILE_NONE when the lightmap is full there
fn getFeedTexel() -> u32 {
	let feedLevel = getFeedLevel();
	let texel = getTexel(feedSurface, feedLevel);
	var tileIndex = feedTile;
	if(tileIndex == TILE_NONE){
		tileIndex = findOrInsert(feedSurface.id, feedLevel | FEED_LEVEL, texel / TILE_SIZE, getFeedStamp());
	}
	return select(getTexelIndex(tileIndex, texel), TILE_NONE, tileIndex == TILE_NONE);
}

/*
the sum of the paths first, first + stride, first + 2 * stride.. of the sampleCount paths of getIndirectLighting: the paths
of getIndirectPath of pathTrace.wgsl, but as 1 loop over the rays of all of them instead of a loop over the bounces in a
loop over the paths. Around the shading normal ns from the surface of n, like getShadedLighting.
The threads of a wave wait at the end of a loop on the ones that are still in it. Most paths end at their first hit, in
the cache, so in the loop over the bounces all of them waited on the few that go on. Here a thread whose path ended
starts on its next path in the same step, while the others bounce.
The sun ray of a hit is a step of the loop too, a traceRay with anyHit, so nothing waits on it.
Keep this the only traceRay call site of the loop, like sampleRay: use the one or the other in a shader.

A path ends at the first hit that the tiles of the cells have lighting for (getCachedLighting), or with its sun ray
there when the visibility of that texel varied (cachedSunTraced). Where they have none:
-without the feed (rayFeedPaths 0) it goes on like sampleRay, for up to bounceCount bounces
-with the feed it is at most 2 rays and a sun ray, whatever bounceCount:
 1 the first hit ends in its feed texel, with the chance of the part of rayFeedPaths paths that texel holds. Else the
   path feeds it: it goes on for 1 more ray (the sun sample with directionalProbability, else a bounce), and the light
   that brings to the hit, without its albedo, is added to the texel as a sample of 1 path. Like the paths of a cell are
   for the texel of the cell. A full texel is still fed by the workgroups that refresh (feedRefreshing), and by all
   paths while the light changes there. The tile of the texel is added here
 2 the second hit ends in its feed texel when that holds anything, however few paths: the noise averages out in the
   texel of the first hit. Else in its sun light only, the sun ray times directionalProbability, without a bounce.
   No tile is added here: the feed is what the surfaces in view see, not the whole scene
 So the light of a surface that neither the camera nor a surface in view sees is its sun light only, the rest has all
 its bounces: a feed texel is fed by paths that end in the other texels, over the frames
With DIRECTIONAL_LIGHTMAP it also adds the gradients of the paths (see texelExtraBuffer) to pathGradients[gradientSlot]:
in workgroup memory, and with the direction of the first ray of a path again at its end. Kept in registers through the
loop, the sum and that direction made trace_main 1.17 times slower
 */
fn getIndirectPathSum(p: vec3<f32>, n: vec3<f32>, ns: vec3<f32>, seed: vec2<u32>, first: u32, stride: u32, sampleCount: u32, gradientSlot: u32) -> vec3<f32>{
	var sum = vec3(0.);
	if(first >= sampleCount || uniforms.bounceCount <= 0){
		return sum;
	}
	let sunColor = uniforms.directionalColor * uniforms.directionalBrightness;
	var i = first;
	var ro = p + n * MIN_DIST;
	var rd = getShadedDirection(n, ns, seed, i, sampleCount);
	var col = vec3(1.);
	var bounce = 0;
	//the ray is the sun ray of the last hit of the path
	var sunRay = false;
	//the texel the path feeds, and what the path lets through from that hit on: col without what is before it
	var feedTexel = TILE_NONE;
	var feedCol = vec3(1.);
	//the ray is the first one of its path, see pathNearHits
	var firstRay = true;

	loop {
		let hit = traceRay(ro + rd * MIN_DIST, rd, sunRay);
		let hitPoint = ro + rd * hit.distance;
		//a miss is MAX_DIST away
		if(ADAPTIVE_LIGHTMAP && firstRay && hit.distance < pathNearDistance){
			pathNearHits++;
		}
		firstRay = false;
		let sky = isSky(hitPoint);
		//the curtains it passed through, also on the way to the sky or the sun
		col *= hit.transmission;
		feedCol *= hit.transmission;
		var ended = true;
		//the light the path ends in
		var light = vec3(0.);
		if(sunRay){
			//col has the cosine at the hit
			if(sky){
				light = sunColor;
			}
		}else if(sky){
			light = hit.color;
		}else{
			let hitNormal = hit.normal;
			col *= hit.color;
			feedCol *= hit.color;
			let cached = getCachedLighting(hitPoint, hitNormal);
			if(cached.a > 0. && !cachedSunTraced){
				light = cached.rgb;
			}else{
				let r = hash44ff(vec4(hitPoint, f32(i)));
				//the path goes on with a sun ray that counts for this much, or with a bounce
				var sunWeight = 0.;
				var bounces = false;
				if(cached.a > 0.){
					//the indirect light of the texel, or its sun traced, see cachedSunTraced
					if(r.z < uniforms.directionalProbability){
						sunWeight = 1.;
					}else{
						light = cached.rgb;
					}
				}else if(!feedOn){
					if(r.z < uniforms.directionalProbability){
						sunWeight = 1.;
					}else{
						bounce++;
						bounces = bounce < uniforms.bounceCount;
					}
				}else if(bounce == 0){
					var endChance = 0.;
					if(!feedChanging && !feedRefreshing){
						endChance = feedLighting.a / uniforms.rayFeedPaths;
					}
					if(r.w < endChance){
						light = feedLighting.rgb;
					}else{
						feedTexel = getFeedTexel();
						feedCol = vec3(1.);
						if(r.z < uniforms.directionalProbability){
							sunWeight = 1.;
						}else{
							bounce = 1;
							bounces = true;
						}
					}
				}else if(feedLighting.a > 0.){
					light = feedLighting.rgb;
				}else{
					sunWeight = uniforms.directionalProbability;
				}

				if(sunWeight > 0.){
					let l = sampleSunDirection(r.xy);
					let cosine = dot(hitNormal, l);
					//a hit that faces away from the sun gets no sun ray
					if(cosine > 0.){
						col *= cosine * sunWeight;
						feedCol *= cosine * sunWeight;
						ro = hitPoint + hitNormal * MIN_DIST;
						rd = l;
						sunRay = true;
						ended = false;
					}
				}else if(bounces){
					ro = hitPoint;
					rd = cosWeightedRandomHemisphereDirection(hitNormal, r.xy);
					ended = false;
				}
			}
		}

		if(ended){
			sum += col * light;
			if(DIRECTIONAL_LIGHTMAP){
				pathGradients[gradientSlot] += getLightGradient(n, getShadedDirection(n, ns, seed, i, sampleCount)) * getLuminance(col * light);
			}
			if(feedTexel != TILE_NONE){
				addTexelSample(feedTexel, Texel(vec4(feedCol * light, 0.), vec3(0.)), 1., Texel(vec4(0.), vec3(0.)), uniforms.rayFeedPaths, false, false);
				feedTexel = TILE_NONE;
			}
			i += stride;
			if(i >= sampleCount){
				break;
			}
			ro = p + n * MIN_DIST;
			rd = getShadedDirection(n, ns, seed, i, sampleCount);
			col = vec3(1.);
			bounce = 0;
			sunRay = false;
			firstRay = true;
		}
	}
	return sum;
}


//the pixel a cell samples this frame and the surface point it shows. valid is false for the sky and outside the screen
struct CellPoint {
	valid : bool,
	coord : vec2<u32>,
	worldPosition : vec3<f32>,
	//the smooth normal: the texels, and the surface the paths start from
	n : vec3<f32>,
	//with the normal maps: what the paths start around, see getShadedLighting in pathTrace.wgsl
	shadingNormal : vec3<f32>,
}

fn getCellPoint(cellID: vec2<u32>) -> CellPoint {
	//not the first 2 numbers of the hash, which were the white noise of the paths when the cell was their seed
	let rand = hash34uf(vec3<u32>(cellID, u32(uniforms.frame))).zw;
	//random pixel in the cell, the same one in every pass of the frame
	return getPixelPoint(cellID * uniforms.cellSize + vec2<u32>(rand * f32(uniforms.cellSize)));
}

//the surface point of the pixel at coord, see CellPoint
fn getPixelPoint(coord: vec2<u32>) -> CellPoint {
	var point: CellPoint;
	point.valid = false;
	point.coord = coord;
	if(point.coord.x >= u32(uniforms.resolution.x) || point.coord.y >= u32(uniforms.resolution.y)){
		return point;
	}

	let normalDepth = loadNormalDepth(normalDepthTexture, point.coord);
	point.n = normalDepth.xyz;
	point.shadingNormal = loadShadingNormal(shadingNormalTexture, point.coord);
	let uv = (vec2<f32>(point.coord) + .5) / uniforms.resolution;
	point.worldPosition = depthToPosition(normalDepth.w, uv * 2. - 1.);
	//the sky gets no texels, it is drawn directly (see resolveVirtualLightmap.wgsl)
	point.valid = !isSky(point.worldPosition);
	return point;
}

//the most levels the texels of a cell are coarser than the level of its pixel, see getCellTexels
const INDIRECT_LEVEL_OFFSET_MAX = 2u;
//the texels of getCellTexels at most
const CELL_LEVELS_MAX = ANCESTOR_LEVELS_MAX + 1u;
//the most levels getFineTexels goes below the texels of a cell
const REFINE_LEVELS_MAX = 3u;

//indirectLevelOffset, within INDIRECT_LEVEL_OFFSET_MAX
fn getIndirectOffset() -> u32 {
	return min(uniforms.indirectLevelOffset, INDIRECT_LEVEL_OFFSET_MAX);
}

//the levels of getCellTexels: the texel of the cell and ancestorLevels above it
fn getCellLevels() -> u32 {
	return min(uniforms.ancestorLevels, ANCESTOR_LEVELS_MAX) + 1u;
}

//the levels of getFineTexels at most, 0 without refineVisibility. See getPointRefineLevels for those of a point
fn getRefineLevels() -> u32 {
	return select(0u, clamp(uniforms.refineLevels, 1u, REFINE_LEVELS_MAX), uniforms.refineVisibility != 0u);
}

/*
the levels the finest fine texels are below the texels of the cells, fractional: getRefineLevels, less where the fine
texels would be smaller than texelsPerPixelMax allows, as the shift of the sun detail of MapWorld (SunDetail.getShift).
The texels of the cells are indirectLevelOffset levels coarser than texelsPerPixel, a level finer is twice the texels
along a side: at the quality max (texelsPerPixel .35) refineLevels 3 made texels of .35 to .7 pixels at 1080p, 2 to 8
per pixel, which the resolve can't show: 4 times the tiles and a quarter of the samples per texel of refineLevels 2 for
nothing. Fractional as the level of a point is, see getPointRefineLevels. The same as getRefineShift of
resolveVirtualLightmap.wgsl
 */
fn getRefineShift() -> f32 {
	let cap = f32(getIndirectOffset()) + log2(uniforms.texelsPerPixelMax / uniforms.texelsPerPixel);
	return clamp(cap, 0., f32(getRefineLevels()));
}

//the levels of getFineTexels of a point at levelF, at most getRefineLevels: down to the level getRefineShift below the
//one of its texels, rounded down as the level of the texels is. So the texels of the finest level are those of the
//shift or up to twice as fine, and the resolve blends the 2 levels around it (see getVisibilityLevel)
fn getPointRefineLevels(levelF: f32) -> u32 {
	let offset = getIndirectOffset();
	let level = u32(levelF) + offset;
	let finest = u32(max(levelF + f32(offset) - getRefineShift(), 0.));
	return min(level - min(finest, level), getRefineLevels());
}

/*
the texels of the point of a cell, as texel indices of getTexelIndex, TILE_NONE where the lightmap is full: at
indirectLevelOffset levels coarser than the level of its pixel, and the first levelCount of those above it, at most
getCellLevels. Its indirect light and its visibility: the indirect light changes slower over a surface than the shadows
of the sun, so its texels can be larger. Its paths are most of the cost of a texel, a level coarser is a quarter of the
texels, so of the paths. The visibility where it is the same over a texel the same, so it can share them: where it
changes its fine texels are finer, see getFineTexels.
The level of the pixel itself got no tiles: those were a texel of visibility, the same as the coarser one where it
doesn't change, and most of the tiles (4 times those of the level above).
insert: claim_main adds the tiles that don't exist yet and marks them used, the trace passes only find them
 */
fn getCellTexels(point: CellPoint, insert: bool, levelCount: u32) -> array<u32, CELL_LEVELS_MAX> {
	//only tiles with a pixel in view get a slot, so a large face (a floor) takes no more of the lightmap than what is seen of it
	let model = unpackModelTriangle(textureLoad(modelTexture, point.coord, 0).x);
	let surface = getSurface(model.x, model.y, point.worldPosition, point.n);
	let levelF = getLevel(point.worldPosition, point.n);
	let level = u32(levelF) + getIndirectOffset();
	cellRefineLevels = getPointRefineLevels(levelF);
	cellPosition = point.worldPosition;
	cellNormal = point.n;
	cellModel = model.x;
	cellSurface = surface;
	cellLevel = level;
	var indices: array<u32, CELL_LEVELS_MAX>;
	for(var i = 0u; i < CELL_LEVELS_MAX; i++){
		indices[i] = TILE_NONE;
	}
	for(var i = 0u; i < levelCount; i++){
		let texel = getTexel(surface, level + i);
		var tileIndex: u32;
		if(insert){
			tileIndex = findOrInsert(surface.id, level + i, texel / TILE_SIZE, u32(uniforms.frame));
		}else{
			tileIndex = find(surface.id, level + i, texel / TILE_SIZE);
		}
		indices[i] = select(getTexelIndex(tileIndex, texel), TILE_NONE, tileIndex == TILE_NONE);
	}
	return indices;
}

//the face and the level of the texel of the cell of the last getCellTexels, and the levels of its fine texels (see
//getPointRefineLevels), for getFineTexels
var<private> cellSurface: Surface;
var<private> cellLevel: u32;
var<private> cellRefineLevels: u32;

/*
the fine visibility texels of the point of the cell of the last getCellTexels: a level below its texel (index 0) down
to getRefineLevels below it, so at up to 8 times the resolution, as texel indices of getTexelIndex. TILE_NONE where
there is none.
The visibility of the sun is sharp where it changes, at the edges of the shadows, and the same everywhere else. So
only where the visibility texel of a cell varied (isVisibilityVaried) claim_main adds the tiles of its fine texels
(insert), all of them so the levels in between have samples for the resolve, and the cell bids on the finest. A cell
of a texel that didn't vary adds its samples to its fine texels too where those tiles are there, so a fine tile has no
holes and follows the light as the texels of its level do. It gets a sample only when it wins the bid of the texel of
its level though, and no lane samples (see LaneTexels): in a wide soft penumbra, where the samples vary over some
texels and not over others by their noise alone, its fine texels are behind a moving sun next to the fresh ones of the
refined cells. The texels of a fine tile are those of its level, also of the cells that are that close. Only the cells
of a varied texel mark the tiles as used: once the shadows moved away from them, they go like a tile that is out of
view.
The resolve reads the visibility getRefineLevels below the texels of the pixel, and where the fine texels have no
samples it is the coarser ones, see getVisibilityLevel in resolveVirtualLightmap.wgsl
 */
fn getFineTexels(insert: bool) -> array<u32, REFINE_LEVELS_MAX> {
	var indices: array<u32, REFINE_LEVELS_MAX>;
	let levels = cellRefineLevels;
	for(var i = 0u; i < REFINE_LEVELS_MAX; i++){
		indices[i] = TILE_NONE;
		if(i >= levels || cellLevel <= i){
			continue;
		}
		let level = cellLevel - 1u - i;
		let texel = getTexel(cellSurface, level);
		var tileIndex: u32;
		if(insert){
			tileIndex = findOrInsert(cellSurface.id, level, texel / TILE_SIZE, u32(uniforms.frame));
		}else{
			tileIndex = find(cellSurface.id, level, texel / TILE_SIZE);
		}
		indices[i] = select(getTexelIndex(tileIndex, texel), TILE_NONE, tileIndex == TILE_NONE);
	}
	return indices;
}

/*
the cell of the last getCellTexels refines its visibility, see getFineTexels: one of the 4 texels the resolve
interpolates at its point at the level of its texels varied, not only the texel the point is in. The bilinear
footprint of a pixel next to a varied texel reaches into it: a cell whose own texel was all shadow refined nothing,
its pixels fell back to the texels of its level, and those blended in the grey of the edge texel next to them. Bites
of light into the edge of a shadow, along the outline of the fine tiles. Worse after the camera moved: the texels of
the new levels are resolved, they take no samples, so they don't get the varied bit of their own. The same footprint
as isPixelVaried in resolveVirtualLightmap.wgsl
 */
fn isCellVaried() -> bool {
	let footprint = getFootprint(cellLevel);
	for(var i = 0u; i < 4u; i++){
		if(footprint[i] != TILE_NONE && isVisibilityVaried(loadVisibilityWord(footprint[i]))){
			return true;
		}
	}
	return false;
}

/*
the 4 texels at level that the resolve interpolates at the point of the cell of the last getCellTexels (see gather in
resolveVirtualLightmap.wgsl), as texel indices of getTexelIndex, TILE_NONE where the tile isn't there. Clamped to the
face, so at its edge a texel can be in it twice. The tile of a texel is looked up once: the 4 are mostly in 1 tile
 */
fn getFootprint(level: u32) -> array<u32, 4> {
	let q = cellSurface.position / getTexelSize(level) - .5;
	let base = vec2<i32>(floor(q));
	let last = getTexelCount(cellSurface, level) - 1;
	let texel0 = vec2<u32>(clamp(base, vec2(0), last));
	let texel1 = vec2<u32>(clamp(base + 1, vec2(0), last));
	let t0 = texel0 / TILE_SIZE;
	let t1 = texel1 / TILE_SIZE;
	let i00 = find(cellSurface.id, level, t0);
	var i10 = i00;
	var i01 = i00;
	var i11 = i00;
	if(t1.x != t0.x){
		i10 = find(cellSurface.id, level, vec2(t1.x, t0.y));
		i11 = i10;
	}
	if(t1.y != t0.y){
		i01 = find(cellSurface.id, level, vec2(t0.x, t1.y));
		i11 = i01;
		if(t1.x != t0.x){
			i11 = find(cellSurface.id, level, t1);
		}
	}
	let tiles = array<u32, 4>(i00, i10, i01, i11);
	var result: array<u32, 4>;
	for(var i = 0u; i < 4u; i++){
		let texel = vec2(select(texel0.x, texel1.x, (i & 1u) != 0u), select(texel0.y, texel1.y, (i & 2u) != 0u));
		result[i] = select(getTexelIndex(tiles[i], texel), TILE_NONE, tiles[i] == TILE_NONE);
	}
	return result;
}

/*
the stale texels of the point of the cell of the last getCellTexels are reset (see resetStaleTexel, resetStaleFine):
all 4 of the footprint at each level (see getFootprint), not only the texel the point is in. The resolve blends the
texels next to a pixel in, and those can have no pixel of their own to be reset by: the floor under a sphere, around
the line where it stands on it. After the sphere was dragged into the sun they kept the light of before it was there,
and the resolve blended it into the pixels of the floor along the bottom of the sphere: a line of light in its shadow,
seen from the side its shadow is on, and speckles where the fine texels had it. Paths read them as bounce light too.
The texels of the cell (indices, cellLevels of them from cellLevel, see getCellTexels) only in FOOTPRINT_CHANCE of the
frames, else the texel of the point: with the 4 at every level the claim pass took .37 instead of .23 ms after a drag
(Sponza, 1080p, high), the claims of the texels it reads. The texels without pixels are still reset within a few
frames. The fine texels below it (fineLevels of them, see getFineTexels; 0 where it has none) in every frame, few cells
have them. footprint: this is a frame of the 4 for the cell
 */
fn resetStaleTexels(indices: array<u32, CELL_LEVELS_MAX>, cellLevels: u32, fineLevels: u32, footprint: bool) {
	//the strokes once for the point, not per texel. Only the ones that can change a texel: most cells are out of their
	//reach, they skip this
	var influences = vec4(0.);
	if(uniforms.dragStrokeEnd != 0u){
		influences = getStrokeInfluences(cellPosition, cellNormal, cellModel);
	}
	let drag = any(influences > vec4(DRAG_INFLUENCE_MIN));
	//as in resetStaleFine, which does nothing else
	let sun = uniforms.lightChangeEnd != 0u && uniforms.lightChanging == 0u;
	if(drag){
		for(var i = 0u; i < cellLevels; i++){
			if(!footprint){
				if(indices[i] != TILE_NONE){
					resetStaleTexel(indices[i], true, true, influences);
				}
				continue;
			}
			let texels = getFootprint(cellLevel + i);
			for(var j = 0u; j < 4u; j++){
				if(texels[j] != TILE_NONE){
					resetStaleTexel(texels[j], true, true, influences);
				}
			}
		}
	}
	if(!drag && !sun){
		return;
	}
	for(var i = 0u; i < fineLevels; i++){
		let texels = getFootprint(cellLevel - 1u - i);
		for(var j = 0u; j < 4u; j++){
			if(texels[j] == TILE_NONE){
				continue;
			}
			if(sun){
				resetStaleFine(texels[j]);
			}
			if(drag){
				resetStaleTexel(texels[j], true, false, influences);
			}
		}
	}
}

//the finest of getFineTexels the cell of the last getCellTexels bids on when it refines, TILE_NONE when it has none (the
//lightmap is full there, the texel of the cell is too close to level 0, or texelsPerPixelMax leaves no fine level)
fn getFinestTexel(fines: array<u32, REFINE_LEVELS_MAX>) -> u32 {
	let levels = cellRefineLevels;
	if(levels == 0u){
		return TILE_NONE;
	}
	return fines[levels - 1u];
}

/*
the seed of the random numbers of the paths of a cell (see getBlueNoise in pathTrace.wgsl): the texel it traces for, not
the cell. Blue noise spreads the error over neighbouring seeds, and neighbouring texels are what the resolve blends. With
the cell as seed that was lost: which cell samples a texel changes every frame, so neither the pattern over the texels nor
the R2 sequence of a texel held. Now a texel walks 1 R2 sequence, by the samples it took, see getTexelSampleNumber.
texelIndex: the texel claim_main found, still in the slot of the cell (only the trace slots before them are written
after it). Its position in the lightmap, with the tile slots in rows of 32: getBlueNoise wraps the seed at the noise
size, 32 tiles of 8 texels for the 256 of the texture, so each tile gets its own window of it. The tiles are at hashed
slots, so the pattern is continuous within a tile and white across the tile borders. That instead of the texel on its
surface, which takes getSurface again in every lane
 */
fn getTexelSeed(texelIndex: u32) -> vec2<u32> {
	let t = vec2(texelIndex % TILE_SIZE, (texelIndex / TILE_SIZE) % TILE_SIZE);
	let tile = texelIndex / (TILE_SIZE * TILE_SIZE);
	return t + vec2(tile % 32u, tile / 32u) * TILE_SIZE;
}

/*
the sampleNumber of pathTrace.wgsl for the paths of a texel: the samples it holds, as addSample adds sampleCount to its
count per sample. A texel only gets a sample in the frames a cell picks a pixel in it (about 40% of them at
texelsPerPixel .4 and cells of 4 x 4 pixels), so with the frame as the number it jumped through its R2 sequence at
random: random points, the blue noise was about as good as white noise.
The frame when the count is held at its cap (countMax of getCountMax: the light changes, a model is dragged) or would
reach it with this sample: the count then stops going up, and the paths would be the same every frame
 */
fn getTexelSampleNumber(texelIndex: u32, countMax: f32) -> i32 {
	let count = loadLighting(texelIndex).a;
	let weight = f32(uniforms.sampleCount);
	if(count + weight > countMax){
		return -1;
	}
	return i32(count / weight);
}

/*
ADAPTIVE_LIGHTMAP: the sampleNumber of the paths of a cell that bid on its own texel (claimTexel) but traces for the
texel levels levels above it, see claim_main: 1 cell per texel of the cell traces, so 4^levels of them in a frame for
the coarser texel. They are seeded by that texel (getTexelSeed), so its paths walk 1 R2 sequence as those of any texel
do, and they take consecutive numbers of it by the place of their texel in it: the frame times 4^levels plus that place.
Seeded by their own texels instead, the coarser texel had the paths of 16 sequences that each started anywhere: about
white noise, and as it holds as many paths as a finer texel, its noise was twice that of the texels it was filled into,
in blotches of its size. From the count, as getTexelSampleNumber, the cells of a frame would all take the same number
and trace the same directions. A texel of a cell that doesn't trace in a frame leaves a gap
 */
fn getCoarseSampleNumber(claimTexel: u32, levels: u32) -> i32 {
	//the texel in its tile, whose side is a multiple of 2^levels: the place in the coarser texel
	let mask = (1u << levels) - 1u;
	let t = vec2(claimTexel % TILE_SIZE, (claimTexel / TILE_SIZE) % TILE_SIZE) & vec2(mask);
	let place = t.x | (t.y << levels);
	return i32(((u32(uniforms.frame) << (2u * levels)) | place) & 0x7FFFFFFFu);
}

//getTexelSampleNumber for the sun samples of the visibility of a texel, whose count is in samples
fn getVisibilitySampleNumber(texelIndex: u32, countMax: f32) -> i32 {
	let count = loadVisibility(texelIndex).a;
	if(count + 1. > countMax){
		return -1;
	}
	return i32(count);
}

/*
ADAPTIVE_LIGHTMAP: the plane fitted to the indirect light of the texels around one, see fitTexels. Per channel its
value at the middle texel and its slopes per texel along x and y. finer: the texels are not on it, the finer level is
needed
 */
struct TexelFit {
	finer : bool,
	value : vec3<f32>,
	slopeX : vec3<f32>,
	slopeY : vec3<f32>,
}

//fitTexels: below this luminance the rms may be as large as at this luminance. In the dark the noise of the paths is
//most of the rms as a part of the luminance, there the texels would always be refined, for light that hardly shows
const ADAPTIVE_LUMINANCE_MIN = .02;

/*
ADAPTIVE_LIGHTMAP: whether the texels of a level are not enough around the texel of the point of the last
getCellTexels (in the tile at tileIndex), so the finer level is traced too. A plane is fitted (least squares, per
channel) to the indirect light of the 3 x 3 texels around it that hold countMin paths: neighbours on the face, so on
the surface. Where they lie on it, within adaptiveThreshold times scale of their luminance (the rms of what is left over,
their noise included, the channels weighed as the luminance), the light is a steady gradient: finer texels would show
what the interpolation of these already does, and the plane says what that is where a neighbour is missing (the edge
of a face). As a part of the luminance: the resolve tone maps, an error shows as much on a dark wall as on a bright one.
Fewer than 4 such texels (a sliver of a face) can't tell: finer.
The adaptive lightmap of MapWorld fits the sky visibility, which is 0 to 1, with an absolute threshold
 */
fn fitTexels(level: u32, tileIndex: u32, countMin: f32, scale: f32) -> TexelFit {
	let texel = vec2<i32>(getTexel(cellSurface, level));
	let centerTile = vec2<u32>(texel) / TILE_SIZE;
	let last = getTexelCount(cellSurface, level) - 1;
	var n = 0.;
	//the sums of x and y, of xx, yy and xy, and per channel of v, xv, yv and vv
	var sp = vec2(0.);
	var spp = vec3(0.);
	var sv = vec3(0.);
	var sxv = vec3(0.);
	var syv = vec3(0.);
	var svv = vec3(0.);
	for(var y = -1; y <= 1; y++){
		for(var x = -1; x <= 1; x++){
			let t = texel + vec2(x, y);
			if(any(t < vec2(0)) || any(t > last)){
				continue;
			}
			let neighbour = vec2<u32>(t);
			let tile = neighbour / TILE_SIZE;
			var index = tileIndex;
			if(any(tile != centerTile)){
				index = find(cellSurface.id, level, tile);
			}
			if(index == TILE_NONE){
				continue;
			}
			let l = loadLighting(getTexelIndex(index, neighbour));
			if(l.a < countMin){
				continue;
			}
			let v = l.rgb;
			let p = vec2(f32(x), f32(y));
			n += 1.;
			sp += p;
			spp += vec3(p.x * p.x, p.y * p.y, p.x * p.y);
			sv += v;
			sxv += p.x * v;
			syv += p.y * v;
			svv += v * v;
		}
	}
	var fit: TexelFit;
	fit.finer = true;
	if(n < 4.){
		return fit;
	}
	let m = sp / n;
	let cxx = spp.x - n * m.x * m.x;
	let cyy = spp.y - n * m.y * m.y;
	let cxy = spp.z - n * m.x * m.y;
	let cxv = sxv - m.x * sv;
	let cyv = syv - m.y * sv;
	let cvv = svv - sv * sv / n;
	let det = cxx * cyy - cxy * cxy;
	//the slopes of the plane, or of a line where the texels are in a row
	var a = vec3(0.);
	var b = vec3(0.);
	var rank = 1.;
	if(det > 1e-3){
		a = (cxv * cyy - cyv * cxy) / det;
		b = (cyv * cxx - cxv * cxy) / det;
		rank = 3.;
	}else if(cxx > 1e-3){
		a = cxv / cxx;
		rank = 2.;
	}else if(cyy > 1e-3){
		b = cyv / cyy;
		rank = 2.;
	}
	let variance = max(cvv - a * cxv - b * cyv, vec3(0.)) / max(n - rank, 1.);
	let threshold = uniforms.adaptiveThreshold * scale * max(getLuminance(sv / n), ADAPTIVE_LUMINANCE_MIN);
	fit.finer = getLuminance(variance) > threshold * threshold;
	fit.value = sv / n - a * m.x - b * m.y;
	fit.slopeX = a;
	fit.slopeY = b;
	return fit;
}

//fillTexel: the weight of a coarser texel falls to 0 at this distance (in coarser texels) from the texel that is filled
const FILL_RADIUS = 2.;

/*
ADAPTIVE_LIGHTMAP: the texel at index (of the point of the last getCellTexels, at level) gets the indirect light of a
coarser level, which is a steady gradient there (fitTexels): as a full texel, so no cell traces for it and the resolve
reads it as any other. TEXEL_FILLED tells it from a traced one, see getAdaptiveLevel.
The light is that of a plane fitted to the 4 x 4 texels of the coarser level around its center that hold countMin
paths, the near ones weighing more ((1 - d2 / FILL_RADIUS2)2, which is 0 at the ones that come in or drop out from 1
texel to the next: no steps). The coarser texels hold as many paths as a texel of this level would, over 4 or 16 times
the area: interpolated between the nearest 4 their noise showed as soft blotches the size of a coarser texel. The plane
is of about 3 times the paths, and of the gradient, so it still runs on to the edge of a face where the texels are on
1 side only: within the range of the texels though, a plane through a few of them would carry their noise further out.
The gradient of DIRECTIONAL_LIGHTMAP is the mean of theirs with the same weights.
The count: accumulationMax when the light doesn't change (steady), the texel is resolved. Else the mean of those of
the coarser texels: it is filled again every frame, and the resolve weighs it as it would a traced texel of the level
 */
fn fillTexel(index: u32, level: u32, coarser: u32, fit: TexelFit, countMin: f32, steady: bool) {
	let texel = getTexel(cellSurface, level);
	//the center of the texel on the face, in texels of the coarser level
	let center = (vec2<f32>(texel) + .5) * getTexelSize(level) / getTexelSize(coarser);
	let q = center - .5;
	let f = fract(q);
	let texel0 = vec2<i32>(floor(q));
	let last = getTexelCount(cellSurface, coarser) - 1;
	//the weighted sums of the fit, as fitTexels has them, the range of the values, and the sums of the gradient and of
	//the luminance it is relative to, and of the counts
	var n = 0.;
	var sp = vec2(0.);
	var spp = vec3(0.);
	var sv = vec3(0.);
	var sxv = vec3(0.);
	var syv = vec3(0.);
	var low = vec3(1e30);
	var high = vec3(0.);
	var gradient = vec3(0.);
	var luminance = 0.;
	var count = 0.;
	var lastTile = vec2(0xFFFFFFFFu);
	var lastIndex = TILE_NONE;
	for(var y = -1; y <= 2; y++){
		for(var x = -1; x <= 2; x++){
			let t = texel0 + vec2(x, y);
			if(any(t < vec2(0)) || any(t > last)){
				continue;
			}
			//from the center of the texel that is filled to the center of this one
			let p = vec2(f32(x), f32(y)) - f;
			let falloff = max(1. - dot(p, p) / (FILL_RADIUS * FILL_RADIUS), 0.);
			let w = falloff * falloff;
			if(w <= 0.){
				continue;
			}
			let tile = vec2<u32>(t) / TILE_SIZE;
			if(any(tile != lastTile)){
				lastIndex = find(cellSurface.id, coarser, tile);
				lastTile = tile;
			}
			if(lastIndex == TILE_NONE){
				continue;
			}
			let coarseIndex = getTexelIndex(lastIndex, vec2<u32>(t));
			let l = loadLighting(coarseIndex);
			if(l.a < countMin){
				continue;
			}
			let v = l.rgb;
			n += w;
			sp += w * p;
			spp += w * vec3(p.x * p.x, p.y * p.y, p.x * p.y);
			sv += w * v;
			sxv += w * p.x * v;
			syv += w * p.y * v;
			low = min(low, v);
			high = max(high, v);
			count += w * l.a;
			if(DIRECTIONAL_LIGHTMAP){
				let lum = getLuminance(v);
				gradient += w * unpackGradient(atomicLoad(&texelExtraBuffer[getTexelExtraIndex(coarseIndex) + 1u])) * lum;
				luminance += w * lum;
			}
		}
	}
	if(n < 1e-3){
		//none: the texel of the point at the coarser level is one of them and held them, so not expected. Nothing to fill
		//from, the texel stays as it is
		return;
	}
	let m = sp / n;
	let cxx = spp.x - n * m.x * m.x;
	let cyy = spp.y - n * m.y * m.y;
	let cxy = spp.z - n * m.x * m.y;
	let cxv = sxv - m.x * sv;
	let cyv = syv - m.y * sv;
	let det = cxx * cyy - cxy * cxy;
	//the slopes of the plane, or of a line where the texels are in a row, as fitTexels
	var sx = vec3(0.);
	var sy = vec3(0.);
	if(det > .01 * n * n){
		sx = (cxv * cyy - cyv * cxy) / det;
		sy = (cyv * cxx - cxv * cxy) / det;
	}else if(cxx > .05 * n){
		sx = cxv / cxx;
	}else if(cyy > .05 * n){
		sy = cyv / cyy;
	}
	//at the texel that is filled, where p is 0
	let value = clamp(sv / n - sx * m.x - sy * m.y, low, high);
	let filledCount = select(min(count / n, uniforms.accumulationMax), uniforms.accumulationMax, steady);
	let packed = packLighting(vec4(value, filledCount));
	let rg = &lightingBuffer[index * 2u];
	atomicStore(rg, packed.x | (atomicLoad(rg) & TEXEL_NEAR));
	atomicStore(&lightingBuffer[index * 2u + 1u], packed.y | TEXEL_FILLED);
	if(DIRECTIONAL_LIGHTMAP){
		atomicStore(&texelExtraBuffer[getTexelExtraIndex(index) + 1u], packGradient(select(vec3(0.), gradient / luminance, luminance > 0.)));
	}
}

//ADAPTIVE_LIGHTMAP: the texel has paths of its own, it is not empty or filled (see fillTexel)
fn isTexelTraced(index: u32) -> bool {
	let ba = atomicLoad(&lightingBuffer[index * 2u + 1u]);
	return (ba & TEXEL_FILLED) == 0u && unpack2x16float(ba & ~TEXEL_LOCK).y > 0.;
}

//ADAPTIVE_LIGHTMAP: paths of the texel hit something near, see TEXEL_NEAR
fn isTexelNear(index: u32) -> bool {
	return (atomicLoad(&lightingBuffer[index * 2u]) & TEXEL_NEAR) != 0u;
}

//getAdaptiveLevel: the texels of a level are full from this part of the paths they hold at most, and the ones that
//hold this part of it count in fitTexels (a rounded f16, or a count that was capped by a cell of another level)
const ADAPTIVE_FULL = .99;
const ADAPTIVE_FIT = .5;
//and a texel that holds this part of it is already refined when it is ADAPTIVE_EARLY_SCALE times further off a
//gradient than allowed: its noise is twice that of a full one
const ADAPTIVE_EARLY = .25;
const ADAPTIVE_EARLY_SCALE = 3.;
//a level that is refined stays so until its texels are this part of adaptiveThreshold off a gradient, see getAdaptiveLevel
const ADAPTIVE_KEEP = .5;

/*
ADAPTIVE_LIGHTMAP: the level its paths go to, of a cell whose texel takes samples, as an index of its texels (see
getCellTexels): 0 is the texel of the cell. fill: the texels of the levels below it are filled from it (fillTexel),
with fit and the paths a texel there holds at least to count (fitMin)
 */
struct AdaptiveLevel {
	level : u32,
	fill : bool,
	fit : TexelFit,
	fitMin : f32,
}

/*
ADAPTIVE_LIGHTMAP: which of its texels the paths of a cell go to, see AdaptiveLevel. The coarsest level first: its
texel takes the paths until it is full, then the next finer level, but only where that is needed, and so on down to the
texel of the cell. Where it is not, the texels below it get no paths, they are filled from that level (fillTexel) and
the resolve reads them as any other. A finer level is needed where
-the full texels of the level are not a steady gradient (fitTexels), or
-something is near: adaptiveNearRays of the paths of a cell hit within adaptiveNear texels of the level (see
 trace_main), which marks the texel they were traced for (TEXEL_NEAR), for good. Light changes over about the distance
 to what blocks or bounces it, so there it can change inside a texel, which the texels around it can't show: the dark
 line in a corner, where a column stands on the floor. The texel of the cell keeps it for when it is a coarser texel
 of a cell: after the camera comes closer the levels of before are full, and without the mark the new finer one was
 filled from them where a fresh lightmap traced it.
A texel with a quarter of its paths that is far off a gradient already doesn't wait to be full: the finer level starts,
and fills it as its ancestor.
With hysteresis: a finer texel that holds traced paths (not a filled one) is refined, and stays so until the fit is
within ADAPTIVE_KEEP of the threshold, then it is filled again. The fit of texels with noise is a new draw whenever they
take a sample: while the light changes every frame. Without it the first draw over the threshold refined a level for
good, and in time most texels of the view: while the sun turned the update traced 7% fewer paths than without
ADAPTIVE_LIGHTMAP (Sponza, the start view, 1080p, high), with the hysteresis 14% fewer.
The levels above the one that gets the paths get the sample too (addIndirectSamples), the ones below it don't.
The indirect light of most of a scene is a steady gradient: across a wall or a floor it changes slowly, a texel of 8
pixels says nothing there that one of 32 doesn't. The paths are most of the cost of the lightmap.
Not for the visibility of the sun, which has its own finer texels where it varies (getFineTexels), and costs far less
 */
fn getAdaptiveLevel(point: CellPoint, indices: array<u32, CELL_LEVELS_MAX>, levels: u32) -> AdaptiveLevel {
	var result: AdaptiveLevel;
	result.level = 0u;
	result.fill = false;
	for(var k = i32(levels); k >= 1; k--){
		let index = indices[k];
		if(index == TILE_NONE || isTexelNear(index)){
			//no room for its tile, or something is near: the finer level
			continue;
		}
		let finer = indices[k - 1];
		let refined = finer != TILE_NONE && isTexelTraced(finer);
		//the paths it holds at most as the texel the cell bids on, see getCountMax: accumulationMax, or fewer while the
		//light changes
		let full = getCountMax(point, false, u32(k)).count;
		let count = loadLighting(index).a;
		let level = cellLevel + u32(k);
		let tileIndex = index / (TILE_SIZE * TILE_SIZE);
		if(count < full * ADAPTIVE_FULL){
			//it can't tell yet
			if(refined || (count >= full * ADAPTIVE_EARLY && fitTexels(level, tileIndex, full * ADAPTIVE_EARLY, ADAPTIVE_EARLY_SCALE).finer)){
				continue;
			}
			result.level = u32(k);
			return result;
		}
		let fit = fitTexels(level, tileIndex, full * ADAPTIVE_FIT, select(1., ADAPTIVE_KEEP, refined));
		if(fit.finer){
			continue;
		}
		result.level = u32(k);
		result.fill = true;
		result.fit = fit;
		result.fitMin = full * ADAPTIVE_FIT;
		return result;
	}
	return result;
}

/*
ADAPTIVE_LIGHTMAP: the texels of the cell below the level of choice are filled from it (fillTexel), each by the
first cell in it of the frame: the one whose stamp of its claim goes in (see stampClaim), which is also when it was
last sampled for resetStaleTexel. steady: the light doesn't change, a texel that is full already stays. Else every
frame: the level of choice follows the light, and the texels filled from it with it
 */
fn fillTexels(indices: array<u32, CELL_LEVELS_MAX>, choice: AdaptiveLevel, steady: bool) {
	for(var j = i32(choice.level) - 1; j >= 0; j--){
		let index = indices[j];
		if(index == TILE_NONE){
			continue;
		}
		if(steady && loadLighting(index).a >= uniforms.accumulationMax){
			continue;
		}
		if(!stampClaim(index, CLAIM_INDIRECT)){
			continue;
		}
		fillTexel(index, cellLevel + u32(j), cellLevel + choice.level, choice.fit, choice.fitMin, steady);
	}
}

//the lists of traceCells, see getCellSlot and getListSlot
const CELLS_PATHS = 0u;
const CELLS_VISIBILITY = 1u;
const CELL_VISIBILITY_TEXEL = 2u;
const CELL_INDIRECT_TEXEL = 3u;
//per cell the texel its paths go to, which with ADAPTIVE_LIGHTMAP can be one of a coarser level than the one it bids
//on, see getTraceSlot
const CELL_TRACE_TEXEL = 4u;

//the texel the paths of a cell go to (see getAdaptiveLevel), from claim_main to trace_main: the texel index, its level
//as an index of the texels of the cell (getCellTexels) and the level of the texel the cell bid on, the same or 0
struct TraceTexel {
	texel : u32,
	level : u32,
	claimLevel : u32,
}

//the bits of the slot of a TraceTexel in traceCells above the texel index (less than 2^26, see VISIBILITY_FINE): the
//level, and that the cell bid on the texel of that level instead of its own
const TRACE_LEVEL_SHIFT = 26u;
const TRACE_LEVEL_MASK = 7u;
const TRACE_CLAIM_LEVEL = 0x20000000u;
const TRACE_TEXEL_MASK = 0x3FFFFFFu;

fn packTraceTexel(t: TraceTexel) -> u32 {
	return t.texel | (t.level << TRACE_LEVEL_SHIFT) | select(0u, TRACE_CLAIM_LEVEL, t.claimLevel != 0u);
}

fn unpackTraceTexel(v: u32) -> TraceTexel {
	let level = (v >> TRACE_LEVEL_SHIFT) & TRACE_LEVEL_MASK;
	return TraceTexel(v & TRACE_TEXEL_MASK, level, select(0u, level, (v & TRACE_CLAIM_LEVEL) != 0u));
}

//the cells of the dispatch of claim_main along x and y, see VirtualLightmap.update
fn getCellCount() -> vec2<u32> {
	let groupSize = vec2(WORK_GROUP_SIZE_X, WORK_GROUP_SIZE_Y) * uniforms.cellSize;
	return (vec2<u32>(uniforms.resolution) + groupSize - 1u) / groupSize * vec2(WORK_GROUP_SIZE_X, WORK_GROUP_SIZE_Y);
}

//the slot in traceCells of entry index of the list CELLS_PATHS or CELLS_VISIBILITY
fn getListSlot(list: u32, index: u32) -> u32 {
	let cellCount = getCellCount();
	return list * cellCount.x * cellCount.y + index;
}

//the slot in traceCells of the texel of a cell in CELL_VISIBILITY_TEXEL or CELL_INDIRECT_TEXEL: the cells in rows
fn getCellSlot(list: u32, cellID: vec2<u32>) -> u32 {
	let cellCount = getCellCount();
	return list * cellCount.x * cellCount.y + cellID.y * cellCount.x + cellID.x;
}

//the bits of a claim below the frame, and the mask of the frame: 20 bits, so it wraps after 4.8 hours at 60 fps
const CLAIM_FRAME_SHIFT = 12u;
const CLAIM_FRAME_MASK = 0xFFFFFu;
//the 2 claims of a texel, see claimBuffer
const CLAIM_VISIBILITY = 0u;
const CLAIM_INDIRECT = 1u;

fn getClaimIndex(texelIndex: u32, kind: u32) -> u32 {
	return texelIndex * 2u + kind;
}

//the frame in the high bits, so a claim of an earlier frame never wins. The low bits are random per cell and frame, so
//every cell of a texel is as likely to win: the order the GPU runs the cells in doesn't favour a corner of the texel
fn getClaimKey(cellID: vec2<u32>) -> u32 {
	let frame = u32(uniforms.frame);
	return (frame << CLAIM_FRAME_SHIFT) | (tileHash(cellID.x ^ tileHash(cellID.y ^ tileHash(frame))) & ((1u << CLAIM_FRAME_SHIFT) - 1u));
}

//the path count of a texel is at most countMax, which is not 0 so it keeps its lighting as a start. Like ageTile
fn capTexel(index: u32, countMax: f32) {
	let ba = &lightingBuffer[index * 2u + 1u];
	let v = unpack2x16float(atomicLoad(ba));
	if(v.y > countMax){
		atomicStore(ba, pack2x16float(vec2(v.x, countMax)));
	}
}

//the sample count of the visibility of a texel is at most countMax, rounded down. 0 is no visibility, a new texel
fn capVisibility(index: u32, countMax: f32) {
	let word = &texelExtraBuffer[getTexelExtraIndex(index)];
	let v = atomicLoad(word);
	let cap = u32(max(floor(countMax), 0.));
	if(((v >> 24u) & 0x7Fu) > cap){
		//without samples it is a new texel, also not varied
		atomicStore(word, (v & select(0x80FFFFFFu, 0xFFFFFFu, cap == 0u)) | (cap << 24u));
	}
}

//the frame a texel was last sampled in, by its claim of a kind (see claimBuffer). 0: never
fn getLastSampled(claimIndex: u32) -> u32 {
	let frame = u32(uniforms.frame);
	let claim = atomicLoad(&claimBuffer[claimIndex]);
	if(claim == 0u){
		return 0u;
	}
	return frame - ((frame - (claim >> CLAIM_FRAME_SHIFT)) & CLAIM_FRAME_MASK);
}

/*
a model that was dragged changed the lighting of the texels in its influence, also of the ones that got no samples
then: out of view, behind something, or in view but small on screen or at a grazing angle, so a cell rarely picks a
pixel in them. Such a texel was resolved with the lighting of before the drag, and stayed that way.
The frame part of claimBuffer is the frame a texel was last sampled in: a cell that traces bids on its texel, and
marks the coarser ones above it (see claim_main). A texel that was last sampled before the reset frame of a stroke
that has influence on it is reset here, when a cell uses it again:
-after a drag that is every texel in its influence, once: also the ones that followed the drag, their lighting is
 that of its last frames and not of where the model ended
-during a drag only the texels that had no sample for a while. The others follow it, see getCountMax
It keeps DRAG_RETURN_PATHS paths where the influence is 1, and more by the third power where it is less: the texels
around a small model keep most of what they have, a texel in a shadow that came or went starts over. The visibility
the same, in samples of sampleCount paths, so nothing where the influence is 1.
The cell then bids on its texel, which is no longer resolved, so the frames of these texels are after the reset frame
and this happens once. Called for the texels around the point of getCellTexels, see resetStaleTexels. visibility,
indirect: the texel is one of the cell for that, see getCellTexels. influences: of the strokes on the point, see
getStrokeInfluences
 */
fn resetStaleTexel(index: u32, visibility: bool, indirect: bool, influences: vec4<f32>) {
	if(visibility){
		let lastSampled = getLastSampled(getClaimIndex(index, CLAIM_VISIBILITY));
		if(lastSampled < uniforms.dragStrokeEnd){
			let influence = getStaleInfluence(influences, lastSampled);
			if(influence > 0.){
				capVisibility(index, DRAG_RETURN_PATHS / (influence * influence * influence) / f32(uniforms.sampleCount));
			}
		}
	}
	if(indirect){
		let lastSampled = getLastSampled(getClaimIndex(index, CLAIM_INDIRECT));
		if(lastSampled < uniforms.dragStrokeEnd){
			let influence = getStaleInfluence(influences, lastSampled);
			if(influence > 0.){
				capTexel(index, DRAG_RETURN_PATHS / (influence * influence * influence));
			}
		}
	}
}

/*
a fine visibility texel (see getFineTexels) that missed the last part of a change of the sun is cleared once the sun
stopped: it has no samples, so the resolve shows the coarser visibility there (see getVisibilityLevel in
resolveVirtualLightmap.wgsl), until the cells that refine fill it again from that.
Its tile is only marked used by the cells of a varied texel (see getFineTexels), so it isn't aged by markUsed like the
tiles of the texels of the cells. And a cell that doesn't refine only adds to it when it wins the bid of the texel of
its level, which is resolved again soon after the sun stops: a texel of about a pixel then got none. So the fine tiles
of where the edges of the shadows were before the change, and the ones that come back in view (the camera went
elsewhere and back, or to another distance: the fine tiles of a view are the texels of a closer one), kept the old
shadows in blocks of their tiles until they were evicted, as their samples were all the resolve read. Sponza, 1080p,
medium, 8x: after the sun turned 30 degrees and the camera went back to where it was before, 0.6% of the pixels of the
visibility were more than a quarter off after 300 frames, now .01% after 30 and none after 300.
The frame of its claim is the frame it was last sampled in (see stampFine). Missed: the light changed for more than
directChangeFrames frames since then, the history it holds. Not while the light changes: the fine texels of a cell that
doesn't refine get a sample in 1 of tens of frames by design (see getDirectSamples), cleared they showed the coarser
level in between, 6% more error at 8x while the sun turned and more flicker. Called for the fine texels of the pixel of
a cell (claim_main) and of a lane (getLaneTexels), which reach all of them within a few frames
 */
fn resetStaleFine(index: u32) {
	if(uniforms.lightChanging != 0u){
		return;
	}
	let frames = min(uniforms.directChangeFrames, uniforms.changeFrames);
	if(getStaleFrames(getLastSampled(getClaimIndex(index, CLAIM_VISIBILITY))) > frames){
		capVisibility(index, 0.);
	}
}

//the claim at claimIndex gets the bid key of this frame when it is higher, see claim_main
fn bid(claimIndex: u32, key: u32) {
	//atomicMax within the frame: a bid of an earlier frame is replaced whatever its value. A spurious failure retries
	let claim = &claimBuffer[claimIndex];
	var old = atomicLoad(claim);
	for(var i = 0u; i < 16u; i++){
		if((old >> CLAIM_FRAME_SHIFT) == (key >> CLAIM_FRAME_SHIFT) && old >= key){
			return;
		}
		let cmp = atomicCompareExchangeWeak(claim, old, key);
		if(cmp.exchanged){
			return;
		}
		old = cmp.old_value;
	}
}

//the claim of a kind of a texel gets the frame it is sampled in, see claim_main. True when this call put it there: the
//first of the frame (see fillTexels), but for a spurious failure of the exchange
fn stampClaim(index: u32, kind: u32) -> bool {
	let stamp = (u32(uniforms.frame) & CLAIM_FRAME_MASK) << CLAIM_FRAME_SHIFT;
	let claim = &claimBuffer[getClaimIndex(index, kind)];
	let old = atomicLoad(claim);
	if((old >> CLAIM_FRAME_SHIFT) != (stamp >> CLAIM_FRAME_SHIFT)){
		return atomicCompareExchangeWeak(claim, old, stamp).exchanged;
	}
	return false;
}

//stampClaim for the texels first to last of indices
fn stampClaims(indices: array<u32, CELL_LEVELS_MAX>, first: u32, last: u32, kind: u32) {
	for(var i = first; i <= last; i++){
		if(indices[i] != TILE_NONE){
			stampClaim(indices[i], kind);
		}
	}
}

//a sample was added to a fine texel (see getFineTexels): the frame of its claim, see stampClaim. At the add and not in
//claim_main as for the texels of the cells, as a cell that doesn't refine bids on the texel of its level and only the
//winner adds to its fine texels. A claim of this frame is the bid of a refined cell on it, which stamps it already
fn stampFine(index: u32) {
	stampClaim(index, CLAIM_VISIBILITY);
}

//the bit of the visibility texel of a cell in traceCells that it is its fine texel, see getFinestTexel. Above the texel
//indices, which are less than 2^26 at a lightmapSize of 8192
const VISIBILITY_FINE = 0x80000000u;

/*
the update is 4 passes, so a texel gets its samples from 1 cell per frame instead of from every cell that sees it. Where
a texel covers many pixels (low texelsPerPixel, or close to a surface at texelSizeMin) the cells used to all trace, and
most of their samples were lost in the race on the texel anyway.
1 claim_main: every cell inserts its tiles and bids twice, which it keeps for select_main: on the texel of its
  visibility (its level) and on that of its indirect light (indirectLevelOffset coarser), see getCellTexels. A texel
  that holds accumulationMax paths (directAccumulationMax samples of visibility) is resolved and gets no bid, unless
  the light changes there (the day cycle, or a dragged model near it: see getCountMax)
2 select_main: the cell with the highest bid of an indirect texel traces paths, in the first list of traceCells, the one
  of a visibility texel its visibility. The cells that only trace visibility go in the second list
3 trace_main: the paths of the cells of the first list, and their visibility when they won that too
4 visibility_main: the visibility of the cells of the second list, the sun rays only. So the cells of a workgroup trace
  the same, no thread waits on the paths of another
 */
@compute @workgroup_size(WORK_GROUP_SIZE_X, WORK_GROUP_SIZE_Y, 1)
fn claim_main(@builtin(global_invocation_id) GlobalInvocationID : vec3<u32>) {
	let cellID = GlobalInvocationID.xy;
	let visibilitySlot = getCellSlot(CELL_VISIBILITY_TEXEL, cellID);
	let indirectSlot = getCellSlot(CELL_INDIRECT_TEXEL, cellID);
	//until the cell bids
	traceCells[visibilitySlot] = TILE_NONE;
	traceCells[indirectSlot] = TILE_NONE;
	let point = getCellPoint(cellID);
	if(!point.valid){
		return;
	}
	let levelCount = getCellLevels();
	let indices = getCellTexels(point, true, levelCount);
	let levels = levelCount - 1u;
	let key = getClaimKey(cellID);
	//before the counts of the texels are read below: a texel that is reset is not resolved. And before isCellVaried, a
	//reset clears the varied bit
	let footprint = f32(tileHash(key ^ 0x2545F491u) >> 8u) / 16777216. < FOOTPRINT_CHANCE;
	resetStaleTexels(indices, levelCount, 0u, footprint);
	//the visibility around its texel varied (isCellVaried), so it bids on its finest fine texel instead, see getFineTexels. Not without
	//that texel, when the lightmap is full there: then it is the texel of the cell
	let texel = indices[0];
	var fines: array<u32, REFINE_LEVELS_MAX>;
	for(var i = 0u; i < REFINE_LEVELS_MAX; i++){
		fines[i] = TILE_NONE;
	}
	var refined = false;
	if(texel != TILE_NONE){
		let varied = isCellVaried();
		fines = getFineTexels(varied);
		refined = varied && getFinestTexel(fines) != TILE_NONE;
		//before the count of the finest is read below, as for the texels of the cell
		resetStaleTexels(indices, 0u, min(cellRefineLevels, cellLevel), true);
	}
	let countMax = getCountMax(point, refined, 0u);

	//not when it is resolved and not held below its maximum by the sun or a dragged model. The tiles were still marked as
	//used above. The texel gets a sample this frame, from this cell or from the one that wins the bid, and the coarser
	//texels above it get that sample too: the frame of their claim is the frame they were last sampled in, see
	//resetStaleTexel. Not over a claim of this frame, which can be the bid of a cell that has the texel as its own. The
	//fine texels it doesn't bid on are stamped when a sample is added to them, see stampFine: of the cells that don't
	//refine only the winner of the texel of their level adds to them, so they are not sampled because the cell bids
	let bidTexel = select(texel, getFinestTexel(fines), refined);
	if(bidTexel != TILE_NONE && (countMax.directLevels || loadVisibility(bidTexel).a < uniforms.directAccumulationMax)){
		traceCells[visibilitySlot] = bidTexel | select(0u, VISIBILITY_FINE, refined);
		stampClaims(indices, select(1u, 0u, refined), levels, CLAIM_VISIBILITY);
		bid(getClaimIndex(bidTexel, CLAIM_VISIBILITY), key);
	}
	//the same texel, so the same cell wins both when it bids on both: that cell traces the visibility with the paths,
	//visibility_main only traces the cells whose visibility is refined or whose indirect light is resolved
	if(texel != TILE_NONE && (countMax.levels || loadLighting(texel).a < uniforms.accumulationMax)){
		//the texel the paths go to, and the level of the one the cell bids on
		var trace = TraceTexel(texel, 0u, 0u);
		var traces = true;
		if(ADAPTIVE_LIGHTMAP){
			/*
			The paths go to the level of getAdaptiveLevel. The cell bids on its own texel whatever level that is: 1 cell
			per such texel traces, so a coarser texel gets the paths of all the cells in it in a frame, from all over it,
			as it does as an ancestor. With the bid on the coarser texel itself it got 1 sample per frame, and a level
			took as many frames to fill as the texel of the cell.
			Where the texels below the level are filled from it: once, and then the texel of the cell is resolved, while
			the light doesn't change. Else the level keeps taking paths to follow the light, and the cells bid on its texel:
			it gets the sample of 1 cell per frame and holds as many frames of light as any texel (see getCountMax), with
			4 to 16 times fewer paths than the texels below it took. Filled every frame
			 */
			let choice = getAdaptiveLevel(point, indices, levels);
			if(choice.fill){
				fillTexels(indices, choice, !countMax.levels);
				traces = countMax.levels;
				trace.claimLevel = choice.level;
			}
			trace.level = choice.level;
			trace.texel = indices[choice.level];
		}
		if(traces){
			let claimTexel = indices[trace.claimLevel];
			traceCells[indirectSlot] = claimTexel;
			//only with ADAPTIVE_LIGHTMAP: without it traceCells has no room for it, and the paths go to the texel of the bid
			if(ADAPTIVE_LIGHTMAP){
				traceCells[getCellSlot(CELL_TRACE_TEXEL, cellID)] = packTraceTexel(trace);
			}
			//the texels the sample goes to but the one of the bid, which gets the frame of the bid
			stampClaims(indices, select(trace.level, trace.level + 1u, trace.level == trace.claimLevel), levels, CLAIM_INDIRECT);
			bid(getClaimIndex(claimTexel, CLAIM_INDIRECT), key);
		}
	}
}

/*
The counters of select_main are summed per workgroup first, then added to traceArgs with 1 atomic per counter and
workgroup, and traceArgs[5 - parity] is read once per workgroup. Per cell, all the cells of the screen did their atomics
on the same few words, and those run one after the other: on D3D12 even an atomicLoad is an atomic read-modify-write.
In the sky visibility lightmap of MapWorld (the same select_main) that took it from .25 to .07 ms (dawn.node, RTX 3080,
1080p). The winners of a workgroup get consecutive places in traceCells: the order was the one of the atomics before,
so it was not fixed either
 */
var<workgroup> selectWins: atomic<u32>;
var<workgroup> selectSurvivors: atomic<u32>;
var<workgroup> selectVisibility: atomic<u32>;
var<workgroup> selectPrevious: u32;
var<workgroup> selectBase: u32;
var<workgroup> selectVisibilityBase: u32;

@compute @workgroup_size(WORK_GROUP_SIZE_X, WORK_GROUP_SIZE_Y, 1)
fn select_main(
	@builtin(global_invocation_id) GlobalInvocationID : vec3<u32>,
	@builtin(local_invocation_index) localIndex : u32
) {
	let cellID = GlobalInvocationID.xy;
	let parity = u32(uniforms.frame) & 1u;
	if(localIndex == 0u){
		atomicStore(&selectWins, 0u);
		atomicStore(&selectSurvivors, 0u);
		atomicStore(&selectVisibility, 0u);
		selectPrevious = atomicLoad(&traceArgs[5u - parity]);
	}
	workgroupBarrier();
	//the texels claim_main found: the cells that lose or didn't bid stop here, without a look at the gBuffer or the lightmap
	let visibilitySlot = getCellSlot(CELL_VISIBILITY_TEXEL, cellID);
	let visibilityTexel = traceCells[visibilitySlot];
	let indirectTexel = traceCells[getCellSlot(CELL_INDIRECT_TEXEL, cellID)];
	let key = getClaimKey(cellID);
	let visibilityWon = visibilityTexel != TILE_NONE && atomicLoad(&claimBuffer[getClaimIndex(visibilityTexel & ~VISIBILITY_FINE, CLAIM_VISIBILITY)]) == key;
	var won = indirectTexel != TILE_NONE && atomicLoad(&claimBuffer[getClaimIndex(indirectTexel, CLAIM_INDIRECT)]) == key;
	//the place of the cell among the ones of its workgroup that trace
	var local = 0u;
	if(won){
		//at most traceCellsMax cells trace: a view of texels that are all new (the camera turns fast) would trace every cell
		//in 1 frame. A cell that is left out traced nothing and its texel is as it was, so it bids again next frame.
		//The cells over the limit are the last ones to get here, which is the same part of the screen every frame. So when
		//the previous frame had more winners than the limit, a random part of them is left out first, as many as were too
		//much then: the limit itself only cuts off what is left, the frame the count jumps and the noise of the random part
		atomicAdd(&selectWins, 1u);
		let previous = selectPrevious;
		//TODO: consider writing out uniforms.traceCellsMax
		if(previous > uniforms.traceCellsMax){
			let random = f32(tileHash(key ^ 0x9E3779B9u) >> 8u) / 16777216.;
			if(random * f32(previous) >= f32(uniforms.traceCellsMax)){
				won = false;
			}
		}
		if(won){
			local = atomicAdd(&selectSurvivors, 1u);
		}
	}
	//the visibility of a cell that traces no paths in visibility_main, and of a refined cell (see getFinestTexel) whatever
	//it traces: with its lane samples (see LaneTexels), which trace_main doesn't have. In trace_main they cost the paths of
	//every cell even where no cell refines: a second call site of the shadow rays in the path tracer, with the lookups
	//of the lane texels, made trace_main about 10% slower. The trace passes read the visibility texel of the cell, which
	//is none when it lost that bid
	let visibilityOnly = visibilityWon && (!won || (visibilityTexel & VISIBILITY_FINE) != 0u);
	var visibilityLocal = 0u;
	if(visibilityOnly){
		visibilityLocal = atomicAdd(&selectVisibility, 1u);
	}
	if(!visibilityWon){
		traceCells[visibilitySlot] = TILE_NONE;
	}
	workgroupBarrier();
	if(localIndex == 0u){
		let wins = atomicLoad(&selectWins);
		if(wins > 0u){
			atomicAdd(&traceArgs[4u + parity], wins);
		}
		let survivors = atomicLoad(&selectSurvivors);
		if(survivors > 0u){
			selectBase = atomicAdd(&traceArgs[3], survivors);
		}
		let visibilityCells = atomicLoad(&selectVisibility);
		if(visibilityCells > 0u){
			selectVisibilityBase = atomicAdd(&traceArgs[7], visibilityCells);
		}
	}
	workgroupBarrier();
	let cellsPerGroup = TRACE_GROUP_SIZE / uniforms.traceLanes;
	let packed = cellID.x | (cellID.y << 16u);
	if(visibilityOnly){
		let index = selectVisibilityBase + visibilityLocal;
		traceCells[getListSlot(CELLS_VISIBILITY, index)] = packed;
		//the workgroups of visibility_main, see VirtualLightmap.update
		if(index % cellsPerGroup == 0u){
			atomicAdd(&traceArgs[8], 1u);
		}
		if(index == 0u){
			atomicStore(&traceArgs[9], 1u);
			atomicStore(&traceArgs[10], 1u);
		}
	}
	if(!won){
		return;
	}
	let index = selectBase + local;
	if(index >= uniforms.traceCellsMax){
		return;
	}
	traceCells[getListSlot(CELLS_PATHS, index)] = packed;
	//the workgroups of trace_main, see VirtualLightmap.update
	if(index % cellsPerGroup == 0u){
		atomicAdd(&traceArgs[0], 1u);
	}
	if(index == 0u){
		atomicStore(&traceArgs[1], 1u);
		atomicStore(&traceArgs[2], 1u);
	}
}

/*
adds a sample of indirect light to the indirect texels of a cell (see getCellTexels): 1 cell per texel, but a coarser
texel gets the samples of the finer texels below it, which all count: see addTexelSample.
From coarse to fine: the coarser texels cover more pixels, so they converge faster. A new texel starts from the lighting
of the coarser one, as seedCount paths, instead of from its first noisy sample. The resolve uses them as the prior of
the finer ones. The coarser levels are also what is shown when the surface gets further away, so nothing has to be
copied to half the resolution.
first: the finest level that gets the sample, 0 but with ADAPTIVE_LIGHTMAP (see getAdaptiveLevel). claimLevel: the
level of the texel the cell bid on, which countMax.count is of (see getCountMax). near: the texel of first gets
TEXEL_NEAR, see getAdaptiveLevel
 */
fn addIndirectSamples(indices: array<u32, CELL_LEVELS_MAX>, sample: Texel, countMax: CountMax, first: u32, claimLevel: u32, near: bool) {
	let levels = min(uniforms.ancestorLevels, ANCESTOR_LEVELS_MAX);
	var prior = Texel(vec4(0.), vec3(0.));
	for(var i = i32(levels); i >= i32(first); i--){
		let index = indices[i];
		if(index == TILE_NONE){
			continue;
		}
		let levelCountMax = getLevelCountMax(countMax.count, countMax.levels, i - i32(claimLevel), CHANGING_COUNT_MAX);
		prior = addTexelSample(index, sample, f32(uniforms.sampleCount), prior, levelCountMax, DIRECTIONAL_LIGHTMAP, near && i == i32(first));
	}
}

/*
addIndirectSamples for a sample of the visibility of the sun, to the texels of a cell and then to its fine texels
(see getFineTexels), from coarse to fine. The fine texels with the samples of fineDirect, which has the lane samples
in it too, see getDirectSamples
 */
fn addVisibilitySamples(indices: array<u32, CELL_LEVELS_MAX>, visibility: vec3<f32>, countMax: CountMax, fines: array<u32, REFINE_LEVELS_MAX>) {
	let levels = min(uniforms.ancestorLevels, ANCESTOR_LEVELS_MAX);
	var prior = vec4(0.);
	for(var i = i32(levels); i >= 0; i--){
		let index = indices[i];
		if(index == TILE_NONE){
			continue;
		}
		let levelCountMax = getLevelCountMax(countMax.direct, countMax.directLevels, i, VISIBILITY_COUNT_MAX);
		prior = addVisibilitySample(index, visibility, prior, levelCountMax, 1., 0u);
	}
	//of the point of the last getCellTexels, which the fines are of
	let refineLevels = i32(cellRefineLevels);
	for(var i = 0; i < i32(REFINE_LEVELS_MAX); i++){
		let index = fines[i];
		if(index == TILE_NONE){
			continue;
		}
		prior = addVisibilitySample(index, visibility, prior, getLevelCountMax(countMax.fineDirect, countMax.directLevels, refineLevels - 1 - i, VISIBILITY_COUNT_MAX), 1., 0u);
		stampFine(index);
	}
}

//the visibility texel a cell bid on and won (see claim_main and select_main), TILE_NONE when none. refined: it is the
//fine texel of the cell, see getFinestTexel
struct VisibilityBid {
	texel : u32,
	refined : bool,
}

fn getVisibilityBid(cellID: vec2<u32>) -> VisibilityBid {
	let slot = traceCells[getCellSlot(CELL_VISIBILITY_TEXEL, cellID)];
	if(slot == TILE_NONE){
		return VisibilityBid(TILE_NONE, false);
	}
	return VisibilityBid(slot & ~VISIBILITY_FINE, (slot & VISIBILITY_FINE) != 0u);
}

/*
the lane samples of a refined cell. The finest fine texel of a pixel is about a pixel at refineLevels 3, and got a sample
only in the frames a cell picked a pixel in it: 1 in 9 with cells of 3 x 3 pixels, about 500 frames to converge, and
while the light changed it held 1 sample of 9 frames ago. So every lane of a cell that won the bid of its finest texel
also takes a pixel of the cell of its own and traces fineLaneRays sun rays there, for the fine texels of that pixel and
without a bid: traceLanes times fineLaneRays rays more per frame for the fine texels of the cell, where the sample of
the cell had traceLanes rays for 1 of them. Shadow rays are cheap next to the paths, and the cells that refine are few:
the edges of the shadows.
-the pixels are spread over the cell: steps of the pixels of the cell over the lanes, in rows from a random one, so
 with more pixels than lanes every lane has another pixel. The lanes and the sample of the cell can share a texel
-only the fine texels whose tiles are there, found and not inserted: a refined cell inserted them (claim_main), else the
 pixel is not near an edge. Not the texels of the cell, which get the samples of all the finest texels below them
 already. Not when the finest texel is resolved and not held below that, as a cell doesn't bid on it then
-a sample of 1 ray is 0 or 1 in a penumbra, it doesn't set the varied bit, see addVisibilitySample
-a lane sample weighs its rays as a part of the traceLanes rays of the sample of a cell, see addVisibilitySample
-the rays walk a sequence of points on the sun per pixel, see getLaneDirection
-traced in visibility_main only, see select_main
-the drag resets as claim_main does them for the fine texels of the pixel of a cell, and the claim stamps (see
 stampFine): a texel that got lane samples would count as not sampled since then, see resetStaleTexel
 */
struct LaneTexels {
	valid : bool,
	point : CellPoint,
	//the fine texels of the pixel, see getFineTexels, and how many levels of them, see getPointRefineLevels
	fines : array<u32, REFINE_LEVELS_MAX>,
	refineLevels : u32,
	//the visibility of the texel of the pixel at the level of the cell: the prior of the coarsest fine texel
	prior : vec4<f32>,
	//of the pixel, as for a refined cell there. Not those of the cell: at the edge of a model the pixels of a cell are
	//on surfaces at other distances, whose texels get their samples at other rates, so they would hold more or fewer
	//frames than the texels around them while the light changes
	countMax : CountMax,
}

//the pixel of lane of the lanes of a cell, see LaneTexels
fn getLanePixel(cellID: vec2<u32>, lane: u32, lanes: u32) -> vec2<u32> {
	let pixels = uniforms.cellSize * uniforms.cellSize;
	let start = tileHash(cellID.x ^ tileHash(cellID.y ^ tileHash(u32(uniforms.frame) ^ 0x6A09E667u))) % pixels;
	let k = (start + lane * pixels / lanes) % pixels;
	return cellID * uniforms.cellSize + vec2(k % uniforms.cellSize, k / uniforms.cellSize);
}

//the texels of the lane sample of a lane of a refined cell, valid false when it has none. Sets the cell texels of
//getCellTexels to its pixel
fn getLaneTexels(cellID: vec2<u32>, lane: u32, lanes: u32) -> LaneTexels {
	var result: LaneTexels;
	result.valid = false;
	result.point = getPixelPoint(getLanePixel(cellID, lane, lanes));
	if(!result.point.valid){
		return result;
	}
	let texels = getCellTexels(result.point, false, 1u);
	result.fines = getFineTexels(false);
	result.refineLevels = cellRefineLevels;
	let finest = getFinestTexel(result.fines);
	if(finest == TILE_NONE){
		return result;
	}
	//of the point of the lane, which getCellTexels set
	resetStaleTexels(texels, 0u, min(result.refineLevels, cellLevel), true);
	result.countMax = getCountMax(result.point, true, 0u);
	if(!result.countMax.directLevels && loadVisibility(finest).a >= uniforms.directAccumulationMax){
		return result;
	}
	if(texels[0] != TILE_NONE){
		result.prior = loadVisibility(texels[0]);
	}
	result.valid = true;
	return result;
}

/*
the direction of ray i of the fineLaneRays sun rays of the lane sample of a thread, see LaneTexels. lane: of the
thread in its cell. The lane sample is the mean of those rays, see visibility_main.
The rays walk a sequence of points on the sun per pixel (getBlueNoise with the pixel as the seed, dimension 2: the
samples of the cells are dimension 1), by the frame: a pixel gets a lane sample about every frame, so the frame walks it
without gaps, as for the pixels of the path tracers. The pixels next to each other start far apart in it, and the
resolve blends them. Not the sequence of the texel by the samples it holds (getVisibilitySampleNumber): that count goes
up by 1 per traceLanes / fineLaneRays lane samples only, so the same rays came again until it did. The lanes of a cell
with more lanes than pixels share a pixel by dup, and take the numbers in between
 */
fn getLaneDirection(t: LaneTexels, lane: u32, lanes: u32, i: u32) -> vec3<f32> {
	let pixels = uniforms.cellSize * uniforms.cellSize;
	let dup = (lanes + pixels - 1u) / pixels;
	let index = (u32(uniforms.frame) * dup + lane % dup) * uniforms.fineLaneRays + i;
	var r = hash32uf(vec3<u32>(t.point.coord, ~index ^ 0x5BD1E995u));
	if(BLUE_NOISE){
		r = getBlueNoise(t.point.coord, index, 2u);
	}
	return sampleSunDirection(r);
}

//adds the lane sample sun of a thread to the fine texels of its pixel, from coarse to fine as addVisibilitySamples.
//salt: of the thread, see addVisibilitySample
fn addLaneSample(t: LaneTexels, sun: vec3<f32>, salt: u32) {
	let countMax = t.countMax;
	let weight = getLaneWeight();
	let refineLevels = i32(t.refineLevels);
	var prior = t.prior;
	for(var i = 0; i < i32(REFINE_LEVELS_MAX); i++){
		let index = t.fines[i];
		if(index == TILE_NONE){
			continue;
		}
		prior = addVisibilitySample(index, sun, prior, getLevelCountMax(countMax.fineDirect, countMax.directLevels, refineLevels - 1 - i, VISIBILITY_COUNT_MAX), weight, salt);
		stampFine(index);
	}
}

//the paths of a cell summed per thread, see trace_main
var<workgroup> pathSums: array<vec3<f32>, TRACE_GROUP_SIZE>;
//the paths of a thread whose first ray hit something near, with ADAPTIVE_LIGHTMAP: see pathNearHits
var<workgroup> nearSums: array<u32, NEAR_SUM_COUNT>;
//the sun sample of a thread, see trace_main and visibility_main
var<workgroup> sunSamples: array<vec3<f32>, TRACE_GROUP_SIZE>;
//the gradients of the paths of a thread, with DIRECTIONAL_LIGHTMAP: see getIndirectPathSum
var<workgroup> pathGradients: array<vec3<f32>, TRACE_GROUP_SIZE>;
//the cells that trace, read from traceArgs once per workgroup instead of by every thread: on D3D12 an atomicLoad is an
//atomic read-modify-write, and all the threads of the pass on 1 word ran one after the other (in MapWorld's sky
//visibility lightmap that was a third of its trace pass)
var<workgroup> groupTraceCells: u32;

//the cell of entry cell of a list of traceCells, and its point. valid is false past the cells of the list
fn getListCellPoint(list: u32, cell: u32, cellCount: u32) -> CellPoint {
	var point: CellPoint;
	point.valid = false;
	if(cell < cellCount){
		let packed = traceCells[getListSlot(list, cell)];
		point = getCellPoint(vec2(packed & 0xFFFFu, packed >> 16u));
	}
	return point;
}

//traceLanes threads per cell, which each trace every traceLanes-th of its sampleCount paths: the paths are sequential
//in a thread, so 1 thread per cell makes a frame with few cells to trace (most texels resolved) wait on the latency of
//all the paths of a cell. The same paths as getLighting, the sum is the same. See getIndirectPathSum for how a lane
//traces its paths.
//When the cell won the bid of its visibility texel every lane also traces a sun sample, traceLanes per cell instead of
//the 1 of getLighting: the threads of a wave wait on a shadow ray of 1 of them, so the rays of the others take no
//extra time and the penumbra gets less noise. The sun samples are of its visibility only, for texelExtraBuffer: the
//texels hold the light of the paths, the resolve adds the sun with the cosine of each pixel.
//The paths start around the shading normal, so the texels have the light of the normal maps as far as they resolve
//them. With DIRECTIONAL_LIGHTMAP around the smooth normal instead, and the texels get the gradient of the light too:
//the resolve lights each pixel with its shading normal (see getRelighting in resolveVirtualLightmap.wgsl), so the
//normal maps would count twice
@compute @workgroup_size(TRACE_GROUP_SIZE, 1, 1)
fn trace_main(
	@builtin(global_invocation_id) GlobalInvocationID : vec3<u32>,
	@builtin(local_invocation_index) localIndex : u32
) {
	let lanes = uniforms.traceLanes;
	let cell = GlobalInvocationID.x / lanes;
	let lane = GlobalInvocationID.x % lanes;
	//the count went on past the limit, see select_main
	if(localIndex == 0u){
		groupTraceCells = min(atomicLoad(&traceArgs[3]), uniforms.traceCellsMax);
	}
	workgroupBarrier();
	//the surface point only: the texels are looked up below, by the lane that writes them
	let point = getListCellPoint(CELLS_PATHS, cell, groupTraceCells);
	let hasCell = point.valid;
	var sum = vec3(0.);
	var sun = vec3(0.);
	if(DIRECTIONAL_LIGHTMAP){
		pathGradients[localIndex] = vec3(0.);
	}
	//while the light changes the same frames of light at every level instead of the same paths, see getChangingSamples,
	//or where a dragged model changes it. Before the paths, for getTexelSampleNumber
	var cellCountMax: CountMax;
	var visibilityBid = VisibilityBid(TILE_NONE, false);
	//the texel the paths go to, see getAdaptiveLevel
	var trace = TraceTexel(TILE_NONE, 0u, 0u);
	pathNearDistance = 0.;
	pathNearHits = 0u;
	if(hasCell){
		let cellID = point.coord / uniforms.cellSize;
		visibilityBid = getVisibilityBid(cellID);
		//a refined cell traces its visibility in visibility_main, see select_main
		if(visibilityBid.refined){
			visibilityBid = VisibilityBid(TILE_NONE, false);
		}
		let indirectTexel = traceCells[getCellSlot(CELL_INDIRECT_TEXEL, cellID)];
		trace = TraceTexel(indirectTexel, 0u, 0u);
		if(ADAPTIVE_LIGHTMAP){
			trace = unpackTraceTexel(traceCells[getCellSlot(CELL_TRACE_TEXEL, cellID)]);
		}
		cellCountMax = getCountMax(point, false, trace.claimLevel);
		let visibilityTexel = visibilityBid.texel;
		let traceCountMax = getLevelCountMax(cellCountMax.count, cellCountMax.levels, i32(trace.level) - i32(trace.claimLevel), CHANGING_COUNT_MAX);
		sampleNumber = getTexelSampleNumber(trace.texel, traceCountMax);
		if(trace.level > trace.claimLevel){
			sampleNumber = getCoarseSampleNumber(indirectTexel, trace.level - trace.claimLevel);
		}
		if(ADAPTIVE_LIGHTMAP){
			pathNearDistance = uniforms.adaptiveNear * getTexelSize(u32(getLevel(point.worldPosition, point.n)) + getIndirectOffset() + trace.level);
		}
		let group = GlobalInvocationID.x / TRACE_GROUP_SIZE;
		feedRefreshing = f32(tileHash(group ^ tileHash(u32(uniforms.frame))) >> 8u) / 16777216. < uniforms.feedRefresh;
		let ns = select(point.shadingNormal, point.n, DIRECTIONAL_LIGHTMAP);
		sum = getIndirectPathSum(point.worldPosition, point.n, ns, getTexelSeed(trace.texel), lane, lanes, uniforms.sampleCount, localIndex);
		if(visibilityTexel != TILE_NONE){
			sampleNumber = getVisibilitySampleNumber(visibilityTexel, cellCountMax.direct);
			sun = getSeededSunVisibility(point.worldPosition, point.n, getTexelSeed(visibilityTexel), lane, lanes);
		}
	}
	pathSums[localIndex] = sum;
	sunSamples[localIndex] = sun;
	if(ADAPTIVE_LIGHTMAP){
		nearSums[localIndex] = pathNearHits;
	}
	workgroupBarrier();
	if(!hasCell || lane != 0u){
		return;
	}
	var indirect = vec3(0.);
	var visibility = vec3(0.);
	var indirectGradient = vec3(0.);
	var nearHits = 0u;
	for(var i = 0u; i < lanes; i++){
		indirect += pathSums[localIndex + i];
		visibility += sunSamples[localIndex + i];
		if(ADAPTIVE_LIGHTMAP){
			nearHits += nearSums[localIndex + i];
		}
		if(DIRECTIONAL_LIGHTMAP){
			indirectGradient += pathGradients[localIndex + i];
		}
	}
	let sampleCount = f32(uniforms.sampleCount);
	var sample = Texel(vec4(indirect / sampleCount, 0.), vec3(0.));
	if(DIRECTIONAL_LIGHTMAP){
		sample.gradient = indirectGradient / sampleCount;
	}
	let indices = getCellTexels(point, false, getCellLevels());
	//something is near: the texel the paths went to gets the mark, its finer level is traced from now on (see
	//getAdaptiveLevel). 0 near hits without ADAPTIVE_LIGHTMAP
	let near = nearHits >= uniforms.adaptiveNearRays && nearHits > 0u;
	addIndirectSamples(indices, sample, cellCountMax, trace.level, trace.claimLevel, near);
	if(visibilityBid.texel != TILE_NONE){
		addVisibilitySamples(indices, visibility / f32(lanes), cellCountMax, getFineTexels(false));
	}
}

//the cells of visibility_main, see groupTraceCells
var<workgroup> groupVisibilityCells: u32;

//the visibility of the sun of the cells that won the bid of their visibility texel but trace no paths, and of the
//refined cells with their lane samples, see claim_main and select_main. Like the sun samples of trace_main, traceLanes
//threads per cell
@compute @workgroup_size(TRACE_GROUP_SIZE, 1, 1)
fn visibility_main(
	@builtin(global_invocation_id) GlobalInvocationID : vec3<u32>,
	@builtin(local_invocation_index) localIndex : u32
) {
	let lanes = uniforms.traceLanes;
	let cell = GlobalInvocationID.x / lanes;
	let lane = GlobalInvocationID.x % lanes;
	if(localIndex == 0u){
		groupVisibilityCells = atomicLoad(&traceArgs[7]);
	}
	workgroupBarrier();
	let point = getListCellPoint(CELLS_VISIBILITY, cell, groupVisibilityCells);
	let hasCell = point.valid;
	var sun = vec3(0.);
	var cellCountMax: CountMax;
	var visibilityBid = VisibilityBid(TILE_NONE, false);
	if(hasCell){
		visibilityBid = getVisibilityBid(point.coord / uniforms.cellSize);
		cellCountMax = getCountMax(point, visibilityBid.refined, 0u);
		sampleNumber = getVisibilitySampleNumber(visibilityBid.texel, getBidDirect(cellCountMax, visibilityBid.refined));
	}
	//the lane sample of a refined cell, see LaneTexels
	var laneTexels: LaneTexels;
	laneTexels.valid = false;
	if(hasCell && visibilityBid.refined && uniforms.fineLaneRays > 0u){
		laneTexels = getLaneTexels(point.coord / uniforms.cellSize, lane, lanes);
	}
	//the sun ray of the cell (as getSeededSunVisibility) and then those of the lane sample, in 1 loop: 1 call site of the
	//shadow rays, see sampleRay in pathTrace.wgsl
	let laneRays = select(0u, uniforms.fineLaneRays, laneTexels.valid);
	var laneSun = vec3(0.);
	for(var i = 0u; i <= laneRays; i++){
		var p = point.worldPosition;
		var n = point.n;
		var l: vec3<f32>;
		if(i == 0u){
			if(!hasCell){
				continue;
			}
			l = sampleSunDirection(getSunRandom(getTexelSeed(visibilityBid.texel), lane, lanes));
		}else{
			p = laneTexels.point.worldPosition;
			n = laneTexels.point.n;
			l = getLaneDirection(laneTexels, lane, lanes, i - 1u);
		}
		var v = vec3(0.);
		if(dot(n, l) > 0.){
			v = getShadowTransmission(p + n * MIN_DIST, l);
		}
		if(i == 0u){
			sun = v;
		}else{
			laneSun += v / f32(laneRays);
		}
	}
	sunSamples[localIndex] = sun;
	workgroupBarrier();
	if(laneTexels.valid){
		addLaneSample(laneTexels, laneSun, GlobalInvocationID.x + 1u);
	}
	if(!hasCell || lane != 0u){
		return;
	}
	var visibility = vec3(0.);
	for(var i = 0u; i < lanes; i++){
		visibility += sunSamples[localIndex + i];
	}
	//the texels of the visibility only
	let indices = getCellTexels(point, false, getCellLevels());
	addVisibilitySamples(indices, visibility / f32(lanes), cellCountMax, getFineTexels(false));
}

/*
the light stopped changing: the resolved texels hold the lighting of the last frames of the change, the average lags
behind it. They go back to refreshCount paths, so they keep that lighting as a start but take samples again until
they hold accumulationMax of the light as it is now. Per texel of the whole lightmap, also the ones out of view.
Once resolved again a texel keeps refreshCount / accumulationMax of the lagging lighting for good, a faint ghost of where
the shadows were. So this runs a second time when the texels in view are resolved again (see VirtualLightmap.update),
which leaves the square of that part. A texel that then still holds refreshCount paths or less took no samples in
between, it is out of view: it goes back to refreshCountIdle, which is lower, as its noise is not seen. The first time
refreshCountIdle is refreshCount, which leaves those texels as they are.
The visibility goes back to refreshVisibilityCount samples
 */
@compute @workgroup_size(WORK_GROUP_SIZE_X, WORK_GROUP_SIZE_Y, 1)
fn refresh_main(@builtin(global_invocation_id) GlobalInvocationID : vec3<u32>) {
	let side = uniforms.lightmapSize;
	if(GlobalInvocationID.x >= side || GlobalInvocationID.y >= side){
		return;
	}
	let index = GlobalInvocationID.y * side + GlobalInvocationID.x;
	var lighting = loadLighting(index);
	let count = select(uniforms.refreshCount, uniforms.refreshCountIdle, lighting.a <= uniforms.refreshCount);
	if(lighting.a > count){
		lighting.a = count;
		//the count is in the second word. A filled texel stays one (see fillTexel): it is filled again once the level it
		//is filled from holds accumulationMax again
		let ba = &lightingBuffer[index * 2u + 1u];
		var flags = 0u;
		if(ADAPTIVE_LIGHTMAP){
			flags = atomicLoad(ba) & TEXEL_FILLED;
		}
		atomicStore(ba, packLighting(lighting).y | flags);
	}
	capVisibility(index, max(uniforms.refreshVisibilityCount, 1.));
}

#ifdef LIGHTMAP_STATS
/*
The debug panel of the lightmap (its rayGraph param, see debug/LightmapDebugPanel.ts): what each cell of the screen did
this frame, counted by a pass of its own after the trace passes. Only the shader of that pass has LIGHTMAP_STATS, the
other passes compile without this kernel, and the pass only runs while the panel is on. Every cell of the screen is 1 of:
0 sky: no surface at its pixel this frame (also a pixel past the edge of the screen, in the last row or column)
1 no room: the lightmap had no slot for the tile of its texel (findOrInsert found none free), so it bid on nothing
2 resolved: its indirect texel holds accumulationMax paths, so it didn't bid on it (it can still bid on its
  visibility). With ADAPTIVE_LIGHTMAP also a cell whose texels were filled from a coarser level instead
3 bid: it bid on its indirect texel. traceArgs has the ones that won (4 + parity) and that traced (3, up to traceCellsMax)
The texel claim_main bid on is still in the CELL_INDIRECT_TEXEL slot of the cell: select_main and the trace passes only
read it. Summed per workgroup, then 1 atomic per kind into traceArgs[12 + kind], which VirtualLightmap clears before
 */
const CELL_STATS_START = 12u;
var<workgroup> groupCellStats: array<atomic<u32>, 4>;

@compute @workgroup_size(WORK_GROUP_SIZE_X, WORK_GROUP_SIZE_Y, 1)
fn stats_main(
	@builtin(global_invocation_id) GlobalInvocationID : vec3<u32>,
	@builtin(local_invocation_index) localIndex : u32
) {
	if(localIndex < 4u){
		atomicStore(&groupCellStats[localIndex], 0u);
	}
	workgroupBarrier();
	let cellID = GlobalInvocationID.xy;
	let screenCells = (vec2<u32>(uniforms.resolution) + uniforms.cellSize - 1u) / uniforms.cellSize;
	if(all(cellID < screenCells)){
		var kind = 3u;
		if(traceCells[getCellSlot(CELL_INDIRECT_TEXEL, cellID)] == TILE_NONE){
			//the pixel claim_main took (the same hash of the cell and the frame)
			let point = getCellPoint(cellID);
			kind = 0u;
			if(point.valid){
				//the texel of the cell as claim_main found it, only looked up here
				let indices = getCellTexels(point, false, 1u);
				kind = select(2u, 1u, indices[0] == TILE_NONE);
			}
		}
		atomicAdd(&groupCellStats[kind], 1u);
	}
	workgroupBarrier();
	if(localIndex < 4u){
		let count = atomicLoad(&groupCellStats[localIndex]);
		if(count > 0u){
			atomicAdd(&traceArgs[CELL_STATS_START + localIndex], count);
		}
	}
}
#endif

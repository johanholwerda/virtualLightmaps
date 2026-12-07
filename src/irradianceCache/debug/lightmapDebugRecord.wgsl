//the debug panel of the virtual lightmap, see LightmapDebugPanel.ts: the counts of this frame into the ring of the
//graphs (history), and the numbers of its text (values: the means of the last frames that updated). 1 thread, only while
//the panel is on. Nothing of it goes to the CPU: the graphs and the text read history and values on the GPU

//the words of a frame in history
const STRIDE = 10u;
//the paths the cells that won a bid asked for (before the cap) and the ones traced
const F_PATHS = 0u;
const F_TRACED_PATHS = 1u;
//the cells of the screen by what they did, see stats_main of updateVirtualLightmap.wgsl
const F_SKY = 2u;
const F_NO_ROOM = 3u;
const F_RESOLVED = 4u;
const F_BID = 5u;
//of the ones that bid: they won the bid of their texel, and they traced (under traceCellsMax)
const F_WON = 6u;
const F_TRACED = 7u;
//the cells that only trace the visibility of the sun, in visibility_main (traceArgs[7]). Not one of the kinds above:
//any cell but the sky can be one
const F_VISIBILITY = 8u;
const F_FLAGS = 9u;
//the lightmap updated this frame, so the cells were counted
const FLAG_UPDATED = 1u;

//the numbers of values, see VALUE of LightmapDebugPanel.ts. *_PCT: of the cells of the screen, in tenths of a percent
const V_TILES = 0u;
const V_TILES_PCT = 1u;
const V_CELLS = 2u;
const V_SKY = 3u;
const V_NO_ROOM = 5u;
const V_RESOLVED = 7u;
const V_LOST = 9u;
const V_CAPPED = 11u;
const V_TRACED = 13u;
const V_BID = 15u;
//traced / bid (the bids that got their paths in), won / bid, traced / won, in tenths of a percent
const V_TRACED_OF_BID = 17u;
const V_WON_OF_BID = 18u;
const V_TRACED_OF_WON = 19u;
const V_VISIBILITY = 20u;
const V_PATHS_K = 22u;
const V_TRACED_PATHS_K = 23u;
//the frames the numbers are the mean of
const V_FRAMES = 24u;

struct Uniforms {
	//the slot of this frame in history
	head : u32,
	//the slot of traceArgs with the cells that won a bid this frame: 4 + the parity of the frame
	wantedIndex : u32,
	//the paths per cell of this frame, 0 when the lightmap didn't update
	sampleCount : u32,
	//the most cells that trace in a frame, see select_main of updateVirtualLightmap.wgsl
	traceCellsMax : u32,
	//the tile slots of the lightmap
	tileSlots : u32,
	//the frames the text averages
	meanFrames : u32,
}

@group(0) @binding(0) var<uniform> uniforms : Uniforms;
//traceArgs of updateVirtualLightmap.wgsl, read only here. 6: the tile slots in use, 12 to 15: sky, no room, resolved
//and bid, see stats_main there
@group(0) @binding(1) var<storage, read> traceArgs : array<u32, 16>;
@group(0) @binding(2) var<storage, read_write> history : array<u32>;
@group(0) @binding(3) var<storage, read_write> values : array<u32>;

const CELL_STATS_START = 12u;
const CELL_KIND_COUNT = 4u;
//the words of a frame from F_SKY on that the text averages: the cells by kind, won, traced and visibility
const CELL_WORDS = 7u;

//part of whole in tenths of a percent
fn permille(part : u32, whole : u32) -> u32 {
	return u32(round(f32(part) * 1000. / f32(max(whole, 1u))));
}

//a count and its part of the cells of the screen, at index and index + 1
fn setCount(index : u32, count : u32, cells : u32) {
	values[index] = count;
	values[index + 1u] = permille(count, cells);
}

@compute @workgroup_size(1, 1, 1)
fn compute_main() {
	let frameCount = arrayLength(&history) / STRIDE;
	let base = uniforms.head * STRIDE;
	for(var i = 0u; i < STRIDE; i++){
		history[base + i] = 0u;
	}
	if(uniforms.sampleCount > 0u){
		let won = traceArgs[uniforms.wantedIndex];
		//traceArgs[3] counts every winner that tried to get a slot, also the ones past the cap
		let traced = min(traceArgs[3], uniforms.traceCellsMax);
		history[base + F_PATHS] = won * uniforms.sampleCount;
		history[base + F_TRACED_PATHS] = traced * uniforms.sampleCount;
		for(var i = 0u; i < CELL_KIND_COUNT; i++){
			history[base + F_SKY + i] = traceArgs[CELL_STATS_START + i];
		}
		history[base + F_WON] = won;
		history[base + F_TRACED] = traced;
		history[base + F_VISIBILITY] = traceArgs[7];
		history[base + F_FLAGS] = FLAG_UPDATED;
	}

	//the means of the last meanFrames frames that updated, so the numbers don't flicker. A frame that didn't update
	//keeps the numbers of the ones before
	var cells = array<u32, CELL_WORDS>();
	var paths = vec2(0u);
	var updated = 0u;
	for(var i = 0u; i < frameCount && updated < uniforms.meanFrames; i++){
		let b = ((uniforms.head + frameCount - i) % frameCount) * STRIDE;
		if((history[b + F_FLAGS] & FLAG_UPDATED) == 0u){
			continue;
		}
		updated++;
		paths += vec2(history[b + F_PATHS], history[b + F_TRACED_PATHS]);
		for(var k = 0u; k < CELL_WORDS; k++){
			cells[k] += history[b + F_SKY + k];
		}
	}
	let n = max(updated, 1u);
	let sky = cells[0] / n;
	let noRoom = cells[1] / n;
	let resolved = cells[2] / n;
	let bid = cells[3] / n;
	let won = min(cells[4] / n, bid);
	let traced = min(cells[5] / n, won);
	let visibility = cells[6] / n;
	let total = sky + noRoom + resolved + bid;

	let tiles = traceArgs[6];
	values[V_TILES] = tiles;
	values[V_TILES_PCT] = permille(tiles, uniforms.tileSlots);
	values[V_CELLS] = total;
	setCount(V_SKY, sky, total);
	setCount(V_NO_ROOM, noRoom, total);
	setCount(V_RESOLVED, resolved, total);
	setCount(V_LOST, bid - won, total);
	setCount(V_CAPPED, won - traced, total);
	setCount(V_TRACED, traced, total);
	setCount(V_BID, bid, total);
	values[V_TRACED_OF_BID] = permille(traced, bid);
	values[V_WON_OF_BID] = permille(won, bid);
	values[V_TRACED_OF_WON] = permille(traced, won);
	setCount(V_VISIBILITY, visibility, total);
	let pathsMean = paths / n;
	values[V_PATHS_K] = (pathsMean.x + 500u) / 1000u;
	values[V_TRACED_PATHS_K] = (pathsMean.y + 500u) / 1000u;
	values[V_FRAMES] = updated;
}

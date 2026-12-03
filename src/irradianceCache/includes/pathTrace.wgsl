//diffuse path tracing on top of rayTraceScene.wgsl, needs webGPU-framework/shaders/hash.wgsl.
//The including shader defines the radiance cache that the paths end in:
//fn getCachedLighting(p: vec3<f32>, n: vec3<f32>) -> vec4<f32>
//the light arriving at a hit point (rgb) when the cache has it there (a > 0). Without a cache it returns vec4(0.)
//Bind blueNoiseTexture with Scene.bindPathTrace

const TAU : f32 = 6.28318530718;

//the random numbers of getLighting. false: white noise, the hash, to compare with
override BLUE_NOISE: bool = true;

//a tiling 2 channel blue noise texture (BlueNoiseTexture2D16Bits), see getBlueNoise. Declared here instead of in the
//including shaders, at a binding they leave free
@group(0) @binding(15) var blueNoiseTexture: texture_2d<f32>;

//2 uniform random numbers, for sample index of the pixel at coord. Over the indices a pixel walks the R2 sequence, so the
//samples it accumulates cover the domain evenly instead of clumping. The sequence starts at the blue noise of the pixel, so
//neighbouring pixels are far apart in it and their errors differ: a blur averages that out (see denoise in resolve.wgsl)
//and what remains is fine grained instead of blotchy. The 2 numbers are 1 texel of a 2 channel blue noise, so the pairs
//of neighbouring pixels are far apart as 2d points: 2 reads of a 1 channel blue noise are blue per number only.
//dimension: another start, for another pair of the same sample: the texture at another offset, so they are not correlated
fn getBlueNoise(coord: vec2<u32>, index: u32, dimension: u32) -> vec2<f32> {
	let size = textureDimensions(blueNoiseTexture);
	let offset = vec2<u32>(getR2(dimension + 1u) * vec2<f32>(size));
	let start = textureLoad(blueNoiseTexture, (coord + offset) % size, 0).xy;
	return fract(start + getR2(index));
}

//the number of the sample the seed takes now, from which the index of getBlueNoise follows: its sampleCount paths are
//sampleNumber * sampleCount + i. -1: the frame, which is that number when the seed gets a sample every frame. A seed that
//gets one in some frames only (a texel of updateVirtualLightmap.wgsl) sets the samples it took instead, so it walks its
//R2 sequence without gaps
var<private> sampleNumber: i32 = -1;

fn getSampleNumber() -> u32 {
	return select(u32(uniforms.frame), u32(sampleNumber), sampleNumber >= 0);
}

//a direction to the sun disc, which has an angular radius of uniforms.sunRadius (radians). r: uniform random numbers
fn sampleSunDirection(r: vec2<f32>) -> vec3<f32> {
	let l = uniforms.lightDirection;
	let cosTheta = 1. - r.x * (1. - cos(uniforms.sunRadius));
	let sinTheta = sqrt(max(1. - cosTheta * cosTheta, 0.));
	let phi = TAU * r.y;
	let t = normalize(cross(l, select(vec3(0., 1., 0.), vec3(1., 0., 0.), abs(l.y) > .5)));
	let b = cross(l, t);
	return normalize((t * cos(phi) + b * sin(phi)) * sinTheta + l * cosTheta);
}

//towards a random point on the sun disc, so the shadows get a penumbra when averaged. Colored by the curtains the sun
//shines through, see getShadowTransmission.
//n: the normal of the surface, ns: the shading normal (with a normal map, see packShadingNormal in gBuffer.wgsl) that
//the cosine is of. A sun below the surface is behind it, whatever ns: the surface itself is in the way
fn getShadow(p:vec3<f32>, n: vec3<f32>, ns: vec3<f32>, r: vec2<f32>) -> vec3<f32> {
	let l = sampleSunDirection(r);
	let cosine = max(dot(ns, l), 0.);
	if(cosine == 0. || dot(n, l) <= 0.){
		return vec3(0.);
	}
	return cosine * getShadowTransmission(p, l);
}

fn cosWeightedRandomHemisphereDirection(n: vec3<f32>, r:vec2<f32>) -> vec3<f32> {
    let uu = normalize(cross(n, select(vec3<f32>(0.0, 1.0, 0.0),vec3<f32>(1.0, 0.0, 0.0),  abs(n.y) > 0.5)));
    let vv = cross(uu, n);
    let ra = sqrt(r.y);
    let rx = ra * cos(TAU * r.x);
    let ry = ra * sin(TAU * r.x);
    let rz = sqrt(1.0 - r.y);
    let rr = vec3<f32>(rx * uu + ry * vv + rz * n);
    return normalize(rr);
}

//the light arriving along rd0 at ro0, only diffuse. Includes the primary ray.
//A path ends at the first hit that getCachedLighting has lighting for: the light leaving the hit point is its albedo times
//that lighting. The cache is filled from these paths, so the further bounces add up over the frames, without a bounce limit.
//Keep this the only traceRay call site of a shader: a second one (a cached copy of this loop) made updateOctree 1.75x slower
fn sampleRay(ro0: vec3<f32>, rd0: vec3<f32>, rayIndex: u32) -> vec3<f32> {
	var col = vec3(1.0);
	var ro = ro0;
	var rd = rd0;

	for (var i = 0; i < uniforms.bounceCount; i++) {
		let hit = traceRay(ro + rd * MIN_DIST, rd, false);
		let hitPoint = ro + rd * hit.distance;
		//the curtains it passed through
		col *= hit.transmission;
		if (isSky(hitPoint)) {
			return col * hit.color;
		}
		ro = hitPoint;
		let n = hit.normal;
		col *= hit.color;

		let cached = getCachedLighting(hitPoint, n);
		if(cached.a > 0.){
			return col * cached.rgb;
		}

		let r = hash43ff(vec4(ro, f32(rayIndex)));
		if(r.z < uniforms.directionalProbability){
			let directional = getShadow(ro + n * MIN_DIST, n, n, r.xy);
			return col * directional * uniforms.directionalColor * uniforms.directionalBrightness;
		}
		rd = cosWeightedRandomHemisphereDirection(n, r.xy);
	}
	return vec3(0.);
}

//the light arriving at p, without the albedo of p: radiance leaving p towards the camera is albedo * getLighting.
//The albedo is applied per pixel when resolving, so lighting that leaks onto a neighbouring surface with another albedo
//(e.g. at an edge) only leaks its lighting, not its color.
//Uses the same direct / indirect split as sampleRay does per bounce, so it converges to the path traced reference.
//seed: the pixel the samples are for, its blue noise (see getBlueNoise). Only the first bounce and the sun sample use it,
//the further bounces of sampleRay stay white noise: the more dimensions, the less the blue noise helps
fn getLighting(p: vec3<f32>, n: vec3<f32>, seed: vec2<u32>, sampleCount: u32) -> vec3<f32>{
	return getShadedLighting(p, n, n, seed, sampleCount);
}

//getLighting for the shading normal ns, with the bumps of a normal map (see packShadingNormal in gBuffer.wgsl): the
//light arriving at p on a surface that faces ns. n: the normal of the surface, which the rays start from and which
//the rays have to leave, see getShadedDirection and getShadow
fn getShadedLighting(p: vec3<f32>, n: vec3<f32>, ns: vec3<f32>, seed: vec2<u32>, sampleCount: u32) -> vec3<f32>{
	let indirect = getIndirectLighting(p, n, ns, seed, sampleCount);
	return combineLighting(indirect, getSeededDirectSample(p, n, ns, seed, 0u, 1u));
}

//the indirect and the direct part of getLighting together
fn combineLighting(indirect: vec3<f32>, direct: vec3<f32>) -> vec3<f32>{
	return mix(indirect, direct, uniforms.directionalProbability);
}

//the sun sample of getLighting, with the random numbers of the seed
fn getSeededDirectLighting(p: vec3<f32>, n: vec3<f32>, seed: vec2<u32>) -> vec3<f32>{
	return getSeededDirectSample(p, n, n, seed, 0u, 1u);
}

//sun sample i of sampleCount per frame, each to another point on the sun disc: their average is the direct lighting.
//On its own, so the samples of a point can be spread over threads, like getIndirectPath. ns: the shading normal, see getShadedLighting
fn getSeededDirectSample(p: vec3<f32>, n: vec3<f32>, ns: vec3<f32>, seed: vec2<u32>, i: u32, sampleCount: u32) -> vec3<f32>{
	return getDirectLighting(p, n, ns, getSunRandom(seed, i, sampleCount));
}

//the random numbers of sun sample i of sampleCount, a point on the sun disc
fn getSunRandom(seed: vec2<u32>, i: u32, sampleCount: u32) -> vec2<f32> {
	let index = getSampleNumber() * sampleCount + i;
	if(BLUE_NOISE){
		return getBlueNoise(seed, index, 1u);
	}
	//~index: a seed that differs from the ones of the indirect samples
	return hash32uf(vec3<u32>(seed, ~index));
}

//the part of the sun that reaches p through the point of its disc of sun sample i, like getSeededDirectSample but without
//the cosine and the color of the sun: 0 in a shadow or when that point is behind the surface of n, else the transmission
//of the curtains on the way. Where the cosine is taken later, per pixel with its own normal: see getSunLighting in
//virtualLightmap.wgsl
fn getSeededSunVisibility(p: vec3<f32>, n: vec3<f32>, seed: vec2<u32>, i: u32, sampleCount: u32) -> vec3<f32>{
	let l = sampleSunDirection(getSunRandom(seed, i, sampleCount));
	if(dot(n, l) <= 0.){
		return vec3(0.);
	}
	return getShadowTransmission(p + n * MIN_DIST, l);
}

//the paths of getShadedLighting, the light that arrives at p after a bounce
fn getIndirectLighting(p: vec3<f32>, n: vec3<f32>, ns: vec3<f32>, seed: vec2<u32>, sampleCount: u32) -> vec3<f32>{
	var indirect = vec3(0.);
	for(var i = 0u; i < sampleCount; i++){
		indirect += getIndirectPath(p, n, ns, seed, i, sampleCount);
	}
	return indirect / f32(sampleCount);
}

//path i of the sampleCount paths of getIndirectLighting. On its own, so the paths of a point can be spread over threads.
//Around the shading normal ns, from the surface of n: see getShadedDirection
fn getIndirectPath(p: vec3<f32>, n: vec3<f32>, ns: vec3<f32>, seed: vec2<u32>, i: u32, sampleCount: u32) -> vec3<f32>{
	return sampleRay(p + n * MIN_DIST, getShadedDirection(n, ns, seed, i, sampleCount), i);
}

/*
the direction of the first ray of path i around the shading normal ns (see getShadedLighting), from the surface of n.
A direction of the hemisphere of ns that goes into that surface is mirrored by it: the ray would hit the surface itself.
The bump that faces ns doesn't see those directions, its neighbours on the surface are in the way. What it gets from
there is their light, which with an albedo as high as that of Sponza is about the light of the mirrored direction: more
like it than none. And cheaper: none was a loop over the paths to leave them out (about .5% of updateVirtualLightmap,
within the noise of the benchmark). For ns = n nothing is mirrored
 */
fn getShadedDirection(n: vec3<f32>, ns: vec3<f32>, seed: vec2<u32>, i: u32, sampleCount: u32) -> vec3<f32>{
	let rd = getIndirectDirection(ns, seed, i, sampleCount);
	return rd - n * (2. * min(dot(rd, n), 0.));
}

//the direction of the first ray of path i
fn getIndirectDirection(n: vec3<f32>, seed: vec2<u32>, i: u32, sampleCount: u32) -> vec3<f32>{
	let index = getSampleNumber() * sampleCount + i;
	var r = hash32uf(vec3<u32>(seed, index));
	if(BLUE_NOISE){
		r = getBlueNoise(seed, index, 0u);
	}
	return cosWeightedRandomHemisphereDirection(n, r);
}

//the sun sample of getShadedLighting, the light that arrives at p from the sun. r: uniform random numbers, a point on the
//sun disc
fn getDirectLighting(p: vec3<f32>, n: vec3<f32>, ns: vec3<f32>, r: vec2<f32>) -> vec3<f32>{
	return getShadow(p + n * MIN_DIST, n, ns, r) * uniforms.directionalColor * uniforms.directionalBrightness;
}

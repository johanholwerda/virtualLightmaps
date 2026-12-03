
struct Model {
	worldMatrix : mat4x4<f32>,
	inverseModel : mat4x4<f32>,
	quaternion : vec4<f32>,
	color: vec3<f32>,
	//sphere = 0
	//cube = 1
	//cylinder = 2
	//mesh = 3, the triangles of meshBuffer
	primitiveType : f32,
	//the lengths of the axes of worldMatrix, see Scene.writeModel
	scale : vec3<f32>,
}

//the boxes of the 2 children of a node. A child is a node index, or a model index | BVH_LEAF. See ModelBVH.ts
struct BVHNode {
	aMin : vec3<f32>,
	a : u32,
	aMax : vec3<f32>,
	b : u32,
	bMin : vec3<f32>,
	bMax : vec3<f32>,
}

struct HitResult{
	color : vec3<f32>,
	normal : vec3<f32>,
	distance: f32,
	//what the surfaces the ray passed through let through, their albedo each. 1 when it passed none. See traceRay
	transmission: vec3<f32>,
}

const MIN_DIST: f32 = 0.0001;
const MAX_DIST: f32 = 1e10;
//enough for the building (BVH depth 16, so at most 15 entries), see Scene.init. The stack length matters even in compute:
//32 instead of 16 made updateOctree 1.09x slower (dawn.node, D3D12)
const BVH_STACK_SIZE = 16u;
const BVH_LEAF = 0x80000000u;
//a stack entry is the distance to the node with the low bits replaced by the node index, see traceBVH
const BVH_STACK_INDEX_MASK = 0xffffu;
//the sky sphere is the last model and encloses the scene, so every ray hits something.
//Points beyond this fraction of its radius are on the sky. The farthest corner of the building is .5 m inside the sky,
//about .98 of its radius (see Scene.createSponza): at .95 the far corners of the old building counted as sky
const SKY_RADIUS = .99;

//true: traceRay keeps the model of its last hit in hitModelIndex, for a cache that is keyed on the model: see getCachedLighting
//in updateVirtualLightmap.wgsl. A pipeline constant, so the shaders that leave it false compile without the stores
override TRACK_HIT_MODEL: bool = false;
var<private> hitModelIndex: u32;
//the triangle of the last hit when that is a mesh, with TRACK_HIT_MODEL
var<private> hitTriangle: u32;

const PRIMITIVE_MESH = 3u;
//the triangle mesh of the mesh models, see LightmapMesh.ts. Declared here instead of in the including shaders, at a
//binding they leave free. Bind it with Scene.bind
@group(0) @binding(16) var<storage, read> meshBuffer : array<vec4<f32>>;
//vec4s per part of a triangle in the hit section (what intersectTriangle reads), and per triangle in the shade section,
//see getMeshTriangle
const MESH_TRIANGLE_SIZE = 3u;
const MESH_SHADE_SIZE = 3u;
//vec4s per node of the BVH: the min x, max x, min y, max y, min z and max z of its 4 children, then the children. See
//LightmapMesh.pack
const MESH_NODE_SIZE = 7u;
//a child that is a leaf: MESH_LEAF | first part << 3 | part count - 1. Else a node index, or MESH_EMPTY
const MESH_LEAF = 0x80000000u;
const MESH_EMPTY = 0xFFFFFFFFu;
//MESH_STACK_SIZE of LightmapMesh.ts
const MESH_STACK_SIZE = 32u;
const MESH_NONE = 0xFFFFFFFFu;
//the closest triangle of the last traceMesh, of the source mesh (not a part, see getMeshPartOffset)
var<private> meshHitTriangle: u32;

struct MeshTriangle {
	v0 : vec3<f32>,
	v1 : vec3<f32>,
	v2 : vec3<f32>,
	//the UV island, see LightmapMesh.createCharts
	chart : u32,
	//the corners in the chart, in local units
	c0 : vec2<f32>,
	c1 : vec2<f32>,
	c2 : vec2<f32>,
}

//a part of a triangle in the hit section, see LightmapMesh.splitTriangles: v0 + chart, v1 + triangle, v2. A large
//triangle is cut into parts with smaller boxes, every part holds the whole triangle
fn getMeshPartOffset(part: u32) -> u32 {
	return bitcast<u32>(meshBuffer[0].y) + part * MESH_TRIANGLE_SIZE;
}

//a triangle in the shade section: c0 + c1, c2 + albedo + a part of it, n0 + n1 + n2. The normals octahedral, see
//LightmapMesh.packNormal
fn getMeshShadeOffset(triangle: u32) -> u32 {
	return bitcast<u32>(meshBuffer[0].w) + triangle * MESH_SHADE_SIZE;
}

//the corners of a triangle, in the hit section
fn getMeshTriangleOffset(triangle: u32) -> u32 {
	return getMeshPartOffset(bitcast<u32>(meshBuffer[getMeshShadeOffset(triangle) + 1u].w));
}

fn getMeshTriangle(triangle: u32) -> MeshTriangle {
	let o = getMeshTriangleOffset(triangle);
	let s = getMeshShadeOffset(triangle);
	let a = meshBuffer[o];
	let c = meshBuffer[s];
	var t: MeshTriangle;
	t.v0 = a.xyz;
	t.v1 = meshBuffer[o + 1u].xyz;
	t.v2 = meshBuffer[o + 2u].xyz;
	t.chart = bitcast<u32>(a.w) & ~MESH_TRANSMIT_FLAG;
	t.c0 = c.xy;
	t.c1 = c.zw;
	t.c2 = meshBuffer[s + 1u].xy;
	return t;
}

fn meshDecodeNormal(packed: f32) -> vec3<f32> {
	let e = unpack2x16snorm(bitcast<u32>(packed));
	var n = vec3(e, 1. - abs(e.x) - abs(e.y));
	if(n.z < 0.){
		n = vec3((1. - abs(n.yx)) * select(vec2(-1.), vec2(1.), n.xy >= vec2(0.)), n.z);
	}
	return normalize(n);
}

//the local position (xyz) and the local normal (w, packed) of a corner of a triangle, for drawing the mesh
fn getMeshVertex(triangle: u32, corner: u32) -> vec4<f32> {
	let o = getMeshTriangleOffset(triangle);
	return vec4(meshBuffer[o + corner].xyz, meshBuffer[getMeshShadeOffset(triangle) + 2u][corner]);
}

//the albedo of a triangle (rgb, times the color of the model) and the chance a ray passes through it (a), rgba8 unorm.
//See LightmapMesh.packColor
fn getMeshTriangleAlbedo(triangle: u32) -> vec4<f32> {
	return unpack4x8unorm(bitcast<u32>(meshBuffer[getMeshShadeOffset(triangle) + 1u].z));
}

fn getMeshTriangleColor(triangle: u32) -> vec3<f32> {
	return getMeshTriangleAlbedo(triangle).rgb;
}

//set in the chart of a triangle (the w of its first vec4) that a ray can pass through, see LightmapMesh.pack. So the
//traversal knows it from the vec4 it loads for the hit test, and reads the albedo of those triangles only
const MESH_TRANSMIT_FLAG = 0x80000000u;

//what the surfaces the last traceMesh passed through let through, and the local distance of the farthest of them (0 when
//none). A product and not a list of the passes: a list in the traversal made updateVirtualLightmap slower, also
//without any passes
var<private> meshPassTint: vec3<f32>;
var<private> meshPassFar: f32;

//a transmissive triangle that was hit at local distance t: true when the ray passes through it, with the chance of its
//alpha (see getTransmitRandom), which only depends on the ray and the point. Then it is added to the passes
fn passSurface(ro: vec3<f32>, rd: vec3<f32>, t: f32, triangle: u32, modelIndex: u32) -> bool {
	let albedo = getMeshTriangleAlbedo(triangle);
	if(getTransmitRandom(ro + rd * t, rd) >= albedo.a){
		return false;
	}
	meshPassTint *= getSurfaceTransmission(albedo.rgb * sceneBuffer[modelIndex].color);
	meshPassFar = max(meshPassFar, t);
	return true;
}

//what a ray that passes through a surface with this albedo keeps. The root: the surfaces that let light through are
//thin closed solids (the banners and the curtains of Sponza), a ray passes 2 surfaces and gets the albedo once
fn getSurfaceTransmission(albedo: vec3<f32>) -> vec3<f32> {
	return sqrt(albedo);
}

//0 to 1, whether a ray passes through the surface it hits at p. From the hit point and the direction: those differ for
//every ray, so no seed has to come from the shaders
fn getTransmitRandom(p: vec3<f32>, rd: vec3<f32>) -> f32 {
	var h = bitcast<vec3<u32>>(p) ^ (bitcast<vec3<u32>>(rd) * vec3(747796405u, 2891336453u, 277803737u));
	//pcg3d
	h = h * 1664525u + 1013904223u;
	h.x += h.y * h.z; h.y += h.z * h.x; h.z += h.x * h.y;
	h ^= h >> vec3(16u);
	h.x += h.y * h.z; h.y += h.z * h.x; h.z += h.x * h.y;
	return f32(h.x >> 8u) / 16777216.;
}

//the size of a chart in local units
fn getMeshChartSize(chart: u32) -> vec2<f32> {
	return meshBuffer[bitcast<u32>(meshBuffer[0].z) + chart].xy;
}

//the barycentrics (v1, v2) of the point on the triangle closest to p, near enough when p is on its plane
fn getMeshBarycentrics(t: MeshTriangle, p: vec3<f32>) -> vec2<f32> {
	let e1 = t.v1 - t.v0;
	let e2 = t.v2 - t.v0;
	let w = p - t.v0;
	let d00 = dot(e1, e1);
	let d01 = dot(e1, e2);
	let d11 = dot(e2, e2);
	let d20 = dot(w, e1);
	let d21 = dot(w, e2);
	let den = d00 * d11 - d01 * d01;
	if(den <= 0.){
		return vec2(0.);
	}
	var b = max(vec2(d11 * d20 - d01 * d21, d00 * d21 - d01 * d20) / den, vec2(0.));
	let sum = b.x + b.y;
	if(sum > 1.){
		b /= sum;
	}
	return b;
}

//the distance along the ray (x) and the barycentrics (yz) of the hit, x is MAX_DIST on a miss. w: whether a ray can pass
//through the triangle (MESH_TRANSMIT_FLAG), 1 or 0. Moeller-Trumbore, both sides
fn intersectTriangle(ro: vec3<f32>, rd: vec3<f32>, part: u32) -> vec4<f32> {
	let o = getMeshPartOffset(part);
	let a = meshBuffer[o];
	let v0 = a.xyz;
	let e1 = meshBuffer[o + 1u].xyz - v0;
	let e2 = meshBuffer[o + 2u].xyz - v0;
	let pv = cross(rd, e2);
	let det = dot(e1, pv);
	if(abs(det) < 1e-12){
		return vec4(MAX_DIST, 0., 0., 0.);
	}
	let invDet = 1. / det;
	let tv = ro - v0;
	let u = dot(tv, pv) * invDet;
	let qv = cross(tv, e1);
	let v = dot(rd, qv) * invDet;
	if(u < 0. || v < 0. || u + v > 1.){
		return vec4(MAX_DIST, 0., 0., 0.);
	}
	return vec4(dot(e2, qv) * invDet, u, v, select(0., 1., (bitcast<u32>(a.w) & MESH_TRANSMIT_FLAG) != 0u));
}

//the local normal (xyz) and the local distance (w) of the closest triangle, w is MAX_DIST on a miss. Keeps the triangle in
//meshHitTriangle. The normal is the smooth one, on the side the ray comes from: a mesh doesn't have to be closed.
//The BVH is in local space and 4 wide, see LightmapMesh.pack: the boxes of the 4 children are tested at once, the
//nearest that is hit is visited next and the others are pushed, the farthest first.
//A transmissive triangle that the ray passes through (see passSurface) is no hit, it goes into meshPassTint. The
//traversal doesn't visit the triangles in order, so a pass can be behind the closest hit: see getModelHit.
//anyHit: stops at the first triangle that stops the ray (a shadow ray), not the closest one. modelIndex: for the passes
fn traceMesh(ro: vec3<f32>, rd: vec3<f32>, distBound: vec2<f32>, anyHit: bool, modelIndex: u32) -> vec4<f32> {
	let nodeOffset = bitcast<u32>(meshBuffer[0].x);
	let invRd = getInverseDirection(rd);
	let roInvRd = ro * invRd;

	var stack: array<u32, MESH_STACK_SIZE>;
	var stackSize = 0u;
	//a node index, or a leaf (MESH_LEAF)
	var node = 0u;
	var best = vec3(distBound.y, 0., 0.);
	var bestTriangle = MESH_NONE;
	meshPassTint = vec3(1.);
	meshPassFar = 0.;
	loop {
		var pop = true;
		if(node >= MESH_LEAF){
			let first = (node & ~MESH_LEAF) >> 3u;
			let count = (node & 7u) + 1u;
			for(var i = 0u; i < count; i++){
				let hit = intersectTriangle(ro, rd, first + i);
				if(hit.x >= distBound.x && hit.x < best.x){
					if(hit.w > 0. && passSurface(ro, rd, hit.x, bitcast<u32>(meshBuffer[getMeshPartOffset(first + i) + 1u].w), modelIndex)){
						continue;
					}
					best = hit.xyz;
					bestTriangle = first + i;
					if(anyHit){
						break;
					}
				}
			}
			if(anyHit && bestTriangle != MESH_NONE){
				break;
			}
		}else{
			//the slabs of the 4 boxes, an axis per vec4 (see intersectAABB)
			let o = nodeOffset + node * MESH_NODE_SIZE;
			let x0 = fma(meshBuffer[o], vec4(invRd.x), -vec4(roInvRd.x));
			let x1 = fma(meshBuffer[o + 1u], vec4(invRd.x), -vec4(roInvRd.x));
			let y0 = fma(meshBuffer[o + 2u], vec4(invRd.y), -vec4(roInvRd.y));
			let y1 = fma(meshBuffer[o + 3u], vec4(invRd.y), -vec4(roInvRd.y));
			let z0 = fma(meshBuffer[o + 4u], vec4(invRd.z), -vec4(roInvRd.z));
			let z1 = fma(meshBuffer[o + 5u], vec4(invRd.z), -vec4(roInvRd.z));
			let children = bitcast<vec4<u32>>(meshBuffer[o + 6u]);
			let tNear = max(max(min(x0, x1), min(y0, y1)), max(min(z0, z1), vec4(0.)));
			let tFar = min(min(max(x0, x1), max(y0, y1)), max(z0, z1));
			let isHit = (tNear <= tFar) & (tNear < vec4(best.x)) & (children != vec4(MESH_EMPTY));
			var d = select(vec4(MAX_DIST), tNear, isHit);
			var c = children;
			//nearest first, a sorting network
			if(d.y < d.x){ d = d.yxzw; c = c.yxzw; }
			if(d.w < d.z){ d = d.xywz; c = c.xywz; }
			if(d.z < d.x){ d = d.zyxw; c = c.zyxw; }
			if(d.w < d.y){ d = d.xwzy; c = c.xwzy; }
			if(d.z < d.y){ d = d.xzyw; c = c.xzyw; }
			if(d.x < MAX_DIST){
				node = c.x;
				pop = false;
				if(d.w < MAX_DIST && stackSize < MESH_STACK_SIZE){
					stack[stackSize] = c.w;
					stackSize++;
				}
				if(d.z < MAX_DIST && stackSize < MESH_STACK_SIZE){
					stack[stackSize] = c.z;
					stackSize++;
				}
				if(d.y < MAX_DIST && stackSize < MESH_STACK_SIZE){
					stack[stackSize] = c.y;
					stackSize++;
				}
			}
		}
		if(pop){
			if(stackSize == 0u){
				break;
			}
			stackSize--;
			node = stack[stackSize];
		}
	}

	if(bestTriangle == MESH_NONE){
		meshHitTriangle = MESH_NONE;
		return vec4(0., 0., 0., MAX_DIST);
	}
	//bestTriangle is a part
	let o = getMeshPartOffset(bestTriangle);
	let v0 = meshBuffer[o];
	let v1 = meshBuffer[o + 1u];
	let v2 = meshBuffer[o + 2u];
	meshHitTriangle = bitcast<u32>(v1.w);
	let normals = meshBuffer[getMeshShadeOffset(meshHitTriangle) + 2u];
	let w = vec3(1. - best.y - best.z, best.y, best.z);
	var n = meshDecodeNormal(normals.x) * w.x + meshDecodeNormal(normals.y) * w.y + meshDecodeNormal(normals.z) * w.z;
	let geometric = cross(v1.xyz - v0.xyz, v2.xyz - v0.xyz);
	n = select(n, -n, dot(geometric, rd) > 0.);
	return vec4(normalize(n), best.x);
}

fn isSky(p: vec3<f32>) -> bool {
	let sky = sceneBuffer[u32(uniforms.modelCount) - 1u];
	return length((sky.inverseModel * vec4(p, 1.)).xyz) > SKY_RADIUS;
}

fn iSphere(ro: vec3<f32>, rd: vec3<f32>, distBound: vec2<f32>, sphereRadius: f32) -> vec4<f32> {
    let b = dot(ro, rd);
    let c = dot(ro, ro) - sphereRadius * sphereRadius;
    let h = b * b - c;

    if (h < 0.0) {
        return vec4(0,0,0, MAX_DIST);
    } else {
        let h_sqrt = sqrt(h);
        let d1 = -b - h_sqrt;
        let d2 = -b + h_sqrt;

        if (d1 >= distBound.x && d1 <= distBound.y) {
            let normal = normalize(ro + rd * d1);
            return vec4(normal, d1);
        } else if (d2 >= distBound.x && d2 <= distBound.y) {
            let normal = normalize(ro + rd * d2);
            return vec4(normal, d2);
        } else {
            return vec4(0,0,0, MAX_DIST);
        }
    }
}

fn iBox(ro: vec3<f32>, rd: vec3<f32>, distBound: vec2<f32>, boxSize: vec3<f32>) -> vec4<f32> {
    let m = sign(rd) / max(abs(rd), vec3<f32>(1e-8));
    let n = m * ro;
    let k = abs(m) * boxSize;

    let t1 = -n - k;
    let t2 = -n + k;

    let tN = max(max(t1.x, t1.y), t1.z);
    let tF = min(min(t2.x, t2.y), t2.z);

    if (tN > tF || tF <= 0.0) {
        return vec4<f32>(vec3<f32>(0.0), MAX_DIST);
    } else {
        let normal = -sign(rd) * step(t1.yzx, t1.xyz) * step(t1.zxy, t1.xyz);

        if (tN >= distBound.x && tN <= distBound.y) {
            return vec4(normal, tN);
        } else if (tF >= distBound.x && tF <= distBound.y) {
            return vec4(normal, tF);
        } else {
            return vec4(0,0,0, MAX_DIST);
        }
    }
}

fn iCylinder(ro: vec3<f32>, rd: vec3<f32>, distBound: vec2<f32>, pa: vec3<f32>, pb: vec3<f32>, ra: f32) -> vec4<f32> {
    let ca = pb - pa;
    let oc = ro - pa;

    let caca = dot(ca, ca);
    let card = dot(ca, rd);
    let caoc = dot(ca, oc);

    let a = caca - card * card;
    let b = caca * dot(oc, rd) - caoc * card;
    let c = caca * dot(oc, oc) - caoc * caoc - ra * ra * caca;
    let h = b * b - a * c;

    if (h < 0.0) {
        return vec4(0,0,0, MAX_DIST);
    }

    let h_sqrt = sqrt(h);
    let d = (-b - h_sqrt) / a;

    let y = caoc + d * card;
    if (y > 0.0 && y < caca && d >= distBound.x && d <= distBound.y) {
        let normal = (oc + d * rd - ca * y / caca) / ra;
        return vec4(normal, d);
    }

	let d2 = (select(caca, 0., y < 0.0) - caoc) / card;

    if (abs(b + a * d2) < h_sqrt && d2 >= distBound.x && d2 <= distBound.y) {
        let normal = normalize(ca * sign(y) / caca);
        return vec4(normal, d2);
    } else {
        return vec4(0,0,0, MAX_DIST);
    }
}

fn rotateQuaternion(q: vec4<f32>, v: vec3<f32>) -> vec3<f32> {
    let temp = cross(q.xyz, v) + q.w * v;
    return v + 2.0 * cross(q.xyz, temp);
}

//the local normal (xyz) and the world distance (w) of the hit, w is MAX_DIST on a miss.
//Reads only the inverse matrix and the type of the model, not the whole Model.
//Together with isOccluded for the shadow rays, that made updateOctree 1.25x faster (dawn.node, D3D12). Each alone was slower.
//maxDist: the world distance of the closest hit so far, MAX_DIST when none. Only a mesh uses it, see below, and anyHit
//(see traceMesh)
fn getModelHit(ro: vec3<f32>, rd: vec3<f32>, modelIndex: u32, maxDist: f32, anyHit: bool) -> vec4<f32> {
	let distBound = vec2(MIN_DIST, MAX_DIST);

	let invModel = sceneBuffer[modelIndex].inverseModel;
	let localRo = (invModel * vec4(ro, 1.0)).xyz;
	let localRdScaled = (invModel * vec4(rd, 0.0)).xyz;
	let rdScale = length(localRdScaled);
	let localRd = localRdScaled / rdScale;

	var hit = vec4<f32>(vec3<f32>(0.0), MAX_DIST);

	// Check intersection based on primitive type
	switch(u32(sceneBuffer[modelIndex].primitiveType)) {
		case 0u: {
			hit = iSphere(localRo, localRd, distBound, 1.0);
			break;
		}
		case 1u: {
			hit = iBox(localRo, localRd, distBound, vec3(1.));
			break;
		}
		case 2u: {
			hit = iCylinder(localRo, localRd, distBound, vec3(0., -1., 0.), vec3(0., 1., 0.), 1.);
			break;
		}
		//the mesh fits the -1 to 1 cube, like the primitives: only the rays that hit the cube go through its BVH.
		//And only up to the closest hit so far: a ray that is stopped in front of the cube skips the mesh, and the
		//others skip the nodes behind that hit. The threads of a wave wait on the one that is in the mesh, so every
		//ray that stays out of it counts
		case PRIMITIVE_MESH: {
			//in local units, like the distances of the local ray
			let meshBound = vec2(MIN_DIST, min(maxDist * rdScale, MAX_DIST));
			//from outside the cube its distance is where the ray enters it, from inside where it leaves it: then the
			//mesh can be closer than the hit so far, whatever that distance is
			let outside = any(abs(localRo) > vec3(1.));
			meshPassTint = vec3(1.);
			if(iBox(localRo, localRd, distBound, vec3(1.)).w < select(MAX_DIST, meshBound.y, outside)){
				//a surface the ray passed through can be behind the closest hit, its tint doesn't count then. The
				//traversal runs again up to that hit: it decides the passes the same way, so it finds the ones in front
				//of it. Rare, the near child is visited first. A loop and not a second call: each call is a copy of
				//the traversal in the shader
				var bound = meshBound;
				var triangle = MESH_NONE;
				for(var run = 0u; run < 2u; run++){
					let runHit = traceMesh(localRo, localRd, bound, anyHit, modelIndex);
					if(run == 0u){
						hit = runHit;
						triangle = meshHitTriangle;
					}
					//a shadow ray is either stopped or reaches the sky through all of them
					if(anyHit || hit.w == MAX_DIST || meshPassFar < hit.w){
						break;
					}
					bound.y = hit.w;
				}
				meshHitTriangle = triangle;
			}
			break;
		}
		default: { break; }
	}

	if(hit.w == MAX_DIST) {
		return hit;
	}
/*	if(dot(localRd, hit.xyz) < 0.0) {
		//reject back faces
		return hit;
	}*/

	//to the world distance: the local ray was normalized, which divided its length by rdScale
	hit.w /= rdScale;

	return hit;
}

fn intersectModel(ro: vec3<f32>, rd: vec3<f32>, modelIndex: u32, result: ptr<function, HitResult>, anyHit: bool) {
	let hit = getModelHit(ro, rd, modelIndex, (*result).distance, anyHit);
	//the surfaces of a mesh the ray passed through, all in front of the closest hit so far (see getModelHit)
	if(u32(sceneBuffer[modelIndex].primitiveType) == PRIMITIVE_MESH){
		(*result).transmission *= meshPassTint;
	}

	// Keep track of closest hit
	if (hit.w < (*result).distance) {
		(*result).normal = normalize(rotateQuaternion(sceneBuffer[modelIndex].quaternion, hit.xyz));
		(*result).color = sceneBuffer[modelIndex].color;
		//traceMesh set meshHitTriangle, for the other primitives it is from an earlier mesh
		if(u32(sceneBuffer[modelIndex].primitiveType) == PRIMITIVE_MESH){
			(*result).color *= getMeshTriangleColor(meshHitTriangle);
		}
		(*result).distance = hit.w;
		if(TRACK_HIT_MODEL){
			hitModelIndex = modelIndex;
			hitTriangle = meshHitTriangle;
		}
	}
}

//large instead of infinite for axis aligned rays, so a ray in the plane of a box side gives no NaN
fn getInverseDirection(rd: vec3<f32>) -> vec3<f32> {
	return select(vec3(-1.), vec3(1.), rd >= vec3(0.)) / max(abs(rd), vec3(1e-8));
}

//the distances to where the ray enters (x) and leaves (y) the box, x > y when it misses the line. x is negative when ro is inside
//roInvRd: ro * invRd, so a side is a single fma
fn intersectAABB(roInvRd: vec3<f32>, invRd: vec3<f32>, boxMin: vec3<f32>, boxMax: vec3<f32>) -> vec2<f32> {
	let t0 = fma(boxMin, invRd, -roInvRd);
	let t1 = fma(boxMax, invRd, -roInvRd);
	let tNear = min(t0, t1);
	let tFar = max(t0, t1);
	return vec2(max(max(tNear.x, tNear.y), tNear.z), min(min(tFar.x, tFar.y), tFar.z));
}

//the distance to an inner node, MAX_DIST when the ray misses it or the child is a leaf
fn getNodeDistance(t: vec2<f32>, child: u32) -> f32 {
	let tNear = max(t.x, 0.);
	return select(MAX_DIST, tNear, t.y >= tNear && child < BVH_LEAF);
}

//the distance to a leaf box, like iBox: where the ray enters it, or leaves it when ro is inside. MAX_DIST when it misses the box
//or the child is a node
fn getLeafDistance(t: vec2<f32>, child: u32) -> f32 {
	let d = select(t.y, t.x, t.x >= MIN_DIST);
	return select(MAX_DIST, d, t.x <= t.y && d >= MIN_DIST && child >= BVH_LEAF);
}

//the normal of the side where the ray enters the box, like iBox (also when ro is inside)
fn getAABBNormal(ro: vec3<f32>, invRd: vec3<f32>, boxMin: vec3<f32>, boxMax: vec3<f32>) -> vec3<f32> {
	let tNear = min((boxMin - ro) * invRd, (boxMax - ro) * invRd);
	return normalize(-sign(invRd) * step(tNear.yzx, tNear.xyz) * step(tNear.zxy, tNear.xyz));
}

//the BVH models, see ModelBVH.ts. Their boxes are the leaves, so a leaf is hit when the box test of its parent is.
//Visits the near child next and pushes the far one. A stack entry is the distance to the node, truncated, with the
//node index in the low 16 bits: that is never more than the distance, so a node is only skipped when it is behind the hit
//anyHit: stops at the first leaf that is hit
fn traceBVH(ro: vec3<f32>, rd: vec3<f32>, result: ptr<function, HitResult>, anyHit: bool) {
	let invRd = getInverseDirection(rd);
	let roInvRd = ro * invRd;

	var stack: array<u32, BVH_STACK_SIZE>;
	var stackSize = 0u;
	var nodeIndex = 0u;
	//the leaf that was hit, a node index (0) when none
	var hitModel = 0u;

	loop {
		let node = bvhBuffer[nodeIndex];
		let tA = intersectAABB(roInvRd, invRd, node.aMin, node.aMax);
		let tB = intersectAABB(roInvRd, invRd, node.bMin, node.bMax);

		let leafA = getLeafDistance(tA, node.a);
		if(leafA < (*result).distance) {
			(*result).distance = leafA;
			(*result).normal = getAABBNormal(ro, invRd, node.aMin, node.aMax);
			hitModel = node.a;
		}
		let leafB = getLeafDistance(tB, node.b);
		if(leafB < (*result).distance) {
			(*result).distance = leafB;
			(*result).normal = getAABBNormal(ro, invRd, node.bMin, node.bMax);
			hitModel = node.b;
		}
		if(anyHit && hitModel >= BVH_LEAF) {
			break;
		}

		let dA = getNodeDistance(tA, node.a);
		let dB = getNodeDistance(tB, node.b);
		let visitA = dA < (*result).distance;
		let visitB = dB < (*result).distance;
		if(visitA && visitB) {
			let aIsNear = dA <= dB;
			nodeIndex = select(node.b, node.a, aIsNear);
			stack[stackSize] = (bitcast<u32>(max(dA, dB)) & ~BVH_STACK_INDEX_MASK) | select(node.a, node.b, aIsNear);
			stackSize++;
			continue;
		}
		if(visitA || visitB) {
			nodeIndex = select(node.b, node.a, visitA);
			continue;
		}

		//pop the nearest node that is not behind a hit that was found after it was pushed
		var found = false;
		while(stackSize > 0u) {
			stackSize--;
			let entry = stack[stackSize];
			if(bitcast<f32>(entry & ~BVH_STACK_INDEX_MASK) < (*result).distance) {
				nodeIndex = entry & BVH_STACK_INDEX_MASK;
				found = true;
				break;
			}
		}
		if(!found) {
			break;
		}
	}

	if(hitModel >= BVH_LEAF) {
		(*result).color = sceneBuffer[hitModel & ~BVH_LEAF].color;
		if(TRACK_HIT_MODEL){
			hitModelIndex = hitModel & ~BVH_LEAF;
		}
	}
}

/*
the closest hit: the static models through the BVH, then the other models one by one (from the last, see below), then
the sky (the last model) when nothing was hit. The models are in this order in sceneBuffer, see Scene.ts.
A surface that lets light through (the banners and the curtains, see Scene.SPONZA_TRANSMISSION) is passed with its chance of
getTransmitRandom: the ray goes on behind it, and transmission gets its albedo (see passSurface). So that part of the
light goes through it, in its color, and the rest is reflected by it. The callers multiply the light of the path with
transmission. The passes are decided in the traversal of the mesh, so a ray through a curtain is still 1 traversal.
anyHit: a shadow ray, the hit is any surface that stops the ray instead of the closest, and the sky when none does:
its normal and color are of no use then, transmission is what reaches the sky. See getShadowTransmission
 */
fn traceRay(ro: vec3<f32>, rd: vec3<f32>, anyHit: bool) -> HitResult {
	var result: HitResult;
	result.distance = MAX_DIST;
	result.transmission = vec3(1.);
	let bvhModelCount = u32(uniforms.bvhModelCount);
	let skyIndex = u32(uniforms.modelCount) - 1u;

	if(bvhModelCount > 0u) {
		traceBVH(ro, rd, &result, anyHit);
	}

	//the last models first: the dynamic primitives are after the static mesh (see Scene.ts). Their hit limits the
	//traversal of the mesh, and the surfaces of the mesh it passes are then in front of any other hit: the
	//transmission only needs the closest hit of the mesh, see getModelHit. With more than 1 mesh a later mesh could stop
	//the ray in front of a pass of an earlier one
	for(var i = skyIndex; i > bvhModelCount; i--) {
		if(anyHit && result.distance < MAX_DIST) {
			break;
		}
		intersectModel(ro, rd, i - 1u, &result, anyHit);
	}

	if(result.distance == MAX_DIST) {
		intersectModel(ro, rd, skyIndex, &result, false);
	}
	return result;
}

//the part of the light of the sky that reaches ro along rd: 0 when a static or dynamic model is in the way, the albedo of
//the curtains it passes through else (see traceRay). Stops at the first surface that stops it
fn getShadowTransmission(ro: vec3<f32>, rd: vec3<f32>) -> vec3<f32> {
	let bvhModelCount = u32(uniforms.bvhModelCount);
	if(bvhModelCount > 0u) {
		let invRd = getInverseDirection(rd);
		let roInvRd = ro * invRd;
		var stack: array<u32, BVH_STACK_SIZE>;
		var stackSize = 0u;
		var nodeIndex = 0u;

		loop {
			let node = bvhBuffer[nodeIndex];
			let tA = intersectAABB(roInvRd, invRd, node.aMin, node.aMax);
			let tB = intersectAABB(roInvRd, invRd, node.bMin, node.bMax);
			if(getLeafDistance(tA, node.a) < MAX_DIST || getLeafDistance(tB, node.b) < MAX_DIST) {
				return vec3(0.);
			}
			let visitA = getNodeDistance(tA, node.a) < MAX_DIST;
			let visitB = getNodeDistance(tB, node.b) < MAX_DIST;
			if(visitA && visitB) {
				nodeIndex = node.a;
				stack[stackSize] = node.b;
				stackSize++;
				continue;
			}
			if(visitA || visitB) {
				nodeIndex = select(node.b, node.a, visitA);
				continue;
			}
			if(stackSize == 0u) {
				break;
			}
			stackSize--;
			nodeIndex = stack[stackSize];
		}
	}

	//a mesh is passed with anyHit: its passes are in meshPassTint, in any order. Any other hit stops it. Not through
	//traceRay: this lean loop was 1.03x faster for updateVirtualLightmap (Chrome, D3D12)
	let skyIndex = u32(uniforms.modelCount) - 1u;
	var transmission = vec3(1.);
	for(var i = bvhModelCount; i < skyIndex; i++) {
		if(getModelHit(ro, rd, i, MAX_DIST, true).w < MAX_DIST) {
			return vec3(0.);
		}
		if(u32(sceneBuffer[i].primitiveType) == PRIMITIVE_MESH){
			transmission *= meshPassTint;
		}
	}
	return transmission;
}

//the MESH models into the gBuffer, like forward.wgsl. No vertex buffer: the vertices are pulled from meshBuffer, the
//triangles of the ray tracer (see getMeshVertex in rayTraceScene.wgsl), so the drawn and the traced mesh are the same
//and the triangle index goes in the gBuffer for the virtual lightmap. The normal maps from surfaceBuffer and normalMaps,
//see NormalMaps.ts: into the shadingNormal target, the normalDepth target keeps the smooth normal
struct Uniforms {
	viewProjection : mat4x4<f32>,
	lightDirection : vec3<f32>,
	cameraPosition : vec3<f32>,
	modelCount : f32,
	bvhModelCount : f32,
	//the first MESH instance in modelIndicesByType
	instanceOffset : f32,
	//how much of the bumps of the normal maps: 0 the smooth normal, 1 the normal maps as they are. See getShadingNormal
	normalMapStrength : f32,
}

struct VertexOutput {
	@builtin(position) position : vec4<f32>,
	@location(0) normal : vec3<f32>,
	@location(1) world : vec3<f32>,
	@location(2) @interpolate(flat) modelIndex : u32,
	@location(3) @interpolate(flat) triangle : u32,
	//the texture UV, for the normal map
	@location(4) uv : vec2<f32>,
	//the world tangent of the normal map, not at right angles to the normal yet
	@location(5) tangent : vec3<f32>,
	//the layer word of the triangle, see getSurfaceOffset
	@location(6) @interpolate(flat) normalMap : u32,
}

struct FragmentOutput {
	@location(0) color : vec4<f32>,
	//see includes/gBuffer.wgsl
	@location(1) normalDepth : vec2<u32>,
	//the model and the triangle, see forward.wgsl
	@location(2) modelTriangle : u32,
	//see includes/gBuffer.wgsl
	@location(3) shadingNormal : u32,
}

@group(0) @binding(0) var<uniform> uniforms : Uniforms;
@group(0) @binding(1) var<storage, read> sceneBuffer : array<Model>;
@group(0) @binding(2) var<storage, read> bvhBuffer : array<BVHNode>;
@group(0) @binding(3) var<storage, read> modelIndicesByType : array<u32>;
//per triangle the texture UVs, the tangents and the normal map, see getSurfaceOffset
@group(0) @binding(4) var<storage, read> surfaceBuffer : array<vec4<f32>>;
//the normal maps, a layer each. In tangent space, +y up (glTF)
@group(0) @binding(5) var normalMaps : texture_2d_array<f32>;
@group(0) @binding(6) var normalMapSampler : sampler;

//NORMAL_MAP_NONE and NORMAL_MAP_FLIP of NormalMaps.ts: the layer word of a triangle without a normal map, and the bit
//of a triangle whose bitangent is -cross(normal, tangent)
const NORMAL_MAP_NONE = 0xFFFFu;
const NORMAL_MAP_FLIP = 0x10000u;
//SURFACE_VEC4S of NormalMaps.ts
const SURFACE_SIZE = 3u;

//a triangle in surfaceBuffer: uv0 + uv1, uv2 + the layer word + 0, the tangents of the corners (octahedral like the
//normals, see meshDecodeNormal) + 0
fn getSurfaceOffset(triangle: u32) -> u32 {
	return triangle * SURFACE_SIZE;
}

/*
the normal with the bumps of the normal map of the triangle. n: the smooth normal, normalized. tangent: the interpolated
tangent. normalMap: the layer word of the triangle.
Sampled also for a triangle without a normal map: textureSample needs uniform control flow, and the 2 triangles of a quad
of pixels can differ. Scaled like the scale of a glTF normalTexture: the tangent part of the normal by normalMapStrength
 */
fn getShadingNormal(n: vec3<f32>, tangent: vec3<f32>, uv: vec2<f32>, normalMap: u32) -> vec3<f32> {
	let layer = normalMap & 0xFFFFu;
	let sampled = textureSample(normalMaps, normalMapSampler, uv, min(layer, textureNumLayers(normalMaps) - 1u)).xyz * 2. - 1.;
	//Gram-Schmidt: the tangent along the surface of the smooth normal
	let t = tangent - n * dot(tangent, n);
	if(layer == NORMAL_MAP_NONE || dot(t, t) < 1e-10){
		return n;
	}
	let tangentUnit = normalize(t);
	let bitangent = cross(n, tangentUnit) * select(1., -1., (normalMap & NORMAL_MAP_FLIP) != 0u);
	let bump = vec3(sampled.xy * uniforms.normalMapStrength, max(sampled.z, 1e-3));
	return normalize(tangentUnit * bump.x + bitangent * bump.y + n * bump.z);
}

@vertex
fn vs_main(@builtin(vertex_index) vertexIndex : u32, @builtin(instance_index) instanceIndex : u32) -> VertexOutput {
	var output : VertexOutput;
	let modelIndex = modelIndicesByType[u32(uniforms.instanceOffset) + instanceIndex];
	let model = sceneBuffer[modelIndex];
	let triangle = vertexIndex / 3u;
	let vertex = getMeshVertex(triangle, vertexIndex % 3u);
	let world = model.worldMatrix * vec4(vertex.xyz, 1.);
	output.position = uniforms.viewProjection * world;
	output.normal = rotateQuaternion(model.quaternion, meshDecodeNormal(vertex.w));
	output.world = world.xyz;
	output.modelIndex = modelIndex;
	output.triangle = triangle;

	let corner = vertexIndex % 3u;
	let s = getSurfaceOffset(triangle);
	let uv01 = surfaceBuffer[s];
	let uv2 = surfaceBuffer[s + 1u];
	output.uv = select(select(uv2.xy, uv01.zw, corner == 1u), uv01.xy, corner == 0u);
	output.tangent = rotateQuaternion(model.quaternion, meshDecodeNormal(surfaceBuffer[s + 2u][corner]));
	output.normalMap = bitcast<u32>(uv2.z);
	return output;
}

@fragment
fn fs_main(input: VertexOutput) -> FragmentOutput {
	var output: FragmentOutput;
	//drawn without face culling, like traceMesh hits both sides: Sponza has surfaces of a single side. The normal is put
	//on the side the camera is on, like traceMesh: from the geometric normal, the smooth one can face away near the
	//silhouette
	let t = getMeshTriangle(input.triangle);
	let geometric = rotateQuaternion(sceneBuffer[input.modelIndex].quaternion, cross(t.v1 - t.v0, t.v2 - t.v0));
	let side = select(1., -1., dot(geometric, input.world - uniforms.cameraPosition) > 0.);
	let smoothNormal = normalize(input.normal);
	let n = smoothNormal * side;
	//on the same side: seen from the back a bump is a dent, the surface is a thin sheet
	let shadingNormal = getShadingNormal(smoothNormal, input.tangent, input.uv, input.normalMap) * side;
	output.color = vec4(sceneBuffer[input.modelIndex].color * getMeshTriangleColor(input.triangle), 1.);
	//the distance along the camera ray, like the analytic hits of forward.wgsl
	output.normalDepth = packNormalDepth(n, distance(input.world, uniforms.cameraPosition));
	output.modelTriangle = packModelTriangle(input.modelIndex, input.triangle);
	output.shadingNormal = packShadingNormal(shadingNormal);
	return output;
}

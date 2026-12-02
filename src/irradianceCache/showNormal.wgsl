struct VertexInput {
	@location(0) position : vec3<f32>,
	@location(1) uv : vec2<f32>
}

struct VertexOutput {
  @builtin(position) position : vec4<f32>,
  @location(0) uv : vec2<f32>,
}

//the packed normalDepth target of the gBuffer, or with SHADING_NORMAL its shadingNormal target. See includes/gBuffer.wgsl
@group(0) @binding(0) var texture: texture_2d<u32>;
override SHADING_NORMAL: bool = false;

@vertex
fn vs_main(input: VertexInput) -> VertexOutput {
	var output : VertexOutput;
	output.position = vec4<f32>(input.position, 1.);
	output.uv = input.uv;
	return output;
}

@fragment
fn fs_main(input: VertexOutput) -> @location(0) vec4<f32> {
  let coord = vec2<u32>(input.position.xy);
  var normal: vec3<f32>;
  if(SHADING_NORMAL){
    normal = loadShadingNormal(texture, coord);
  }else{
    normal = loadNormalDepth(texture, coord).xyz;
  }
  return vec4(normal * .5 + .5, 1.);
}

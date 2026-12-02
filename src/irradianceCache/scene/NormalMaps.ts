import Renderer from "webGPU-framework/renderer/render/Renderer";
import Texture from "webGPU-framework/renderer/texture/Texture";
import ShaderBase from "webGPU-framework/renderer/material/ShaderBase";
import LogGL from "webGPU-framework/renderer/core/LogGL";
import GLBGeometry from "./GLBGeometry";
import LightmapMesh from "./LightmapMesh";

//NORMAL_MAP_NONE of forwardMesh.wgsl: the layer of a triangle without a normal map
const NORMAL_MAP_NONE = 0xFFFF;
//NORMAL_MAP_FLIP of forwardMesh.wgsl: set in the layer word of a triangle whose bitangent is -cross(normal, tangent)
const NORMAL_MAP_FLIP = 0x10000;
//vec4s per triangle in surfaceBuffer, see getSurfaceOffset in forwardMesh.wgsl
const SURFACE_VEC4S = 3;

/*
The glTF normal maps of a mesh, for the shading normal of the raster (see forwardMesh.wgsl): the normal the virtual
lightmap traces its rays around, see trace_main in updateVirtualLightmap.wgsl. The ray tracer doesn't use them, its hits
keep the smooth normal.
-texture: the normal maps of all the materials in 1 texture_2d_array, a layer per image, with mips. Images with the
 same bytes are 1 layer, see GLBLoader. All at the size of the first one: an image of another size is left out
-surfaceBuffer: per triangle (in the order of the source mesh, the triangle index of the raster): the texture UVs and the
 tangents of its corners, and its layer. Apart from meshBuffer, which is the ray tracer's: its layout is tuned for the
 traversal (see LightmapMesh)
A triangle gets a layer when its material has a normal map and its corners have a TANGENT (see GLBGeometry.tangents)
 */
export default class NormalMaps {
  private renderer: Renderer;
  public texture!: Texture;
  public surfaceBuffer!: GPUBuffer;
  public sampler: GPUSampler;
  //the layers in use, and the triangles that have one: for the log
  public layerCount = 0;
  public mappedTriangles = 0;

  constructor(renderer: Renderer) {
    this.renderer = renderer;
    //wrapping, the UVs of Sponza tile. Anisotropic: most of what is seen of a floor or a wall is at an angle
    this.sampler = renderer.device.createSampler({
      addressModeU: 'repeat',
      addressModeV: 'repeat',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      maxAnisotropy: 8,
    });
  }

  //images: the decoded images of the .glb by their glTF index, see GLBLoader
  public init(geometry: GLBGeometry, images: Map<number, ImageBitmap>) {
    const layers: ImageBitmap[] = [];
    const materialLayers = geometry.materials.map((material, i) => {
      const normalTexture = material.normalTexture;
      if (!normalTexture) return NORMAL_MAP_NONE;
      if ((normalTexture.texCoord ?? 0) != 0) {
        LogGL.warn('NormalMaps: material', i, 'uses TEXCOORD_' + normalTexture.texCoord, 'for its normal map, only TEXCOORD_0 is supported');
        return NORMAL_MAP_NONE;
      }
      const image = images.get(geometry.json.textures[normalTexture.index].source);
      if (!image) return NORMAL_MAP_NONE;
      if (layers.length && (image.width != layers[0].width || image.height != layers[0].height)) {
        LogGL.warn('NormalMaps: the normal map of material', i, 'is', image.width, 'x', image.height, 'the others', layers[0].width, 'x', layers[0].height, ': left out');
        return NORMAL_MAP_NONE;
      }
      let layer = layers.indexOf(image);
      if (layer < 0) layer = layers.push(image) - 1;
      return layer;
    });
    this.layerCount = layers.length;
    if (layers.length >= NORMAL_MAP_NONE) throw new Error('NormalMaps: more normal maps than the layer bits of surfaceBuffer');

    //a texture_2d_array needs a layer, also when there is nothing in it
    const width = layers[0]?.width ?? 1, height = layers[0]?.height ?? 1;
    this.texture = new Texture(this.renderer, width, height, Math.max(layers.length, 1), {
      format: 'rgba8unorm',
      viewDimension: '2d-array',
      useMips: true,
      //copyExternalImageToTexture and generateMipmaps render into it
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    layers.forEach((image, layer) => {
      this.renderer.device.queue.copyExternalImageToTexture({source: image}, {texture: this.texture.gpuTexture, origin: [0, 0, layer]}, [width, height]);
    });
    if (layers.length) this.renderer.generateMipmaps(this.texture);

    this.surfaceBuffer = this.createSurfaceBuffer(geometry, materialLayers);
  }

  //per triangle: uv0, uv1 | uv2, layer word, 0 | the tangents of the corners (octahedral, see LightmapMesh.packNormal), 0
  private createSurfaceBuffer(geometry: GLBGeometry, materialLayers: number[]): GPUBuffer {
    const triangleCount = geometry.indices.length / 3;
    const data = new ArrayBuffer(Math.max(triangleCount, 1) * SURFACE_VEC4S * 16);
    const f = new Float32Array(data);
    const u = new Uint32Array(data);
    const {indices, uvs, tangents} = geometry;
    this.mappedTriangles = 0;
    for (let t = 0; t < triangleCount; t++) {
      const o = t * SURFACE_VEC4S * 4;
      let layer = materialLayers[geometry.triangleMaterials[t]];
      //the handedness of the corners: 1 or -1, 0 without a TANGENT. The majority, a triangle has 1 frame
      let handedness = 0;
      for (let k = 0; k < 3; k++) {
        const v = indices[t * 3 + k];
        f[o + [0, 2, 4][k]] = uvs[v * 2];
        f[o + [1, 3, 5][k]] = uvs[v * 2 + 1];
        const w = tangents[v * 4 + 3];
        if (w == 0) layer = NORMAL_MAP_NONE;
        handedness += w;
        u[o + 8 + k] = LightmapMesh.packNormal(tangents[v * 4], tangents[v * 4 + 1], tangents[v * 4 + 2]);
      }
      if (layer != NORMAL_MAP_NONE) this.mappedTriangles++;
      u[o + 6] = (layer | (handedness < 0 ? NORMAL_MAP_FLIP : 0)) >>> 0;
    }
    const buffer = this.renderer.createBuffer(data.byteLength, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
    this.renderer.writeBuffer(buffer, data);
    return buffer;
  }

  //binds what forwardMesh.wgsl needs
  public bind(shader: ShaderBase) {
    shader.setTexture('normalMaps', this.texture);
    shader.setSampler('normalMapSampler', this.sampler);
    shader.setBuffer('surfaceBuffer', this.surfaceBuffer);
  }
}

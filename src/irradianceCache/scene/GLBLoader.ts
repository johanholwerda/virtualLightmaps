import IPreloadable from "webGPU-framework/renderer/core/IPreloadable";
import WebGPUPreLoader from "webGPU-framework/renderer/core/WebGPUPreLoader";
import LogGL from "webGPU-framework/renderer/core/LogGL";
import ArrayBufferLoader from "webGPU-framework/utils/loaders/ArrayBufferLoader";
import GLBGeometry from "./GLBGeometry";

/*
a .glb, and some of its images decoded while the preloader waits: GLBGeometry reads the triangles from data, images
holds the decoded images by their glTF index. Images with the same bytes are decoded once, their indices share the
ImageBitmap (Sponza has the same normal map in several materials).
Decoded as they are stored: without a color space conversion (a normal map holds no colors) and without premultiplied
alpha. An image that can't be decoded is left out of images, with an error in the log
 */
export default class GLBLoader implements IPreloadable {
  public data!: ArrayBuffer;
  public readonly images = new Map<number, ImageBitmap>();

  private file: ArrayBufferLoader;
  //the indices of the images to decode, from the json of the .glb
  private getImages: (json: any) => number[];

  constructor(preloader: WebGPUPreLoader, url: string | Promise<{default: string}>, getImages: (json: any) => number[]) {
    this.file = new ArrayBufferLoader(null, url);
    this.getImages = getImages;
    preloader.add(this);
  }

  public load(callback: () => void, onProgress?: (progress: number) => void): void {
    this.file.load(() => {
      this.data = this.file.data;
      this.decode().then(callback);
    }, onProgress);
  }

  private async decode() {
    const {json, bin} = GLBGeometry.parse(this.data);
    //the first image with the same bytes, by the index of every image to decode
    const unique = new Map<number, number>();
    const bytesOf = (index: number) => {
      const view = json.bufferViews[json.images[index].bufferView];
      return new Uint8Array(bin.buffer, bin.byteOffset + (view.byteOffset ?? 0), view.byteLength);
    };
    const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length == b.length && a.every((v, i) => v == b[i]);
    for (const index of new Set(this.getImages(json))) {
      if (json.images[index]?.bufferView === undefined) {
        LogGL.error('GLBLoader: image', index, 'is not in the .glb');
        continue;
      }
      const bytes = bytesOf(index);
      const first = [...new Set(unique.values())].find(other => sameBytes(bytesOf(other), bytes));
      unique.set(index, first ?? index);
    }

    const decoded = new Map<number, ImageBitmap>();
    await Promise.all([...new Set(unique.values())].map(async index => {
      try {
        const blob = GLBGeometry.getImage(json, bin, index);
        decoded.set(index, await createImageBitmap(blob, {colorSpaceConversion: 'none', premultiplyAlpha: 'none'}));
      } catch (e) {
        LogGL.error('GLBLoader: image', index, 'could not be decoded', e);
      }
    }));
    for (const [index, first] of unique) {
      const bitmap = decoded.get(first);
      if (bitmap) this.images.set(index, bitmap);
    }
  }
}

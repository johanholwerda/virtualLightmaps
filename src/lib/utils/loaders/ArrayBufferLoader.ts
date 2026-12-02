import IPreloadable from '../../renderer/core/IPreloadable';
import WebGPUPreLoader from '../../renderer/core/WebGPUPreLoader';
import {loadArrayBuffer} from '../../renderer/utils/LoadUtils';

//a binary file, like JSONLoader: a url, or the promise of a dynamic import of one (import('file?url'))
export default class ArrayBufferLoader implements IPreloadable {
  public data!: ArrayBuffer;

  private url: string | Promise<{default: string}>;

  constructor(preloader: WebGPUPreLoader | null, url: string | Promise<{default: string}>) {
    this.url = url;
    if (preloader !== null) {
      preloader.add(this);
    }
  }

  public load(callback: () => void, onProgress?: (progress: number) => void): void {
    const load = (url: string) => loadArrayBuffer(url, (data) => {
      this.data = data;
      callback();
    }, onProgress);
    if (typeof this.url === 'string') load(this.url);
    else this.url.then((module) => load(module.default));
  }
}

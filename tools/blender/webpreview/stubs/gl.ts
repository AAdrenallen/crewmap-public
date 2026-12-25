import { store } from './fs';
/** expo-gl's headless context, backed by a WebGL2 canvas; snapshots read the bound framebuffer into a PNG. */
let n = 0;
export type ExpoWebGLRenderingContext = WebGL2RenderingContext;
export const GLView = {
  async createContextAsync(): Promise<WebGL2RenderingContext> {
    const gl = document.createElement('canvas').getContext('webgl2', { antialias: false, alpha: true });
    if (!gl) throw new Error('no webgl2');
    return gl;
  },
  async destroyContextAsync(gl: WebGL2RenderingContext): Promise<void> {
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  },
  async takeSnapshotAsync(gl: WebGL2RenderingContext, o: { framebuffer: WebGLFramebuffer; rect: { x: number; y: number; width: number; height: number } }): Promise<{ uri: string }> {
    const { x, y, width, height } = o.rect;
    gl.bindFramebuffer(gl.FRAMEBUFFER, o.framebuffer);
    const px = new Uint8ClampedArray(width * height * 4);
    gl.readPixels(x, y, width, height, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(px.buffer));
    const flipped = new Uint8ClampedArray(px.length);
    for (let r = 0; r < height; r++) flipped.set(px.subarray((height - 1 - r) * width * 4, (height - r) * width * 4), r * width * 4);
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    c.getContext('2d')!.putImageData(new ImageData(flipped, width, height), 0, 0);
    const uri = `snap:${n++}`;
    store.set(uri, c.toDataURL('image/png'));
    return { uri };
  },
};

/**
 * WebGL2 培养皿成像渲染器（自研着色器，见 shaders.ts）。
 *
 * 两条链路：
 *  - 仿真板 PlateSpec：背景(台/皿环/琼脂+打光) → 纤维实例 → 顶光接触阴影 →
 *    菌落/尘点实例（三种打光模型）→ 场景 FBO → 后处理(亮度/对比度/颗粒) → 画布；
 *  - 导入照片：纹理上传 → PHOTO_FS 做三种打光风格成像与调色 → 画布。
 *
 * 画布固定 960×960（与分割坐标系一致）；readPixels 后做 Y 翻转，
 * 输出左上原点的 PixelImage 供分割管线使用。
 */
import type { LightMode, PlateSpec } from '../core/types';
import type { PixelImage } from '../core/pixel';
import { BACKGROUND_FS, COLONY_FS, COLONY_VS, FIBER_FS, FIBER_VS, FULLSCREEN_VS, PHOTO_FS, POST_FS } from './shaders';
import { IMAGE_SIZE as S } from '../core/constants';
import { getMedium as mediumById } from '../core/media';

export const RENDER_SIZE = S;

const MODE_INDEX: Record<LightMode, number> = { top: 0, bottom: 1, dark: 2 };

export interface RenderAdjust {
  brightness?: number;
  contrast?: number;
}

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type)!;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error(`Shader 编译失败: ${log}\n--- source ---\n${src.slice(0, 400)}`);
  }
  return sh;
}

function createProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string): WebGLProgram {
  const prog = gl.createProgram()!;
  gl.attachShader(prog, compileShader(gl, gl.VERTEX_SHADER, vsSrc));
  gl.attachShader(prog, compileShader(gl, gl.FRAGMENT_SHADER, fsSrc));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new Error(`Program 链接失败: ${gl.getProgramInfoLog(prog)}`);
  }
  return prog;
}

/** 检测当前环境是否可用 WebGL2 */
export function isWebGL2Available(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!c.getContext('webgl2');
  } catch {
    return false;
  }
}

export class DishGLRenderer {
  readonly canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private bgProg: WebGLProgram;
  private postProg: WebGLProgram;
  private colonyProg: WebGLProgram;
  private fiberProg: WebGLProgram;
  private photoProg: WebGLProgram;
  private fullVAO: WebGLVertexArrayObject;
  private colonyVAO: WebGLVertexArrayObject;
  private fiberVAO: WebGLVertexArrayObject;
  private colonyInstBuf: WebGLBuffer;
  private fiberInstBuf: WebGLBuffer;
  private sceneTex: WebGLTexture;
  private sceneFbo: WebGLFramebuffer;
  private photoTex: WebGLTexture;
  private uCache = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>();

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    canvas.width = S;
    canvas.height = S;
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, preserveDrawingBuffer: true });
    if (!gl) throw new Error('WebGL2 不可用');
    this.gl = gl;

    this.bgProg = createProgram(gl, FULLSCREEN_VS, BACKGROUND_FS);
    this.postProg = createProgram(gl, FULLSCREEN_VS, POST_FS);
    this.colonyProg = createProgram(gl, COLONY_VS, COLONY_FS);
    this.fiberProg = createProgram(gl, FIBER_VS, FIBER_FS);
    this.photoProg = createProgram(gl, FULLSCREEN_VS, PHOTO_FS);

    // 全屏三角形
    this.fullVAO = gl.createVertexArray()!;
    gl.bindVertexArray(this.fullVAO);
    const triBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, triBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    // 菌落实例 VAO：单位三角带 quad + 实例交错数据
    this.colonyVAO = gl.createVertexArray()!;
    gl.bindVertexArray(this.colonyVAO);
    const quadBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.colonyInstBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.colonyInstBuf);
    const cStride = 9 * 4;
    const cAttrs: [number, number, number][] = [
      [1, 2, 0], // aCenter vec2
      [2, 1, 8], // aRadius
      [3, 3, 12], // aColor vec3
      [4, 1, 24], // aSeed
      [5, 1, 28], // aKind
      [6, 1, 32], // aAlpha
    ];
    for (const [loc, size, offset] of cAttrs) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, cStride, offset);
      gl.vertexAttribDivisor(loc, 1);
    }

    // 纤维实例 VAO
    this.fiberVAO = gl.createVertexArray()!;
    gl.bindVertexArray(this.fiberVAO);
    const fQuad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, fQuad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.fiberInstBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.fiberInstBuf);
    const fStride = 9 * 4;
    const fAttrs: [number, number, number][] = [
      [1, 2, 0], // aP0
      [2, 2, 8], // aP1
      [3, 1, 16], // aWidth
      [4, 3, 20], // aColor
      [5, 1, 32], // aAlpha
    ];
    for (const [loc, size, offset] of fAttrs) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, fStride, offset);
      gl.vertexAttribDivisor(loc, 1);
    }
    gl.bindVertexArray(null);

    // 场景 FBO + 纹理
    this.sceneTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.sceneTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, S, S, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.sceneFbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sceneFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.sceneTex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error('场景 FBO 不完整');
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    // 照片纹理
    this.photoTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.photoTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  private u(prog: WebGLProgram, name: string): WebGLUniformLocation | null {
    let m = this.uCache.get(prog);
    if (!m) {
      m = new Map();
      this.uCache.set(prog, m);
    }
    if (!m.has(name)) m.set(name, this.gl.getUniformLocation(prog, name));
    return m.get(name) ?? null;
  }

  /** 渲染仿真平板到画布（经 FBO + 后处理） */
  renderSpec(spec: PlateSpec, mode: LightMode, adjust: RenderAdjust = {}): void {
    const gl = this.gl;
    const modeIdx = MODE_INDEX[mode];
    const agar = mediumById(spec.mediumId).agar;
    const brightness = adjust.brightness ?? 1;
    const contrast = adjust.contrast ?? 1;

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sceneFbo);
    gl.viewport(0, 0, S, S);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    // 背景
    gl.useProgram(this.bgProg);
    gl.uniform2f(this.u(this.bgProg, 'uSize'), S, S);
    gl.uniform2f(this.u(this.bgProg, 'uCenter'), spec.dish.cx, spec.dish.cy);
    gl.uniform1f(this.u(this.bgProg, 'uOuterR'), spec.dish.outerR);
    gl.uniform1f(this.u(this.bgProg, 'uAgarR'), spec.dish.agarR);
    gl.uniform3f(this.u(this.bgProg, 'uAgar'), agar[0], agar[1], agar[2]);
    gl.uniform1i(this.u(this.bgProg, 'uMode'), modeIdx);
    gl.uniform1f(this.u(this.bgProg, 'uSeed'), spec.seed % 100000);
    gl.bindVertexArray(this.fullVAO);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 纤维
    const fibers = spec.distractors.filter((d) => d.kind === 'fiber');
    if (fibers.length > 0) {
      const data = new Float32Array(fibers.length * 9);
      fibers.forEach((f, i) => {
        const o = i * 9;
        data[o] = f.x;
        data[o + 1] = f.y;
        data[o + 2] = f.x2 ?? f.x + 40;
        data[o + 3] = f.y2 ?? f.y;
        data[o + 4] = f.width;
        data[o + 5] = f.color[0];
        data[o + 6] = f.color[1];
        data[o + 7] = f.color[2];
        data[o + 8] = f.alpha;
      });
      gl.useProgram(this.fiberProg);
      gl.uniform2f(this.u(this.fiberProg, 'uSize'), S, S);
      gl.bindVertexArray(this.fiberVAO);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.fiberInstBuf);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, fibers.length);
    }

    // 菌落 + 尘点实例
    const specks = spec.distractors.filter((d) => d.kind === 'speck');
    const total = spec.colonies.length + specks.length;
    const cdata = new Float32Array(total * 9);
    let o = 0;
    for (const c of spec.colonies) {
      cdata[o++] = c.x;
      cdata[o++] = c.y;
      cdata[o++] = c.r;
      cdata[o++] = c.color[0];
      cdata[o++] = c.color[1];
      cdata[o++] = c.color[2];
      cdata[o++] = c.seed % 100000;
      cdata[o++] = 0; // kind colony
      cdata[o++] = 1; // alpha 未用
    }
    for (const s of specks) {
      cdata[o++] = s.x;
      cdata[o++] = s.y;
      cdata[o++] = s.width; // 尘点半径
      cdata[o++] = s.color[0];
      cdata[o++] = s.color[1];
      cdata[o++] = s.color[2];
      cdata[o++] = s.seed % 100000;
      cdata[o++] = 1; // kind speck
      cdata[o++] = s.alpha;
    }
    gl.useProgram(this.colonyProg);
    gl.uniform2f(this.u(this.colonyProg, 'uSize'), S, S);
    gl.uniform1i(this.u(this.colonyProg, 'uMode'), modeIdx);
    gl.uniform3f(this.u(this.colonyProg, 'uAgar'), agar[0], agar[1], agar[2]);
    gl.bindVertexArray(this.colonyVAO);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.colonyInstBuf);
    gl.bufferData(gl.ARRAY_BUFFER, cdata, gl.DYNAMIC_DRAW);

    // 顶光接触阴影 pass
    if (mode === 'top' && spec.colonies.length > 0) {
      gl.uniform1i(this.u(this.colonyProg, 'uPass'), 0);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, spec.colonies.length);
    }
    // 主体 pass（菌落 + 尘点）
    gl.uniform1i(this.u(this.colonyProg, 'uPass'), 1);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, total);

    // 后处理到默认画布
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, S, S);
    gl.useProgram(this.postProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneTex);
    gl.uniform1i(this.u(this.postProg, 'uScene'), 0);
    gl.uniform2f(this.u(this.postProg, 'uSize'), S, S);
    gl.uniform1f(this.u(this.postProg, 'uSeed'), spec.seed % 100000);
    gl.uniform1f(this.u(this.postProg, 'uBrightness'), brightness);
    gl.uniform1f(this.u(this.postProg, 'uContrast'), contrast);
    gl.bindVertexArray(this.fullVAO);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  /** 渲染导入照片（含打光风格成像）到画布 */
  renderPhoto(source: TexImageSource, imgW: number, imgH: number, mode: LightMode, adjust: RenderAdjust = {}, seed = 7): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, S, S);
    gl.bindTexture(gl.TEXTURE_2D, this.photoTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);

    gl.useProgram(this.photoProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.photoTex);
    gl.uniform1i(this.u(this.photoProg, 'uTex'), 0);
    gl.uniform2f(this.u(this.photoProg, 'uSize'), S, S);
    gl.uniform2f(this.u(this.photoProg, 'uImgSize'), imgW, imgH);
    gl.uniform1i(this.u(this.photoProg, 'uMode'), MODE_INDEX[mode]);
    gl.uniform1f(this.u(this.photoProg, 'uBrightness'), adjust.brightness ?? 1);
    gl.uniform1f(this.u(this.photoProg, 'uContrast'), adjust.contrast ?? 1);
    gl.uniform1f(this.u(this.photoProg, 'uSeed'), seed);
    gl.bindVertexArray(this.fullVAO);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  /** 读取当前画布像素并 Y 翻转为左上原点 PixelImage */
  readPixels(): PixelImage {
    const gl = this.gl;
    const raw = new Uint8Array(S * S * 4);
    gl.readPixels(0, 0, S, S, gl.RGBA, gl.UNSIGNED_BYTE, raw);
    const data = new Uint8ClampedArray(S * S * 4);
    const rowBytes = S * 4;
    for (let y = 0; y < S; y++) {
      const srcStart = (S - 1 - y) * rowBytes;
      data.set(raw.subarray(srcStart, srcStart + rowBytes), y * rowBytes);
    }
    return { width: S, height: S, data };
  }

  renderSpecAndRead(spec: PlateSpec, mode: LightMode, adjust?: RenderAdjust): PixelImage {
    this.renderSpec(spec, mode, adjust);
    return this.readPixels();
  }

  renderPhotoAndRead(source: TexImageSource, imgW: number, imgH: number, mode: LightMode, adjust?: RenderAdjust, seed?: number): PixelImage {
    this.renderPhoto(source, imgW, imgH, mode, adjust, seed);
    return this.readPixels();
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteProgram(this.bgProg);
    gl.deleteProgram(this.postProg);
    gl.deleteProgram(this.colonyProg);
    gl.deleteProgram(this.fiberProg);
    gl.deleteProgram(this.photoProg);
    gl.deleteTexture(this.sceneTex);
    gl.deleteTexture(this.photoTex);
    gl.deleteFramebuffer(this.sceneFbo);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

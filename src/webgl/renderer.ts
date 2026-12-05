// WebGL2 渲染器:平板图像纹理 + 分割标注覆盖层(轮廓/质心/编号)

import type { LightingMode } from '../sim/scene.ts';
import type { StoredSegment } from '../types.ts';

const VERT = `#version 300 es
in vec2 a_pos;
in vec2 a_uv;
out vec2 v_uv;
uniform vec2 u_canvas;
uniform vec2 u_image;
void main() {
  // 等比缩放(contain),图像居中
  float scale = min(u_canvas.x / u_image.x, u_canvas.y / u_image.y);
  vec2 scaled = a_pos * u_image * scale;
  vec2 ndc = (scaled / u_canvas) * 2.0;
  gl_Position = vec4(ndc, 0.0, 1.0);
  v_uv = a_uv;
}`;

const FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform sampler2D u_tex;
void main() {
  // 纹理坐标翻转 Y
  vec4 c = texture(u_tex, vec2(v_uv.x, 1.0 - v_uv.y));
  outColor = c;
}`;

const COLOR_BY_CLASS: Record<string, [number, number, number]> = {
  cream: [240, 220, 150],
  yellow: [240, 200, 60],
  red: [220, 80, 70],
  white: [245, 245, 245],
};

export class PlateRenderer {
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private vao: WebGLVertexArrayObject;
  private tex: WebGLTexture;
  private imageW = 0;
  private imageH = 0;
  private canvas: HTMLCanvasElement;

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { antialias: true });
    if (!gl) throw new Error('当前浏览器不支持 WebGL2');
    this.gl = gl;
    this.canvas = canvas;
    this.program = this.buildProgram(VERT, FRAG);
    this.vao = this.buildQuad();
    this.tex = gl.createTexture()!;
  }

  private compile(type: number, src: string): WebGLShader {
    const gl = this.gl;
    const sh = gl.createShader(type)!;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      throw new Error('着色器编译失败: ' + gl.getShaderInfoLog(sh));
    }
    return sh;
  }

  private buildProgram(vs: string, fs: string): WebGLProgram {
    const gl = this.gl;
    const p = gl.createProgram()!;
    gl.attachShader(p, this.compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, this.compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error('着色器链接失败: ' + gl.getProgramInfoLog(p));
    }
    return p;
  }

  private buildQuad(): WebGLVertexArrayObject {
    const gl = this.gl;
    // 两个三角形铺满 (pos.xy, uv.xy)
    const verts = new Float32Array([
      -0.5, -0.5, 0, 0,
       0.5, -0.5, 1, 0,
       0.5,  0.5, 1, 1,
      -0.5, -0.5, 0, 0,
       0.5,  0.5, 1, 1,
      -0.5,  0.5, 0, 1,
    ]);
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const vbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    const stride = 4 * 4;
    const posLoc = gl.getAttribLocation(this.program, 'a_pos');
    const uvLoc = gl.getAttribLocation(this.program, 'a_uv');
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(uvLoc);
    gl.vertexAttribPointer(uvLoc, 2, gl.FLOAT, false, stride, 2 * 4);
    return vao;
  }

  /** 上传 RGBA 图像 */
  setImage(data: Uint8ClampedArray, w: number, h: number): void {
    const gl = this.gl;
    this.imageW = w;
    this.imageH = h;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  /** 渲染图像,可选叠加分割段 */
  render(segments: StoredSegment[] = [], showOverlay = true, mode: LightingMode = 'top'): void {
    const gl = this.gl;
    const dpr = window.devicePixelRatio || 1;
    const cssW = this.canvas.clientWidth || this.imageW;
    const cssH = this.canvas.clientHeight || this.imageH;
    if (this.canvas.width !== Math.round(cssW * dpr) || this.canvas.height !== Math.round(cssH * dpr)) {
      this.canvas.width = Math.round(cssW * dpr);
      this.canvas.height = Math.round(cssH * dpr);
    }
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0.08, 0.08, 0.09, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.uniform1i(gl.getUniformLocation(this.program, 'u_tex'), 0);
    gl.uniform2f(gl.getUniformLocation(this.program, 'u_canvas'), this.canvas.width, this.canvas.height);
    gl.uniform2f(gl.getUniformLocation(this.program, 'u_image'), this.imageW, this.imageH);
    gl.drawArrays(gl.TRIANGLES, 0, 6);

    if (showOverlay && segments.length) {
      this.drawOverlay(segments, mode);
    }
  }

  /** 2D 覆盖层:用 Canvas 2D 在 WebGL 画布上画标注(通过同源 canvas 叠加) */
  private drawOverlay(segments: StoredSegment[], _mode: LightingMode): void {
    // 实际覆盖由上层的 2D overlay canvas 完成,这里仅提供坐标换算
    void segments;
  }

  /** 图像像素坐标 → canvas CSS 像素坐标(contain 居中) */
  imageToCanvas(px: number, py: number): [number, number] {
    const cw = this.canvas.clientWidth;
    const ch = this.canvas.clientHeight;
    const scale = Math.min(cw / this.imageW, ch / this.imageH);
    const drawnW = this.imageW * scale;
    const drawnH = this.imageH * scale;
    const ox = (cw - drawnW) / 2;
    const oy = (ch - drawnH) / 2;
    return [ox + px * scale, oy + py * scale];
  }

  /** canvas CSS 像素坐标 → 图像像素坐标 */
  canvasToImage(cx: number, cy: number): [number, number] {
    const cw = this.canvas.clientWidth;
    const ch = this.canvas.clientHeight;
    const scale = Math.min(cw / this.imageW, ch / this.imageH);
    const drawnW = this.imageW * scale;
    const drawnH = this.imageH * scale;
    const ox = (cw - drawnW) / 2;
    const oy = (ch - drawnH) / 2;
    return [(cx - ox) / scale, (cy - oy) / scale];
  }

  get imageSize(): { w: number; h: number } {
    return { w: this.imageW, h: this.imageH };
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteTexture(this.tex);
    gl.deleteProgram(this.program);
    gl.deleteVertexArray(this.vao);
  }
}

/** 在 2D overlay 上绘制菌落标注 */
export function drawOverlay(
  ctx: CanvasRenderingContext2D,
  segments: StoredSegment[],
  map: (x: number, y: number) => [number, number],
  scale: number,
  options: { showLabels: boolean; showColor: boolean },
): void {
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  for (const s of segments) {
    const [x, y] = map(s.x, s.y);
    const r = Math.max(3, s.radius * scale);
    const col = options.showColor ? COLOR_BY_CLASS[s.colorClass] ?? [0, 255, 120] : [0, 230, 140];
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.strokeStyle = `rgb(${col[0]},${col[1]},${col[2]})`;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    // 质心点
    ctx.beginPath();
    ctx.arc(x, y, 1.8, 0, Math.PI * 2);
    ctx.fillStyle = s.source === 'manual' ? '#ff5d5d' : '#36e2a0';
    ctx.fill();
    if (options.showLabels) {
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.font = '10px monospace';
      ctx.fillText(String(s.id + 1), x + r + 2, y - r);
    }
  }
}

// WebGL2 培养皿成像渲染器（打光成像自己写）：
//  - 背景 pass：全屏三角形片元着色器，程序化生成台面/皿缘/琼脂（与 raster.ts 同一模型）
//  - 菌落 pass：WebGL2 实例化四边形，每实例携带中心/半径/颜色/相位/强度/穹顶
//  - 顶光额外一个接触阴影实例化 pass
//  - render() 后 readPixels 并翻转 Y，得到与 CPU 光栅同构的 RGBAImage 供分割

import { REF_SIZE } from '../core/simulator';
import type { LightMode, PlateSpec, RGBAImage } from '../core/types';

const VERT_BACKGROUND = `#version 300 es
void main() {
  // 全屏三角形：顶点 0/1/2
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAG_BACKGROUND = `#version 300 es
precision highp float;
uniform vec2 uSize;
uniform float uSeed;
uniform int uMode; // 0 top, 1 back, 2 dark
uniform vec3 uAgar;
out vec4 outColor;

const float TAU = 6.2831853;
const float AGAR_R = 330.0;
const float OUTER_R = 356.0;
const vec2 CENTER = vec2(384.0);
const vec2 LIGHT = vec2(-0.42, -0.52);

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
float smoothstep2(float e0, float e1, float x) {
  float t = clamp((x - e0) / (e1 - e0), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

void main() {
  // 转为 y 向下的图像坐标（与 CPU 光栅一致）
  vec2 P = vec2(gl_FragCoord.x, uSize.y - gl_FragCoord.y);
  vec2 dp = P - CENTER;
  float rad = length(dp);
  float hn = (hash21(P + uSeed * 0.001) - 0.5) * 4.0;
  float lf = (vnoise(P * 0.012 + uSeed * 0.0001) - 0.5) * 7.0;

  vec3 col;
  if (uMode == 0) col = vec3(209.0, 213.0, 219.0);
  else if (uMode == 1) col = vec3(229.0, 233.0, 237.0);
  else col = vec3(15.0, 17.0, 22.0);
  col += hn;

  // 皿外缘塑料环
  if (rad > AGAR_R && rad <= OUTER_R + 2.0) {
    float ringT = (rad - AGAR_R) / (OUTER_R - AGAR_R);
    if (uMode == 0) {
      float ang = atan(dp.y, dp.x);
      float arc = pow(max(0.0, cos(ang - atan(LIGHT.y, LIGHT.x))), 6.0);
      float shade = 1.0 + 0.1 * (dp.x / OUTER_R) * LIGHT.x + 0.1 * (dp.y / OUTER_R) * LIGHT.y;
      col = vec3(224.0, 228.0, 234.0) * shade + vec3(arc * 34.0, arc * 34.0, arc * 38.0) + hn;
    } else if (uMode == 1) {
      float edge = max(exp(-abs(rad - AGAR_R) / 2.2) * 46.0, exp(-abs(rad - OUTER_R) / 2.6) * 40.0);
      col = vec3(150.0, 158.0, 168.0) - ringT * vec3(14.0, 14.0, 12.0) + edge + hn;
    } else {
      float edge = max(exp(-abs(rad - AGAR_R) / 2.0) * 30.0, exp(-abs(rad - OUTER_R) / 2.4) * 26.0);
      col = vec3(58.0, 66.0, 84.0) + vec3(edge, edge, edge * 1.15) + hn * 0.6;
    }
    if (abs(rad - OUTER_R) < 1.4) {
      vec3 edgeCol = uMode == 2 ? vec3(90.0, 100.0, 120.0) : vec3(96.0, 102.0, 112.0);
      col = mix(col, edgeCol, 0.55);
    }
  } else {
    // 琼脂
    vec3 A = uAgar * 255.0;
    float rn = rad / AGAR_R;
    if (uMode == 0) {
      float dirDot = rad > 0.001 ? (dp.x / rad) * LIGHT.x + (dp.y / rad) * LIGHT.y : 0.0;
      float f = 1.0 - 0.085 * rn * rn + 0.045 * dirDot * rn + lf / 255.0;
      col = A * f + hn * 0.8;
    } else if (uMode == 1) {
      float f = 1.05 - 0.05 * rn * rn + lf / 400.0;
      col = A * f + vec3(6.0, 6.0, 4.0) + hn * 0.7;
    } else {
      col = A * vec3(0.075, 0.075, 0.085) + vec3(9.0, 11.0, 16.0) + lf * 0.25 + hn * 0.5;
    }
    // 琼脂边缘液面环
    float meniscus = exp(-abs(rad - AGAR_R) / 3.0);
    if (meniscus > 0.05) {
      float k = meniscus * (uMode == 2 ? 0.5 : 0.16);
      vec3 mc = uMode == 2 ? vec3(4.0, 5.0, 8.0) : vec3(120.0, 108.0, 92.0);
      col = mix(col, mc, k);
    }
  }

  // 暗角 + 传感器噪点
  float vig = 1.0 - 0.05 * pow(clamp(rad / OUTER_R, 0.0, 1.0), 2.0);
  float noise = (hash21(P * 3.0 + 17.0 + uSeed * 0.0) - 0.5) * 2.6;
  col = clamp(col * vig + noise, 0.0, 255.0);
  outColor = vec4(col / 255.0, 1.0);
}`;

const VERT_COLONY = `#version 300 es
precision highp float;
in vec2 aPos;
in vec2 iCenter;
in float iR;
in vec3 iColor;
in float iPhase;
in float iStrength;
in float iDome;
uniform vec2 uSize;
uniform float uQuadScale;
uniform int uPass; // 0 body, 1 shadow
out vec2 vQ;
out vec3 vColor;
out float vPhase;
out float vStrength;
out float vDome;
void main() {
  vec2 center = iCenter;
  if (uPass == 1) {
    // 顶光接触阴影偏移（与 CPU 一致：光源左上，阴影投向右下）
    center += vec2(0.0924, 0.1144) * iR;
  }
  vec2 px = center + aPos * iR * uQuadScale;
  vec2 clip = vec2((px.x / uSize.x) * 2.0 - 1.0, 1.0 - (px.y / uSize.y) * 2.0);
  gl_Position = vec4(clip, 0.0, 1.0);
  vQ = aPos;
  vColor = iColor;
  vPhase = iPhase;
  vStrength = iStrength;
  vDome = iDome;
}`;

const FRAG_COLONY = `#version 300 es
precision highp float;
precision highp int;
in vec2 vQ;
in vec3 vColor;
in float vPhase;
in float vStrength;
in float vDome;
uniform int uMode; // 0 top, 1 back, 2 dark
uniform int uPass;
uniform float uQuadScale;
out vec4 outColor;

float smoothstep2(float e0, float e1, float x) {
  float t = clamp((x - e0) / (e1 - e0), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

void main() {
  float ang = atan(vQ.y, vQ.x);
  float irr = 1.0
    + 0.09 * sin(3.0 * ang + vPhase)
    + 0.05 * sin(7.0 * ang + vPhase * 1.7)
    + 0.03 * sin(11.0 * ang + vPhase * 0.6);
  float de = length(vQ) * uQuadScale / irr;

  if (uPass == 1) {
    // 接触阴影：软圆斑
    float t = 1.0 - smoothstep2(0.25, 1.0, (length(vQ) * uQuadScale) / 1.06);
    if (t <= 0.01) discard;
    float a = 0.20 * t * vStrength;
    outColor = vec4(vec3(34.0, 27.0, 19.0) / 255.0, a);
    return;
  }

  vec3 C = vColor * 255.0;
  float strength = vStrength;

  if (uMode == 0) {
    float bodyA = 1.0 - smoothstep2(0.72, 1.02, de);
    if (bodyA <= 0.01) discard;
    float k = 0.85 * vDome;
    // 真实偏移 dx/r = vQ * uQuadScale（vQ 是 quad 局部坐标）
    vec3 N = normalize(vec3(vQ.x * uQuadScale * k, vQ.y * uQuadScale * k, 1.0));
    vec3 L = normalize(vec3(-0.42, -0.52, 0.72));
    float diff = max(0.0, dot(N, L));
    float shade = 0.72 + 0.42 * diff;
    vec3 H = normalize(L + vec3(0.0, 0.0, 1.0));
    float spec = pow(max(0.0, dot(N, H)), 26.0) * 0.4;
    float edgeDark = smoothstep2(0.68, 1.0, de) * 0.16;
    vec3 col = C * shade * (1.0 - edgeDark) + vec3(255.0) * spec;
    outColor = vec4(clamp(col / 255.0, 0.0, 1.0), bodyA * strength);
  } else if (uMode == 1) {
    float bodyA = 1.0 - smoothstep2(0.70, 1.04, de);
    if (bodyA <= 0.01) discard;
    float thick = sqrt(max(0.0, 1.0 - min(1.0, de * de)));
    float tintAmt = 0.16 + 0.32 * (1.0 - thick);
    vec3 darkBase = vec3(30.0, 26.0, 24.0);
    vec3 col = mix(darkBase, C * 0.62, tintAmt);
    float a = bodyA * (0.90 + 0.10 * strength) * (0.94 + 0.06 * strength);
    outColor = vec4(clamp(col / 255.0, 0.0, 1.0), clamp(a, 0.0, 1.0));
  } else {
    float bodyA = 1.0 - smoothstep2(0.72, 1.02, de);
    float rim = smoothstep2(0.48, 0.9, de) * (1.0 - smoothstep2(0.95, 1.14, de));
    float glow = 1.0 - smoothstep2(0.0, 1.15, de);
    float sparkle = pow(max(0.0, 1.0 - de), 6.0) * 0.55;
    float bright = 0.32 + 0.5 * glow + 1.05 * rim;
    float haloA = 0.22 * (1.0 - smoothstep2(0.5, 1.8, de));
    float a = max(bodyA * 0.98, haloA) + rim * 0.12;
    vec3 col = C * bright + vec3(255.0) * sparkle;
    outColor = vec4(clamp(col / 255.0, 0.0, 1.0), clamp(a * strength + 0.05, 0.0, 1.0));
  }
}`;

const MODE_INDEX: Record<LightMode, number> = { top: 0, back: 1, dark: 2 };

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type)!;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error(`GLSL 编译失败: ${log}\n---\n${src.slice(0, 400)}`);
  }
  return sh;
}

function program(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram {
  const p = gl.createProgram()!;
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    throw new Error(`GL 程序链接失败: ${gl.getProgramInfoLog(p)}`);
  }
  return p;
}

/** 一个共享的 WebGL2 渲染器（离屏 canvas，全局单例即可） */
export class DishRenderer {
  readonly canvas: HTMLCanvasElement;
  readonly gl: WebGL2RenderingContext;
  private bgProg: WebGLProgram;
  private colProg: WebGLProgram;
  private quadBuf: WebGLBuffer;
  private instBuf: WebGLBuffer;
  private instData: Float32Array;
  private instCount = 0;
  private readonly size = REF_SIZE;
  private readonly readBuf: Uint8Array;
  readonly glInfo: string;

  constructor(canvas?: HTMLCanvasElement) {
    this.canvas = canvas ?? document.createElement('canvas');
    this.canvas.width = this.size;
    this.canvas.height = this.size;
    const gl = this.canvas.getContext('webgl2', {
      antialias: false,
      alpha: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error('当前浏览器不支持 WebGL2');
    this.gl = gl;
    this.glInfo = String(gl.getParameter(gl.RENDERER) ?? 'WebGL2');

    this.bgProg = program(gl, VERT_BACKGROUND, FRAG_BACKGROUND);
    this.colProg = program(gl, VERT_COLONY, FRAG_COLONY);

    // 单位 quad（两个三角形，6 顶点）
    this.quadBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);

    this.instBuf = gl.createBuffer()!;
    this.instData = new Float32Array(600 * 9); // 单板最多 ~300 菌落，留足
    this.readBuf = new Uint8Array(this.size * this.size * 4);

    gl.disable(gl.DEPTH_TEST);
  }

  /** 上传某块板的菌落实例数据 */
  private uploadInstances(spec: PlateSpec): void {
    const gl = this.gl;
    const cs = spec.colonies;
    this.instCount = cs.length;
    if (this.instData.length < cs.length * 9) {
      this.instData = new Float32Array(cs.length * 9 + 64 * 9);
    }
    const arr = this.instData;
    for (let i = 0; i < cs.length; i++) {
      const c = cs[i];
      const o = i * 9;
      arr[o] = c.x;
      arr[o + 1] = c.y;
      arr[o + 2] = c.r;
      arr[o + 3] = c.rgb[0] / 255;
      arr[o + 4] = c.rgb[1] / 255;
      arr[o + 5] = c.rgb[2] / 255;
      arr[o + 6] = ((c.seed % 1000) / 1000) * Math.PI * 2;
      arr[o + 7] = c.strength;
      arr[o + 8] = c.dome;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instBuf);
    gl.bufferData(gl.ARRAY_BUFFER, arr.subarray(0, cs.length * 9), gl.DYNAMIC_DRAW);
  }

  private drawBackground(spec: PlateSpec, mode: LightMode): void {
    const gl = this.gl;
    gl.useProgram(this.bgProg);
    gl.disable(gl.BLEND);
    gl.uniform2f(gl.getUniformLocation(this.bgProg, 'uSize'), this.size, this.size);
    gl.uniform1f(gl.getUniformLocation(this.bgProg, 'uSeed'), spec.seed >>> 0);
    gl.uniform1i(gl.getUniformLocation(this.bgProg, 'uMode'), MODE_INDEX[mode]);
    gl.uniform3f(
      gl.getUniformLocation(this.bgProg, 'uAgar'),
      spec.agarRgb[0] / 255,
      spec.agarRgb[1] / 255,
      spec.agarRgb[2] / 255,
    );
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private setupColonyAttribs(): void {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    const aPos = gl.getAttribLocation(this.colProg, 'aPos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(aPos, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.instBuf);
    const stride = 9 * 4;
    const specs: [string, number, number][] = [
      ['iCenter', 2, 0],
      ['iR', 1, 2 * 4],
      ['iColor', 3, 3 * 4],
      ['iPhase', 1, 6 * 4],
      ['iStrength', 1, 7 * 4],
      ['iDome', 1, 8 * 4],
    ];
    for (const [name, size, offset] of specs) {
      const loc = gl.getAttribLocation(this.colProg, name);
      if (loc < 0) continue;
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, offset);
      gl.vertexAttribDivisor(loc, 1);
    }
  }

  private drawColonyPass(mode: LightMode, pass: 0 | 1, quadScale: number): void {
    const gl = this.gl;
    gl.useProgram(this.colProg);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.uniform2f(gl.getUniformLocation(this.colProg, 'uSize'), this.size, this.size);
    gl.uniform1f(gl.getUniformLocation(this.colProg, 'uQuadScale'), quadScale);
    gl.uniform1i(gl.getUniformLocation(this.colProg, 'uMode'), MODE_INDEX[mode]);
    gl.uniform1i(gl.getUniformLocation(this.colProg, 'uPass'), pass);
    this.setupColonyAttribs();
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.instCount);
  }

  /** 只绘制到 canvas（用于页面显示/缩略图） */
  draw(spec: PlateSpec, mode: LightMode): void {
    const gl = this.gl;
    gl.viewport(0, 0, this.size, this.size);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.uploadInstances(spec);
    this.drawBackground(spec, mode);
    if (mode === 'top') this.drawColonyPass(mode, 1, 1.25);
    this.drawColonyPass(mode, 0, 1.9);
  }

  /** 绘制并读回为 y 向下的 RGBAImage */
  render(spec: PlateSpec, mode: LightMode): RGBAImage {
    this.draw(spec, mode);
    const gl = this.gl;
    gl.readPixels(0, 0, this.size, this.size, gl.RGBA, gl.UNSIGNED_BYTE, this.readBuf);
    const out = new Uint8ClampedArray(this.size * this.size * 4);
    const rowBytes = this.size * 4;
    for (let y = 0; y < this.size; y++) {
      const srcRow = this.size - 1 - y;
      out.set(this.readBuf.subarray(srcRow * rowBytes, srcRow * rowBytes + rowBytes), y * rowBytes);
    }
    return { width: this.size, height: this.size, data: out };
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteProgram(this.bgProg);
    gl.deleteProgram(this.colProg);
    gl.deleteBuffer(this.quadBuf);
    gl.deleteBuffer(this.instBuf);
    const ext = gl.getExtension('WEBGL_lose_context');
    ext?.loseContext();
  }
}

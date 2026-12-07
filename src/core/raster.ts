// CPU 场景光栅化：与 src/gl/DishRenderer.ts 的 GLSL 成像模型保持一致。
// 用途：Node 下快速调参 / 50 板离线基准；浏览器端实际成像走 WebGL2。
// 输出 RGBAImage（与 getImageData / readPixels 翻转后同构）。

import { hash2, valueNoise } from './rng';
import { AGAR_R, DISH_CX, DISH_CY, DISH_OUTER_R, REF_SIZE } from './simulator';
import type { LightMode, PlateSpec, RGBAImage } from './types';

const TAU = Math.PI * 2;

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function clamp255(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

/** 光源在屏幕坐标（y 向下）的方向：左上方 */
const LIGHT_X = -0.42;
const LIGHT_Y = -0.52;

function backgroundColor(
  x: number,
  y: number,
  spec: PlateSpec,
  mode: LightMode,
): [number, number, number] {
  const dx = x - DISH_CX;
  const dy = y - DISH_CY;
  const rad = Math.hypot(dx, dy);
  const hNoise = (hash2(x, y, spec.seed ^ 0x51ed) - 0.5) * 4;
  const lf = (valueNoise(x * 0.012, y * 0.012, spec.seed >>> 0) - 0.5) * 7;

  // ---- 皿外台面 / 光源背景 ----
  let br: number, bg: number, bb: number;
  if (mode === 'top') {
    br = 209; bg = 213; bb = 219;
  } else if (mode === 'back') {
    br = 229; bg = 233; bb = 237;
  } else {
    br = 15; bg = 17; bb = 22;
  }
  br += hNoise; bg += hNoise; bb += hNoise;

  // ---- 培养皿外缘塑料环 ----
  if (rad > AGAR_R && rad <= DISH_OUTER_R + 2) {
    const ringT = (rad - AGAR_R) / (DISH_OUTER_R - AGAR_R);
    if (mode === 'top') {
      // 半透明塑料：比台面略亮，带方向性高光弧
      const ang = Math.atan2(dy, dx);
      const arc = Math.pow(Math.max(0, Math.cos(ang - Math.atan2(LIGHT_Y, LIGHT_X))), 6);
      const shade = 1 + 0.1 * (dx / DISH_OUTER_R) * LIGHT_X + 0.1 * (dy / DISH_OUTER_R) * LIGHT_Y;
      br = 224 * shade + arc * 34 + hNoise;
      bg = 228 * shade + arc * 34 + hNoise;
      bb = 234 * shade + arc * 38 + hNoise;
    } else if (mode === 'back') {
      // 塑料环散射/遮挡透射光，呈暗灰环，内外缘亮线
      const edge = Math.max(
        Math.exp(-Math.abs(rad - AGAR_R) / 2.2) * 46,
        Math.exp(-Math.abs(rad - DISH_OUTER_R) / 2.6) * 40,
      );
      br = 150 - ringT * 14 + edge + hNoise;
      bg = 158 - ringT * 14 + edge + hNoise;
      bb = 168 - ringT * 12 + edge + hNoise;
    } else {
      // 暗场：环边微弱散射亮线
      const edge = Math.max(
        Math.exp(-Math.abs(rad - AGAR_R) / 2.0) * 30,
        Math.exp(-Math.abs(rad - DISH_OUTER_R) / 2.4) * 26,
      );
      br = 58 + edge + hNoise * 0.6;
      bg = 66 + edge + hNoise * 0.6;
      bb = 84 + edge * 1.15 + hNoise * 0.6;
    }
    // 外缘描边
    if (Math.abs(rad - DISH_OUTER_R) < 1.4) {
      const k = 0.55;
      br = mix(br, mode === 'dark' ? 90 : 96, k);
      bg = mix(bg, mode === 'dark' ? 100 : 102, k);
      bb = mix(bb, mode === 'dark' ? 120 : 112, k);
    }
    return [clamp255(br), clamp255(bg), clamp255(bb)];
  }

  // ---- 琼脂 ----
  const A = spec.agarRgb;
  const rn = rad / AGAR_R;
  if (mode === 'top') {
    const dirDot = rad > 0.001 ? (dx / rad) * LIGHT_X + (dy / rad) * LIGHT_Y : 0;
    const f = 1 - 0.085 * rn * rn + 0.045 * dirDot * rn + lf / 255;
    br = A[0] * f + hNoise * 0.8;
    bg = A[1] * f + hNoise * 0.8;
    bb = A[2] * f + hNoise * 0.8;
  } else if (mode === 'back') {
    const f = 1.05 - 0.05 * rn * rn + lf / 400;
    br = A[0] * f + 6 + hNoise * 0.7;
    bg = A[1] * f + 6 + hNoise * 0.7;
    bb = A[2] * f + 4 + hNoise * 0.7;
  } else {
    // 暗场：琼脂近乎黑，带一点培养基本色
    br = A[0] * 0.075 + 9 + lf * 0.25 + hNoise * 0.5;
    bg = A[1] * 0.075 + 11 + lf * 0.25 + hNoise * 0.5;
    bb = A[2] * 0.085 + 16 + lf * 0.25 + hNoise * 0.5;
  }

  // 琼脂边缘（液面/皿壁交界）暗环
  const meniscus = Math.exp(-Math.abs(rad - AGAR_R) / 3.0);
  if (meniscus > 0.05) {
    const k = meniscus * (mode === 'dark' ? 0.5 : 0.16);
    br = mix(br, mode === 'dark' ? 4 : 120, k);
    bg = mix(bg, mode === 'dark' ? 5 : 108, k);
    bb = mix(bb, mode === 'dark' ? 8 : 92, k);
  }
  return [clamp255(br), clamp255(bg), clamp255(bb)];
}

interface SplatResult {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** 计算单个菌落在某像素的着色与覆盖（与 GLSL colony fragment 对应） */
function shadeColony(
  c: PlateSpec['colonies'][number],
  x: number,
  y: number,
  mode: LightMode,
): SplatResult | null {
  const dx = x - c.x;
  const dy = y - c.y;
  const d = Math.hypot(dx, dy);
  const ph = ((c.seed % 1000) / 1000) * TAU;
  const ang = Math.atan2(dy, dx);
  const irr =
    1 +
    0.09 * Math.sin(3 * ang + ph) +
    0.05 * Math.sin(7 * ang + ph * 1.7) +
    0.03 * Math.sin(11 * ang + ph * 0.6);
  const de = d / (c.r * irr);
  if (de > 1.85) return null;

  const C = c.rgb;
  const strength = c.strength;

  if (mode === 'top') {
    const bodyA = 1 - smoothstep(0.72, 1.02, de);
    if (bodyA <= 0.01) return null;
    // 穹顶法线
    const k = 0.85 * c.dome;
    let nx = (dx / c.r) * k;
    let ny = (dy / c.r) * k;
    let nz = 1;
    const nl = Math.hypot(nx, ny, nz);
    nx /= nl; ny /= nl; nz /= nl;
    // 光向（z 分量 0.72 归一）
    let lx = LIGHT_X, ly = LIGHT_Y, lz = 0.72;
    const ll = Math.hypot(lx, ly, lz);
    lx /= ll; ly /= ll; lz /= ll;
    const diff = Math.max(0, nx * lx + ny * ly + nz * lz);
    const shade = 0.72 + 0.42 * diff;
    // Blinn-Phong 高光（视线沿 -z）
    let hx = lx, hy = ly, hz = lz + 1;
    const hl = Math.hypot(hx, hy, hz);
    hx /= hl; hy /= hl; hz /= hl;
    const spec = Math.pow(Math.max(0, nx * hx + ny * hy + nz * hz), 26) * 0.4;
    const edgeDark = smoothstep(0.68, 1.0, de) * 0.16;
    let r = C[0] * shade * (1 - edgeDark) + 255 * spec;
    let g = C[1] * shade * (1 - edgeDark) + 255 * spec;
    let b = C[2] * shade * (1 - edgeDark) + 255 * spec;
    return { r: clamp255(r), g: clamp255(g), b: clamp255(b), a: bodyA * strength };
  }

  if (mode === 'back') {
    const bodyA = 1 - smoothstep(0.7, 1.04, de);
    if (bodyA <= 0.01 && de > 1.1) return null;
    const thick = Math.sqrt(Math.max(0, 1 - Math.min(1, de * de)));
    const tintAmt = 0.16 + 0.32 * (1 - thick);
    const darkBase: [number, number, number] = [30, 26, 24];
    const r = mix(darkBase[0], C[0] * 0.62, tintAmt);
    const g = mix(darkBase[1], C[1] * 0.62, tintAmt);
    const b = mix(darkBase[2], C[2] * 0.62, tintAmt);
    const a = Math.max(bodyA * (0.9 + 0.1 * strength), 0) * (0.94 + 0.06 * strength);
    if (a <= 0.01) return null;
    return { r: clamp255(r), g: clamp255(g), b: clamp255(b), a: Math.min(1, a) };
  }

  // dark 暗场
  const bodyA = 1 - smoothstep(0.72, 1.02, de);
  const rim = smoothstep(0.48, 0.9, de) * (1 - smoothstep(0.95, 1.14, de));
  const glow = 1 - smoothstep(0, 1.15, de);
  const sparkle = Math.pow(Math.max(0, 1 - de), 6) * 0.55;
  const bright = 0.32 + 0.5 * glow + 1.05 * rim;
  const haloA = 0.22 * (1 - smoothstep(0.5, 1.8, de));
  const a = Math.max(bodyA * 0.98, haloA) + rim * 0.12;
  if (a <= 0.01) return null;
  return {
    r: clamp255(C[0] * bright + 255 * sparkle),
    g: clamp255(C[1] * bright + 255 * sparkle),
    b: clamp255(C[2] * bright + 255 * sparkle),
    a: Math.min(1, a * strength + 0.05),
  };
}

function composite(data: Uint8ClampedArray, w: number, x: number, y: number, s: SplatResult): void {
  if (x < 0 || y < 0 || x >= w || y >= w) return;
  const i = (y * w + x) * 4;
  const a = s.a;
  const ia = 1 - a;
  data[i] = data[i] * ia + s.r * a;
  data[i + 1] = data[i + 1] * ia + s.g * a;
  data[i + 2] = data[i + 2] * ia + s.b * a;
  data[i + 3] = 255;
}

/** CPU 渲染整块板到 RGBAImage */
export function renderSceneCPU(spec: PlateSpec, mode: LightMode, size: number = REF_SIZE): RGBAImage {
  const w = size;
  const data = new Uint8ClampedArray(w * w * 4);
  const scale = size / REF_SIZE; // 当前固定 1，保留扩展

  // 1) 背景（台面/皿环/琼脂）
  for (let y = 0; y < w; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = backgroundColor(x / scale, y / scale, spec, mode);
      const i = (y * w + x) * 4;
      // 整体暗角
      const rad = Math.hypot(x - DISH_CX * scale, y - DISH_CY * scale) / scale;
      const vig = 1 - 0.05 * Math.pow(Math.min(1, rad / DISH_OUTER_R), 2);
      const noise = (hash2(x * 3 + 17, y * 3 + 91, spec.seed ^ 0xabc) - 0.5) * 2.6;
      data[i] = clamp255(r * vig + noise);
      data[i + 1] = clamp255(g * vig + noise);
      data[i + 2] = clamp255(b * vig + noise);
      data[i + 3] = 255;
    }
  }

  // 2) 顶光接触阴影（全部菌落先画阴影）
  if (mode === 'top') {
    for (const c of spec.colonies) {
      const ox = -LIGHT_X * c.r * 0.22;
      const oy = -LIGHT_Y * c.r * 0.22;
      const sx = c.x + ox;
      const sy = c.y + oy;
      const sr = c.r * 1.06;
      const x0 = Math.max(0, Math.floor((sx - sr) * scale));
      const x1 = Math.min(w - 1, Math.ceil((sx + sr) * scale));
      const y0 = Math.max(0, Math.floor((sy - sr) * scale));
      const y1 = Math.min(w - 1, Math.ceil((sy + sr) * scale));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const d = Math.hypot(x / scale - sx, y / scale - sy);
          const t = 1 - smoothstep(0.25, 1.0, d / sr);
          if (t <= 0.01) continue;
          composite(data, w, x, y, { r: 34, g: 27, b: 19, a: 0.2 * t * c.strength });
        }
      }
    }
  }

  // 3) 菌落本体
  for (const c0 of spec.colonies) {
    // 坐标系按 REF_SIZE 定义；scale 非 1 时缩放几何
    const c = scale === 1 ? c0 : { ...c0, x: c0.x * scale, y: c0.y * scale, r: c0.r * scale };
    const q = 1.9;
    const x0 = Math.max(0, Math.floor(c.x - c.r * q));
    const x1 = Math.min(w - 1, Math.ceil(c.x + c.r * q));
    const y0 = Math.max(0, Math.floor(c.y - c.r * q));
    const y1 = Math.min(w - 1, Math.ceil(c.y + c.r * q));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const s = shadeColony(c, x, y, mode);
        if (s) composite(data, w, x, y, s);
      }
    }
  }

  return { width: w, height: w, data };
}

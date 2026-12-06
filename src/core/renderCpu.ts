/**
 * CPU 参考成像渲染器：把 PlateSpec 渲染成 RGBA PixelImage。
 *
 * 用途：
 *  1. Node 基准/测试中跑分割精度（scripts/benchmark.ts）；
 *  2. 浏览器中 WebGL2 不可用时的回退渲染；
 *  3. 作为 src/imaging/shaders.ts 中 GLSL 打光模型的数学参考，
 *     两条链路使用同一套几何与光照公式族。
 *
 * 三种打光：
 *  - top   顶光：菌落按穹顶法线做漫反射 + Blinn 高光 + 边缘暗化 + 接触阴影
 *  - bottom 底光：透射光，菌落按厚度呈深色剪影（中心更暗），琼脂高亮
 *  - dark  暗场：暗背景，菌落散射发光并带指数光晕（加性混合）
 */
import { getMedium } from './media';
import { clamp, hash2, smoothstep, valueNoise2 } from './rng';
import { mixRgb, scaleRgb, type RGB } from './color';
import { createPixelImage, type PixelImage } from './pixel';
import type { ColonySpec, DistractorSpec, LightMode, PlateSpec } from './types';

export interface RenderAdjust {
  /** 亮度倍率 0.6–1.6，默认 1 */
  brightness?: number;
  /** 对比度 0.6–1.6，默认 1（围绕 128） */
  contrast?: number;
}

const TABLE_TOP: RGB = [54, 58, 64];
const TABLE_DARK: RGB = [12, 13, 17];
const GLASS: RGB = [214, 224, 232];

function setPixel(data: Uint8ClampedArray, i: number, r: number, g: number, b: number, a = 255): void {
  data[i] = r;
  data[i + 1] = g;
  data[i + 2] = b;
  data[i + 3] = a;
}

/** source-over 合成（src 已预乘 alpha 语义由调用方给 a） */
function over(data: Uint8ClampedArray, i: number, sr: number, sg: number, sb: number, a: number): void {
  if (a <= 0) return;
  const ia = 1 - a;
  data[i] = sr * a + data[i] * ia;
  data[i + 1] = sg * a + data[i + 1] * ia;
  data[i + 2] = sb * a + data[i + 2] * ia;
  data[i + 3] = 255;
}

function addLight(data: Uint8ClampedArray, i: number, r: number, g: number, b: number): void {
  data[i] = clamp(data[i] + r, 0, 255);
  data[i + 1] = clamp(data[i + 1] + g, 0, 255);
  data[i + 2] = clamp(data[i + 2] + b, 0, 255);
}

/** 背景：实验台 / 玻璃皿环 / 琼脂 + 光照 + 纹理 */
function renderBackground(img: PixelImage, spec: PlateSpec, mode: LightMode): void {
  const { data, width: W, height: H } = img;
  const { cx, cy, outerR, agarR } = spec.dish;
  const agar = getMedium(spec.mediumId).agar;
  const seed = spec.seed;
  const dark = mode === 'dark';
  const table = dark ? TABLE_DARK : TABLE_TOP;

  for (let y = 0; y < H; y++) {
    const dy = y - cy;
    for (let x = 0; x < W; x++) {
      const dx = x - cx;
      const d = Math.sqrt(dx * dx + dy * dy);
      const i = (y * W + x) * 4;
      let r: number;
      let g: number;
      let b: number;

      if (d > outerR) {
        // ---- 实验台 ----
        const corner = Math.min(1, Math.sqrt(dx * dx + dy * dy) / (W * 0.72));
        const n = (hash2(x, y, seed + 11) - 0.5) * 7;
        const grad = dark ? 1 - corner * 0.4 : 1.02 - corner * 0.16;
        r = table[0] * grad + n;
        g = table[1] * grad + n;
        b = table[2] * grad + n + 2;
      } else if (d > agarR) {
        // ---- 玻璃皿壁 / 边缘环 ----
        const u = (d - agarR) / (outerR - agarR); // 0=琼脂边 1=外沿
        const ang = Math.atan2(dy, dx);
        // 左上方向的玻璃高光弧
        const arc = Math.pow(Math.max(0, Math.cos(ang - -2.35)), 8);
        const edgeGlow = Math.pow(Math.abs(u - 0.55) * 2, 3);
        const baseMix = 0.18 + 0.35 * u + 0.25 * edgeGlow;
        const ringBase = mixRgb(table, GLASS, dark ? baseMix * 0.5 : baseMix);
        const highlight = arc * (dark ? 70 : 95) * (0.4 + 0.6 * u);
        const meniscus = u < 0.12 ? -18 * (1 - u / 0.12) : 0; // 琼脂弯月面暗线
        const n = (hash2(x, y, seed + 23) - 0.5) * 5;
        r = ringBase[0] + highlight + meniscus + n;
        g = ringBase[1] + highlight + meniscus + n;
        b = ringBase[2] + highlight + meniscus + n + 3;
      } else {
        // ---- 琼脂面 ----
        const rn = d / agarR;
        const mottle = (valueNoise2(x / 72, y / 72, seed + 5) - 0.5) * 13;
        const fine = (hash2(x, y, seed + 31) - 0.5) * 4.5;
        let illum: number;
        let tint: RGB = [0, 0, 0];
        if (mode === 'bottom') {
          // 透射：中心亮、边缘略暗
          illum = 1.075 - 0.13 * rn * rn;
        } else if (mode === 'top') {
          // 顶光：左上方微亮 + 边缘暗角
          const dir = (dx * -0.45 + dy * -0.55) / agarR;
          illum = 1.0 + 0.05 * dir - 0.07 * rn * rn;
        } else {
          // 暗场：琼脂几乎不可见，保留培养基色调与中心微光
          illum = 1;
          tint = [agar[0] * 0.1, agar[1] * 0.1, agar[2] * 0.1];
          const glow = (1 - rn * rn) * 12;
          r = tint[0] + 6 + glow + mottle * 0.25 + fine * 0.5;
          g = tint[1] + 7 + glow * 0.9 + mottle * 0.25 + fine * 0.5;
          b = tint[2] + 10 + glow * 0.8 + mottle * 0.25 + fine * 0.5;
          setPixel(data, i, r, g, b, 255);
          continue;
        }
        r = agar[0] * illum + mottle + fine;
        g = agar[1] * illum + mottle + fine;
        b = agar[2] * illum + mottle + fine;
      }
      setPixel(data, i, clamp(r, 0, 255), clamp(g, 0, 255), clamp(b, 0, 255), 255);
    }
  }
}

/** 绘制细线（纤维），距离覆盖抗锯齿 */
function drawFiber(img: PixelImage, f: DistractorSpec): void {
  const { data, width: W, height: H } = img;
  const x0 = f.x;
  const y0 = f.y;
  const x1 = f.x2 ?? f.x + 40;
  const y1 = f.y2 ?? f.y;
  const minX = Math.max(0, Math.floor(Math.min(x0, x1) - f.width - 2));
  const maxX = Math.min(W - 1, Math.ceil(Math.max(x0, x1) + f.width + 2));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1) - f.width - 2));
  const maxY = Math.min(H - 1, Math.ceil(Math.max(y0, y1) + f.width + 2));
  const vx = x1 - x0;
  const vy = y1 - y0;
  const len2 = vx * vx + vy * vy || 1;
  const halfW = f.width / 2;
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const t = clamp(((x - x0) * vx + (y - y0) * vy) / len2, 0, 1);
      const px = x0 + vx * t;
      const py = y0 + vy * t;
      const dist = Math.hypot(x - px, y - py);
      const cov = 1 - smoothstep(halfW - 0.4, halfW + 0.8, dist);
      if (cov <= 0) continue;
      const a = f.alpha * cov;
      over(data, (y * W + x) * 4, f.color[0], f.color[1], f.color[2], a);
    }
  }
}

/** 绘制尘点（抗锯齿小圆） */
function drawSpeck(img: PixelImage, s: DistractorSpec): void {
  const { data, width: W } = img;
  const r = s.width;
  const minX = Math.max(0, Math.floor(s.x - r - 1));
  const maxX = Math.min(W - 1, Math.ceil(s.x + r + 1));
  const minY = Math.max(0, Math.floor(s.y - r - 1));
  const maxY = Math.min(img.height - 1, Math.ceil(s.y + r + 1));
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const d = Math.hypot(x - s.x, y - s.y);
      const cov = 1 - smoothstep(r - 0.5, r + 0.8, d);
      if (cov <= 0) continue;
      over(data, (y * W + x) * 4, s.color[0], s.color[1], s.color[2], s.alpha * cov);
    }
  }
}

/** 单个菌落的逐像素着色 + 合成 */
function drawColony(img: PixelImage, col: ColonySpec, mode: LightMode, agar: RGB): void {
  const { data, width: W, height: H } = img;
  const pad = mode === 'dark' ? col.r * 1.6 + 8 : col.r + 4;
  const minX = Math.max(0, Math.floor(col.x - pad));
  const maxX = Math.min(W - 1, Math.ceil(col.x + pad));
  const minY = Math.max(0, Math.floor(col.y - pad));
  const maxY = Math.min(H - 1, Math.ceil(col.y + pad));
  const seed = col.seed;

  // 顶光的接触阴影中心偏移
  const shadowOx = 3;
  const shadowOy = 4;

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const i = (y * W + x) * 4;
      const dx = x - col.x;
      const dy = y - col.y;
      const d = Math.sqrt(dx * dx + dy * dy);
      const ang = Math.atan2(dy, dx);
      const wobble = 1 + 0.045 * Math.sin(ang * 3 + (seed % 97)) + 0.028 * Math.sin(ang * 7 + (seed % 53));
      const tt = d / (col.r * wobble);

      if (mode === 'dark') {
        // ---- 暗场：加性光晕 + 明亮菌体 ----
        const glow = Math.exp(-tt * 1.5) * (1 - smoothstep(1.5, 2.5, tt));
        if (glow > 0.01) {
          addLight(
            data,
            i,
            col.color[0] * glow * 0.5,
            col.color[1] * glow * 0.5,
            col.color[2] * glow * 0.5,
          );
        }
        const coreCov = 1 - smoothstep(0.82, 1.06, tt);
        if (coreCov > 0.01) {
          const centerBoost = 1.05 + 0.4 * clamp(1 - tt, 0, 1);
          const tex = 1 + (hash2(x, y, seed) - 0.5) * 0.12;
          const body = mixRgb(col.color, [255, 255, 255], 0.16);
          over(
            data,
            i,
            clamp(body[0] * centerBoost * tex, 0, 255),
            clamp(body[1] * centerBoost * tex, 0, 255),
            clamp(body[2] * centerBoost * tex, 0, 255),
            coreCov * 0.95,
          );
        }
        continue;
      }

      if (mode === 'top') {
        // ---- 顶光：接触阴影 ----
        const sdx = x - (col.x + shadowOx);
        const sdy = y - (col.y + shadowOy);
        const sd = Math.sqrt(sdx * sdx + sdy * sdy) / (col.r * 1.02);
        const shadowA = 0.16 * (1 - smoothstep(0.65, 1.25, sd));
        if (shadowA > 0.01) over(data, i, 28, 24, 18, shadowA);
      }

      const cov = 1 - smoothstep(0.9, 1.07, tt);
      if (cov <= 0.01) continue;

      let sr: number;
      let sg: number;
      let sb: number;
      let alpha = cov;

      if (mode === 'bottom') {
        // ---- 底光透射：菌落阻挡/散射透射光，整体呈深色剪影 ----
        // 中心最厚最暗、边缘略透；菌落本色只作色调微调，
        // 保证在 PCA 奶黄 / VRBA 紫红 / RBC 玫瑰红等不同琼脂上，
        // 整个菌落盘都与背景有稳定的明度+色度反差。
        const th = Math.pow(clamp(1 - tt * tt, 0, 1), 0.55); // 中心 1 → 边缘 0
        let k = 0.62 - 0.34 * th; // 边缘 ~0.62，中心 ~0.28
        k += (hash2(x, y, seed) - 0.5) * 0.08;
        const shaded = scaleRgb(col.color, k);
        const darkNeutral: RGB = [42, 40, 38];
        let body = mixRgb(shaded, darkNeutral, 0.18);
        // 最外缘轻微混入透射琼脂色
        const rim = smoothstep(0.75, 1.0, tt) * (1 - smoothstep(1.0, 1.07, tt));
        body = mixRgb(body, agar, rim * 0.12);
        sr = body[0];
        sg = body[1];
        sb = body[2];
        alpha = cov * 0.98;
      } else {
        // ---- 顶光：穹顶漫反射 + Blinn 高光 ----
        const tClamp = Math.min(tt, 1);
        const nz = Math.sqrt(Math.max(0, 1 - tClamp * tClamp));
        const invR = 1 / col.r;
        const nx = dx * invR;
        const ny = dy * invR;
        // 光源方向（指向光源）：左上、上方
        const Lx = -0.42;
        const Ly = -0.55;
        const Lz = 0.72;
        const diff = Math.max(0, nx * Lx + ny * Ly + nz * Lz);
        let k = 0.7 + 0.44 * diff;
        // Blinn-Phong 高光（V=(0,0,1)）
        const hx = Lx;
        const hy = Ly;
        const hz = Lz + 1;
        const hl = Math.hypot(hx, hy, hz);
        const ndh = Math.max(0, (nx * hx + ny * hy + nz * hz) / hl);
        const spec = Math.pow(ndh, 26) * 52;
        const edgeDark = 1 - 0.22 * smoothstep(0.62, 1.0, tt);
        const tex = 1 + (hash2(x, y, seed + 3) - 0.5) * 0.1;
        const body = scaleRgb(col.color, k * edgeDark * tex);
        sr = clamp(body[0] + 255 * (spec / 255) * 1.0 + spec * 0.9, 0, 255);
        sg = clamp(body[1] + 250 * (spec / 255) + spec * 0.85, 0, 255);
        sb = clamp(body[2] + 240 * (spec / 255) + spec * 0.8, 0, 255);
        alpha = cov * 0.96;
      }
      over(data, i, sr, sg, sb, alpha);
    }
  }
}

/** 最终调色：亮度/对比度 + 胶片颗粒 */
function finalize(img: PixelImage, spec: PlateSpec, adj: Required<RenderAdjust>): void {
  const { data } = img;
  const b = adj.brightness;
  const c = adj.contrast;
  const add = 128 * (1 - c);
  const grainAmp = 3.2;
  for (let p = 0; p < data.length; p += 4) {
    const x = (p / 4) % img.width;
    const y = Math.floor(p / 4 / img.width);
    const g = (hash2(x, y, spec.seed + 777) - 0.5) * 2 * grainAmp;
    for (let k = 0; k < 3; k++) {
      let v = data[p + k] * b;
      v = v * c + add;
      data[p + k] = clamp(v + g, 0, 255);
    }
  }
}

/** 渲染仿真平板到 PixelImage（CPU 参考实现） */
export function renderPlateCpu(spec: PlateSpec, mode: LightMode = 'bottom', adjust: RenderAdjust = {}): PixelImage {
  const img = createPixelImage(spec.width, spec.height);
  const adj: Required<RenderAdjust> = { brightness: adjust.brightness ?? 1, contrast: adjust.contrast ?? 1 };
  renderBackground(img, spec, mode);
  const agar = getMedium(spec.mediumId).agar;

  // 纤维先画（在菌落之下）
  for (const d of spec.distractors) if (d.kind === 'fiber') drawFiber(img, d);
  // 菌落（按规格顺序；仿真生成时已洗牌）
  for (const col of spec.colonies) drawColony(img, col, mode, agar);
  // 尘点在最上层
  for (const d of spec.distractors) if (d.kind === 'speck') drawSpeck(img, d);

  finalize(img, spec, adj);
  return img;
}

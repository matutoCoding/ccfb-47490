// CPU 光栅化器:把仿真场景渲染成 RGBA 像素,支持顶光/底光/暗场三种打光
// 纯 TS、无 DOM 依赖,Node 基准测试与 WebGL2 渲染器共用同一套成像模型参数

import type { LightingMode, SimScene } from './scene.ts';

export interface RasterImage {
  width: number;
  height: number;
  data: Uint8ClampedArray; // RGBA
}

const clamp255 = (v: number): number => (v < 0 ? 0 : v > 255 ? 255 : v);

/** 可分离盒式模糊(半径 r,两遍近似高斯柔边) */
function boxBlur(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  if (radius <= 0) return src;
  const tmp = new Float32Array(src.length);
  const dst = new Float32Array(src.length);
  const win = radius * 2 + 1;
  // 水平
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    for (let x = -radius; x <= radius; x++) {
      sum += src[row + Math.max(0, Math.min(w - 1, x))]!;
    }
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / win;
      const xAdd = Math.min(w - 1, x + radius + 1);
      const xSub = Math.max(0, x - radius);
      sum += src[row + xAdd]! - src[row + xSub]!;
    }
  }
  // 垂直
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = -radius; y <= radius; y++) {
      sum += tmp[Math.max(0, Math.min(h - 1, y)) * w + x]!;
    }
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = sum / win;
      const yAdd = Math.min(h - 1, y + radius + 1) * w + x;
      const ySub = Math.max(0, y - radius) * w + x;
      sum += tmp[yAdd]! - tmp[ySub]!;
    }
  }
  return dst;
}

export function rasterize(scene: SimScene, mode: LightingMode): RasterImage {
  const { width: w, height: h, colonies, mediaTint, plateRadiusPx, noiseLevel, blurRadius } = scene;
  const n = w * h;
  const cx = w / 2;
  const cy = h / 2;

  // 三个浮点通道累积,背景为培养基色 + 轻微径向明暗
  const R = new Float32Array(n);
  const G = new Float32Array(n);
  const B = new Float32Array(n);
  const plateMask = new Uint8Array(n);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.hypot(dx, dy);
      const inside = dist <= plateRadiusPx;
      plateMask[i] = inside ? 1 : 0;
      if (!inside) {
        // 培养皿外:暗桌面
        R[i] = 38;
        G[i] = 36;
        B[i] = 34;
        continue;
      }
      // 径向渐晕:模拟真实打光的轻微不均匀(控制在 5% 内,避免破坏全局阈值分割)
      const radial = dist / plateRadiusPx;
      const vignette = mode === 'bottom' ? 1 - radial * 0.04 : 1 - radial * 0.05;
      R[i] = mediaTint[0] * vignette;
      G[i] = mediaTint[1] * vignette;
      B[i] = mediaTint[2] * vignette;
    }
  }

  // 光源方向(顶光用)
  const lx = -0.45;
  const ly = -0.55;
  const lz = 0.7;

  // 两遍渲染:
  //   第一遍画菌落主体(顶光不含暗环),alpha 混合;
  //   第二遍单独叠加暗轮廓层,乘法压暗且可累加——两个菌落接触时,
  //   接触线同时落在两者暗环上,叠加出深而窄的分界凹槽,供阈值断开。
  const rimDark = new Float32Array(n); // 每像素累积的暗环强度(可多菌落叠加)

  for (const col of colonies) {
    const r = col.r;
    const x0 = Math.max(0, Math.floor(col.x - r - 1));
    const x1 = Math.min(w - 1, Math.ceil(col.x + r + 1));
    const y0 = Math.max(0, Math.floor(col.y - r - 1));
    const y1 = Math.min(h - 1, Math.ceil(col.y + r + 1));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const i = y * w + x;
        if (!plateMask[i]) continue;
        const ddx = x - col.x;
        const ddy = y - col.y;
        const d = Math.hypot(ddx, ddy);
        if (d > r) continue;
        const nd = d / r; // 0 中心 → 1 边缘
        // 球形隆起的法线 z 分量
        const nz = Math.sqrt(Math.max(0, 1 - nd * nd));
        const nx = (ddx / r) * (1 - nz);
        const ny = (ddy / r) * (1 - nz);
        const diffuse = Math.max(0, nx * lx + ny * ly + nz * lz);
        // 软边 alpha,避免硬圆轮廓
        const alpha = 0.92 * Math.min(1, Math.max(0, (1 - nd) * 6));

        let fr: number;
        let fg: number;
        let fb: number;

        if (mode === 'top') {
          // 第一遍只画亮主体,暗轮廓留到第二遍叠加。
          const shade = 0.82 + 0.4 * diffuse;
          fr = col.rgb[0] * shade;
          fg = col.rgb[1] * shade;
          fb = col.rgb[2] * shade;
          // 暗环位于隆起外缘 nd≈0.8;真实粘连菌落(overlap 0.85~1)的接触线
          // 落在两坡面交汇处,叠加形成暗分界
          const ring = Math.exp(-Math.pow((nd - 0.8) / 0.07, 2));
          rimDark[i] = Math.min(1.6, rimDark[i]! + ring * 0.66);
        } else if (mode === 'bottom') {
          // 透射:菌落遮挡光,呈深色圆点,中心最厚最暗;边缘有折射亮环
          const depth = nz; // 中心厚
          const edgeRing = Math.exp(-Math.pow((nd - 0.92) / 0.08, 2));
          const attenuation = 1 - 0.72 * depth - 0.12;
          fr = mediaTint[0] * attenuation + 26 * (1 - depth) + 22 * edgeRing;
          fg = mediaTint[1] * attenuation + 24 * (1 - depth) + 20 * edgeRing;
          fb = mediaTint[2] * attenuation + 20 * (1 - depth) + 16 * edgeRing;
          // 接触线暗缝:两菌落外缘在接触处叠加,进一步压暗(反相后成为可检出亮缝)
          const seam = Math.exp(-Math.pow((nd - 0.8) / 0.07, 2));
          rimDark[i] = Math.min(1.6, rimDark[i]! + seam * 0.6);
        } else {
          // 暗场:中心暗,环形边缘强烈散射发亮
          const rim = Math.exp(-Math.pow((nd - 0.82) / 0.13, 2));
          const core = 0.35 * nz;
          const glow = rim * 1.5 + core * 0.25;
          fr = 60 + col.rgb[0] * 0.25 * glow + 120 * rim;
          fg = 60 + col.rgb[1] * 0.25 * glow + 120 * rim;
          fb = 58 + col.rgb[2] * 0.25 * glow + 118 * rim;
        }

        const a = alpha;
        R[i] = R[i]! * (1 - a) + fr * a;
        G[i] = G[i]! * (1 - a) + fg * a;
        B[i] = B[i]! * (1 - a) + fb * a;
      }
    }
  }

  // 第二遍:顶光/底光下乘法叠加暗轮廓(接触线处两环相加 → 深分界凹槽)
  if (mode === 'top' || mode === 'bottom') {
    for (let i = 0; i < n; i++) {
      const dark = rimDark[i]!;
      if (dark > 0.01) {
        const k = 1 - Math.min(0.8, dark * 0.62);
        R[i] = R[i]! * k;
        G[i] = G[i]! * k;
        B[i] = B[i]! * k;
      }
    }
  }

  // 柔化(模拟镜头失焦)+ 电子噪声
  const blurR = Math.max(0, Math.round(blurRadius));
  const bR = blurR ? boxBlur(R, w, h, blurR) : R;
  const bG = blurR ? boxBlur(G, w, h, blurR) : G;
  const bB = blurR ? boxBlur(B, w, h, blurR) : B;

  // 确定性噪声:用像素坐标哈希,保证同场景同结果
  const out = new Uint8ClampedArray(n * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let hsh = (x * 374761393 + y * 668265263 + scene.seed * 1442695041) | 0;
      hsh = Math.imul(hsh ^ (hsh >>> 13), 1274126177);
      const noise = (((hsh ^ (hsh >>> 16)) >>> 0) / 4294967295 - 0.5) * 2 * noiseLevel;
      const o = i * 4;
      out[o] = clamp255(bR[i]! + noise);
      out[o + 1] = clamp255(bG[i]! + noise);
      out[o + 2] = clamp255(bB[i]! + noise);
      out[o + 3] = 255;
    }
  }
  return { width: w, height: h, data: out };
}

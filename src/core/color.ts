import { COLOR_CLASS_META, type ColonyColorClass } from './types';
import { clamp } from './rng';

export type RGB = [number, number, number];
export type Lab = [number, number, number];

/** sRGB 通道 → 线性光 */
function srgbToLinear(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

/** RGB(0–255, sRGB, D65) → Lab */
export function rgbToLab(rgb: RGB): Lab {
  const [r, g, b] = rgb.map(srgbToLinear) as RGB;
  // sRGB → XYZ (D65)
  const x = r * 0.4124564 + g * 0.3575761 + b * 0.1804375;
  const y = r * 0.2126729 + g * 0.7151522 + b * 0.072175;
  const z = r * 0.0193339 + g * 0.119192 + b * 0.9503041;
  // D65 白点
  const xn = 0.95047;
  const yn = 1.0;
  const zn = 1.08883;
  const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x / xn);
  const fy = f(y / yn);
  const fz = f(z / zn);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

export function labDistance(a: Lab, b: Lab): number {
  const dl = a[0] - b[0];
  const da = a[1] - b[1];
  const db = a[2] - b[2];
  return Math.sqrt(dl * dl + da * da + db * db);
}

function hexToRgb(hex: string): RGB {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

/** 各类别原型 Lab（由界面色板 hex 计算，保证与 UI 色一致） */
const CLASS_REFS: { cls: ColonyColorClass; lab: Lab; rgb: RGB }[] = (
  Object.keys(COLOR_CLASS_META) as ColonyColorClass[]
).map((cls) => {
  const rgb = hexToRgb(COLOR_CLASS_META[cls].swatch);
  return { cls, lab: rgbToLab(rgb), rgb };
});

export interface ColorClassifyResult {
  cls: ColonyColorClass;
  distance: number;
  confidence: number; // 0..1，越接近原型越高
}

/** 按 Lab 最近原型分类菌落颜色 */
export function classifyColor(rgb: RGB): ColorClassifyResult {
  const lab = rgbToLab(rgb);
  let best = CLASS_REFS[0];
  let bestD = Infinity;
  let secondD = Infinity;
  for (const ref of CLASS_REFS) {
    const d = labDistance(lab, ref.lab);
    if (d < bestD) {
      secondD = bestD;
      bestD = d;
      best = ref;
    } else if (d < secondD) {
      secondD = d;
    }
  }
  // 置信度：绝对距离 + 与次近类的间隔
  const confidence = Math.max(0, Math.min(1, 1 - bestD / 42)) * (bestD < secondD * 0.85 ? 1 : 0.75);
  return { cls: best.cls, distance: bestD, confidence };
}

/** RGB 亮度（Rec.709） */
export function luminance(rgb: RGB): number {
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

export function mixRgb(a: RGB, b: RGB, t: number): RGB {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

export function scaleRgb(c: RGB, k: number): RGB {
  return [c[0] * k, c[1] * k, c[2] * k];
}

/**
 * 光照鲁棒分类：菌落成像在不同打光下整体明暗变化大（底光呈深色剪影、
 * 暗场被提亮）。对每个颜色原型求最佳全局亮度增益后再比 Lab 距离，
 * 使"变暗的乳白菌落"仍归为乳白而非红/棕。
 */
export function classifyColorRobust(rgb: RGB): ColorClassifyResult {
  const obsLum = luminance(rgb) || 1;
  let best: { cls: ColonyColorClass; d: number } | null = null;
  let secondD = Infinity;
  for (const ref of CLASS_REFS) {
    const refLum = luminance(ref.rgb) || 1;
    const k = clamp(obsLum / refLum, 0.32, 1.35);
    const adjusted = rgbToLab(scaleRgb(ref.rgb, k));
    const d = labDistance(rgbToLab(rgb), adjusted);
    if (!best || d < best.d) {
      secondD = best ? best.d : Infinity;
      best = { cls: ref.cls, d };
    } else if (d < secondD) {
      secondD = d;
    }
  }
  const distance = best?.d ?? 999;
  const confidence = Math.max(0, Math.min(1, 1 - distance / 38)) * (distance < secondD * 0.9 ? 1 : 0.72);
  return { cls: best?.cls ?? 'cream', distance, confidence };
}

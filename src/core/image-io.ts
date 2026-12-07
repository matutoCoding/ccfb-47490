// 导入图片解码与培养皿圆检测的浏览器侧封装

import { detectDishCircle } from './segment';
import type { DishCircle, RGBAImage } from './types';

/** Blob/File → 限幅 RGBAImage（最长边 ≤ 1024，保证单板耗时） */
export async function loadImageBlob(blob: Blob, maxDim = 1024): Promise<RGBAImage> {
  const bmp = await createImageBitmap(blob);
  const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('无法创建 2D 上下文');
  ctx.drawImage(bmp, 0, 0, w, h);
  const imageData = ctx.getImageData(0, 0, w, h);
  bmp.close?.();
  return { width: w, height: h, data: new Uint8ClampedArray(imageData.data) };
}

export async function analyzeImportImage(image: RGBAImage): Promise<{ dish: DishCircle }> {
  // 让主线程有机会渲染加载态
  await new Promise((r) => setTimeout(r, 0));
  return { dish: detectDishCircle(image) };
}

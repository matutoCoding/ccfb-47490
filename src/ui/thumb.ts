// 平板缩略图绘制：仿真板用共享 WebGL2 渲染器（失败回退 CPU 光栅），导入图用 Blob

import { renderSceneCPU } from '../core/raster';
import { getTestPlate } from '../core/simulator';
import type { DishRenderer } from '../gl/DishRenderer';
import type { PlateRecord } from '../core/types';

export async function drawPlateThumb(canvas: HTMLCanvasElement, plate: PlateRecord, renderer: DishRenderer | null): Promise<void> {
  const W = canvas.width;
  const H = canvas.height;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#101826';
  ctx.fillRect(0, 0, W, H);
  try {
    if (plate.kind === 'sim' && plate.simIndex !== undefined) {
      const spec = getTestPlate(plate.simIndex);
      if (renderer) {
        renderer.draw(spec, 'back');
        ctx.drawImage(renderer.canvas, 0, 0, W, H);
      } else {
        const img = renderSceneCPU(spec, 'back');
        const c = document.createElement('canvas');
        c.width = img.width; c.height = img.height;
        c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
        ctx.drawImage(c, 0, 0, W, H);
      }
    } else if (plate.imageBlob) {
      const url = URL.createObjectURL(plate.imageBlob);
      try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const im = new Image();
          im.onload = () => resolve(im);
          im.onerror = reject;
          im.src = url;
        });
        // cover 绘制
        const scale = Math.max(W / img.width, H / img.height);
        const dw = img.width * scale, dh = img.height * scale;
        ctx.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
      } finally {
        URL.revokeObjectURL(url);
      }
    }
  } catch (err) {
    console.warn('缩略图绘制失败', plate.id, err);
  }
}

// 图像工具:仿真场景渲染为 ImageData、外部图片导入、缩略图生成

import { rasterize, type RasterImage } from './sim/rasterizer.ts';
import { generateScene, type LightingMode, type SceneSpec } from './sim/scene.ts';

export function rasterToImageData(img: RasterImage): ImageData {
  return new ImageData(new Uint8ClampedArray(img.data), img.width, img.height);
}

/** 按规格生成仿真平板位图,返回位图与场景(场景含真值) */
export function generatePlateImage(
  spec: SceneSpec,
  mode: LightingMode,
): { image: ImageData; truthCount: number; seed: number } {
  const scene = generateScene(spec);
  const raster = rasterize(scene, mode);
  return {
    image: rasterToImageData(raster),
    truthCount: scene.colonies.length,
    seed: scene.seed,
  };
}

/** 读取图片文件,缩放到最大边长 maxSize,返回 ImageData */
export function importImageFile(file: File, maxSize = 1024): Promise<ImageData> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxSize / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.max(1, Math.round(img.naturalWidth * scale));
      const h = Math.max(1, Math.round(img.naturalHeight * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      resolve(ctx.getImageData(0, 0, w, h));
    };
    img.onerror = (e) => {
      URL.revokeObjectURL(url);
      reject(e);
    };
    img.src = url;
  });
}

/** 生成缩略图 dataURL(用于列表预览与持久化) */
export function makeThumbnail(image: ImageData, size = 96): string {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const bmp = new ImageData(new Uint8ClampedArray(image.data), image.width, image.height);
  // 离屏 canvas 中转
  const src = document.createElement('canvas');
  src.width = image.width;
  src.height = image.height;
  src.getContext('2d')!.putImageData(bmp, 0, 0);
  ctx.drawImage(src, 0, 0, size, size);
  return canvas.toDataURL('image/png');
}

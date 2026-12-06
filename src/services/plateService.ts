/**
 * 平板成像与计数服务（浏览器侧）：
 *  - 仿真板优先走 WebGL2 自研渲染链路（与 Node 基准同一套光照公式族）；
 *  - WebGL2 不可用或渲染异常时回退 CPU 参考渲染器；
 *  - 导入照片经 createImageBitmap 解码，GL 着色器或 2D Canvas 回退；
 *  - 分割后构建 CountRecord（自动结果 + 工作集），由 UI 持久化到 IndexedDB。
 */
import { DishGLRenderer, isWebGL2Available } from '../imaging/glRenderer';
import { renderPlateCpu, type RenderAdjust } from '../core/renderCpu';
import { segmentPlate, toAppColonies, type SegmentOutput } from '../vision/segment';
import { fromImageData, type PixelImage } from '../core/pixel';
import { ALGORITHM_VERSION, IMAGE_SIZE } from '../core/constants';
import type { CountRecord, LightMode, Plate } from '../core/types';

let offscreenGL: DishGLRenderer | null = null;
let glUnavailable = false;

/** 共享的离屏 WebGL2 渲染器（批量评估/计数用；UI 可见画布另有实例） */
export function getOffscreenGL(): DishGLRenderer | null {
  if (glUnavailable) return null;
  if (offscreenGL) return offscreenGL;
  if (typeof document === 'undefined' || !isWebGL2Available()) {
    glUnavailable = true;
    return null;
  }
  try {
    const canvas = document.createElement('canvas');
    offscreenGL = new DishGLRenderer(canvas);
    return offscreenGL;
  } catch (err) {
    console.warn('WebGL2 渲染器初始化失败，使用 CPU 回退', err);
    glUnavailable = true;
    return null;
  }
}

/** 照片 Blob → 960×960 PixelImage（CPU 2D 回退，contain 居中） */
export async function photoBlobToPixel(blob: Blob): Promise<PixelImage> {
  const bmp = await createImageBitmap(blob);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = IMAGE_SIZE;
    canvas.height = IMAGE_SIZE;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.fillStyle = '#282a2e';
    ctx.fillRect(0, 0, IMAGE_SIZE, IMAGE_SIZE);
    const scale = Math.min(IMAGE_SIZE / bmp.width, IMAGE_SIZE / bmp.height);
    const w = bmp.width * scale;
    const h = bmp.height * scale;
    ctx.drawImage(bmp, (IMAGE_SIZE - w) / 2, (IMAGE_SIZE - h) / 2, w, h);
    return fromImageData(ctx.getImageData(0, 0, IMAGE_SIZE, IMAGE_SIZE));
  } finally {
    bmp.close?.();
  }
}

export interface RenderedPlate {
  image: PixelImage;
  backend: 'webgl2' | 'cpu';
}

/** 渲染一块平板到 PixelImage */
export async function renderPlateImage(plate: Plate, mode: LightMode, adjust?: RenderAdjust): Promise<RenderedPlate> {
  const gl = getOffscreenGL();

  if (plate.source === 'sim' && plate.spec) {
    if (gl) {
      try {
        return { image: gl.renderSpecAndRead(plate.spec, mode, adjust), backend: 'webgl2' };
      } catch (err) {
        console.warn('WebGL 仿真渲染失败，回退 CPU', err);
      }
    }
    return { image: renderPlateCpu(plate.spec, mode, adjust), backend: 'cpu' };
  }

  if (plate.imageBlob) {
    const bmp = await createImageBitmap(plate.imageBlob);
    try {
      if (gl) {
        try {
          const image = gl.renderPhotoAndRead(bmp, bmp.width, bmp.height, mode, adjust, plate.id.length % 100000);
          return { image, backend: 'webgl2' };
        } catch (err) {
          console.warn('WebGL 照片渲染失败，回退 2D', err);
        }
      }
      return { image: await photoBlobToPixel(plate.imageBlob), backend: 'cpu' };
    } finally {
      bmp.close?.();
    }
  }

  throw new Error('该平板没有可渲染的图像数据');
}

export interface AnalyzeResult {
  record: CountRecord;
  segment: SegmentOutput;
  image: PixelImage;
  backend: 'webgl2' | 'cpu';
}

/** 对平板执行成像+分割，构建 CountRecord（不写库；调用方负责持久化） */
export async function analyzePlate(plate: Plate, mode?: LightMode, adjust?: RenderAdjust): Promise<AnalyzeResult> {
  const useMode: LightMode = mode ?? plate.lightMode;
  const t0 = performance.now();
  const rendered = await renderPlateImage(plate, useMode, adjust);
  const segment = segmentPlate(rendered.image, useMode);
  const colonies = toAppColonies(segment.colonies);
  const record: CountRecord = {
    plateId: plate.id,
    autoColonies: colonies,
    colonies: colonies.map((c) => ({ ...c })),
    status: 'auto',
    segmentMs: Math.round(segment.segmentMs * 10) / 10,
    totalMs: Math.round(performance.now() - t0),
    mode: useMode,
    algorithmVersion: ALGORITHM_VERSION,
    ranAt: Date.now(),
  };
  return { record, segment, image: rendered.image, backend: rendered.backend };
}

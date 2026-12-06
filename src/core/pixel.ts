/**
 * 与 DOM 解耦的像素图像：RGBA 字节缓冲。
 * CPU 参考渲染器、分割管线、Node 基准与 WebGL readPixels 都使用它。
 */
export interface PixelImage {
  width: number;
  height: number;
  /** 长度 width*height*4，RGBA，0–255 */
  data: Uint8ClampedArray;
}

export function createPixelImage(width: number, height: number): PixelImage {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

export function clonePixelImage(img: PixelImage): PixelImage {
  return { width: img.width, height: img.height, data: new Uint8ClampedArray(img.data) };
}

/** 取像素 RGB（不做边界检查，调用方保证） */
export function getRgb(img: PixelImage, x: number, y: number, out: [number, number, number] = [0, 0, 0]): [number, number, number] {
  const i = (y * img.width + x) * 4;
  out[0] = img.data[i];
  out[1] = img.data[i + 1];
  out[2] = img.data[i + 2];
  return out;
}

/** 从 Canvas/ImageData 构造 PixelImage */
export function fromImageData(imageData: ImageData): PixelImage {
  return { width: imageData.width, height: imageData.height, data: new Uint8ClampedArray(imageData.data) };
}

/** 转为 Canvas 可用的 ImageData（CPU 回退渲染用） */
export function toImageData(img: PixelImage): ImageData {
  const out = new ImageData(img.width, img.height);
  out.data.set(img.data);
  return out;
}

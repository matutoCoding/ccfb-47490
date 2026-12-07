// 浏览器端 PlateImager：用共享 WebGL2 DishRenderer 成像；
// 分割图取当前打光，颜色参考图恒取顶光（用于菌落颜色分类）。

import { DishRenderer } from './DishRenderer';
import type { PlateImages, PlateImager } from '../core/benchmark';
import type { LightMode, PlateSpec } from '../core/types';

export class GlPlateImager implements PlateImager {
  readonly renderer = 'webgl2' as const;
  constructor(private readonly renderer3d: DishRenderer) {}

  render(spec: PlateSpec, mode: LightMode): PlateImages {
    const seg = this.renderer3d.render(spec, mode);
    const color = mode === 'top' ? seg : this.renderer3d.render(spec, 'top');
    return { seg, color };
  }
}

/** 安全创建 WebGL2 渲染器；失败返回 null（调用方可回退 CPU 成像） */
export function tryCreateDishRenderer(): DishRenderer | null {
  try {
    return new DishRenderer();
  } catch (err) {
    console.warn('[ColonyLab] WebGL2 渲染器创建失败，回退 CPU 成像:', err);
    return null;
  }
}

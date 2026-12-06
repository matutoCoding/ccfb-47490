/**
 * 全局成像几何常量。
 * 仿真渲染、WebGL2 着色器、分割算法与精度评估共用同一套坐标系，
 * 保证 Node 基准（CPU 参考渲染）与浏览器 WebGL 链路的尺度一致。
 */

/** 渲染/分析分辨率（正方形） */
export const IMAGE_SIZE = 960;

/** 培养皿外沿（玻璃外壁）半径，像素；物理对应 90 mm 直径平皿的 45 mm 半径 */
export const DISH_OUTER_R = 450;

/** 琼脂表面半径（约 42.4 mm） */
export const AGAR_R = 424;

/** 像素 / 毫米 换算（DISH_OUTER_R 对应 45 mm） */
export const PX_PER_MM = DISH_OUTER_R / 45; // = 10

export const DISH_CX = IMAGE_SIZE / 2;
export const DISH_CY = IMAGE_SIZE / 2;

/** 算法版本：分割管线变更时递增，写入计数记录与评估报告 */
export const ALGORITHM_VERSION = 'seg-v1.0.0';

/** 50 块测试板的固定随机种子基址（每板 seed = BASE + i * STEP） */
export const TEST_SEED_BASE = 20261207;
export const TEST_SEED_STEP = 7919;
export const TEST_PLATE_COUNT = 50;
export const TEST_SAMPLE_COUNT = 5;
export const PLATES_PER_TEST_SAMPLE = 10;

/** 分割关键阈值（集中管理，便于基准调参） */
export const SEG_PARAMS = {
  /** 背景估计模糊半径（像素） */
  bgBlurRadius: 48,
  /** 二值化响应下限（绝对） */
  minResponse: 10,
  /** Otsu 阈值的下限/上限钳制 */
  otsuMin: 8,
  otsuMax: 80,
  /** Otsu 阈值缩放（偏低阈值 + 距离峰门控，保证弱反差菌落召回） */
  otsuScale: 0.62,
  /** 连通块最小面积（像素²），过滤尘点 */
  minComponentArea: 22,
  /** 距离变换峰最小高度（chamfer/3 后的近似欧氏距离，像素） */
  minPeakDist: 3.1,
  /** 同菌落峰合并半径（像素） */
  peakMergeRadius: 2.6,
  /** 标签最小面积 */
  minLabelArea: 16,
  /** 搜索区域相对检测皿半径的内缩比例（0.925 < 琼脂/外沿比 424/450≈0.942，确保排除玻璃皿环） */
  searchRadiusScale: 0.925,
  /** 颜色匹配最大 Lab 距离（超过则归为最接近类但标记低置信） */
  colorMatchMaxDist: 38,
} as const;

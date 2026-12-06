/**
 * 领域模型类型定义 —— 样品 / 平板 / 菌落 / 计数记录
 * 所有坐标均以仿真/成像分辨率 IMAGE_SIZE × IMAGE_SIZE 的像素为单位（左上角原点）。
 */

/** 打光模式：顶光(epi) / 底光(透射) / 暗场(darkfield) */
export type LightMode = 'top' | 'bottom' | 'dark';

export const LIGHT_MODES: { id: LightMode; name: string; short: string; desc: string }[] = [
  {
    id: 'top',
    name: '顶光',
    short: '顶光',
    desc: '光源自上方照射，呈现菌落立体感、高光与边缘阴影，接近常规肉眼观察。',
  },
  {
    id: 'bottom',
    name: '底光',
    short: '底光',
    desc: '透射光自平板下方照亮琼脂，菌落呈深色剪影，对比度最高，最适合自动计数。',
  },
  {
    id: 'dark',
    name: '暗场',
    short: '暗场',
    desc: '暗背景下菌落边缘与菌体散射发光，适合浅色/半透明菌落与微小菌落。',
  },
];

/** 菌落颜色分类（按 RGB 落在 Lab 空间的原型聚类） */
export type ColonyColorClass =
  | 'cream' // 乳白
  | 'white' // 雪白
  | 'yellow' // 黄色
  | 'amber' // 橙黄/琥珀
  | 'pink' // 粉红
  | 'red' // 红色
  | 'green'; // 绿色/霉菌

export const COLOR_CLASS_META: Record<
  ColonyColorClass,
  { name: string; swatch: string; lab: [number, number, number] }
> = {
  cream: { name: '乳白', swatch: '#ece0c4', lab: [89, 4, 14] },
  white: { name: '雪白', swatch: '#f7f7f2', lab: [96, -1, -3] },
  yellow: { name: '黄色', swatch: '#eec454', lab: [78, 12, 62] },
  amber: { name: '橙黄', swatch: '#d68e34', lab: [64, 22, 52] },
  pink: { name: '粉红', swatch: '#e07a8a', lab: [62, 34, 8] },
  red: { name: '红色', swatch: '#be343a', lab: [45, 52, 28] },
  green: { name: '绿色', swatch: '#7aa854', lab: [66, -32, 34] },
};

export type ColonySizeClass = 'small' | 'medium' | 'large';

export const SIZE_CLASS_META: Record<ColonySizeClass, { name: string; rangeMm: string }> = {
  small: { name: '小', rangeMm: '半径 ≤ 1.2 mm' },
  medium: { name: '中', rangeMm: '半径 1.2–2.0 mm' },
  large: { name: '大', rangeMm: '半径 > 2.0 mm' },
};

/** 仿真菌落的几何/外观描述（生成器产出，渲染器与真值共用） */
export interface ColonySpec {
  id: number;
  x: number;
  y: number;
  /** 菌落半径（像素，对应物理半径见 PX_PER_MM） */
  r: number;
  /** 基础颜色 sRGB 0–255 */
  color: [number, number, number];
  colorClass: ColonyColorClass;
  sizeClass: ColonySizeClass;
  /** 个体纹理随机种子 */
  seed: number;
  /** 粘连簇编号：同一簇的菌落互相接触/重叠；-1 表示孤立 */
  clusterId: number;
}

/** 干扰物（纤维、尘点） */
export interface DistractorSpec {
  kind: 'fiber' | 'speck';
  x: number;
  y: number;
  x2?: number;
  y2?: number;
  width: number;
  color: [number, number, number];
  alpha: number;
  seed: number;
}

/** 一块仿真平板的完整场景描述（与打光模式无关） */
export interface PlateSpec {
  /** 与 Plate.id 一致 */
  id: string;
  /** 测试集序号 1..50；非测试仿真板为 0 */
  index: number;
  seed: number;
  width: number;
  height: number;
  dish: { cx: number; cy: number; outerR: number; agarR: number };
  mediumId: string;
  colonies: ColonySpec[];
  distractors: DistractorSpec[];
  /** 生成参数（便于复现/调参） */
  density: number;
  clusterCount: number;
  /** 真值菌落数 = colonies.length（独立于分割结果） */
  trueCount: number;
}

/** 样品（检验批次） */
export interface Sample {
  id: string;
  /** 样品批号 */
  batchNo: string;
  /** 样品名称（如 巴氏杀菌乳） */
  productName: string;
  /** 培养基 id，见 media.ts */
  mediumId: string;
  /** 稀释倍数，如 100 表示 10^-2 */
  dilutionFactor: number;
  /** 平板接种量 (mL)，默认 1 */
  volumeMl: number;
  note?: string;
  createdAt: number;
  /** 测试数据集样品标记 */
  isTestSet?: boolean;
}

export type PlateSource = 'sim' | 'photo';

/** 平板记录 */
export interface Plate {
  id: string;
  sampleId: string;
  /** 平板编号/名称 */
  name: string;
  source: PlateSource;
  /** 仿真场景（source === 'sim'） */
  spec?: PlateSpec;
  /** 导入照片的 Blob（source === 'photo'） */
  imageBlob?: Blob;
  /** 导入照片的原始文件名 */
  fileName?: string;
  /** 默认/上次使用的打光模式 */
  lightMode: LightMode;
  /** 测试集标记 */
  isTestSet?: boolean;
  createdAt: number;
}

/** 分割/复核后的菌落（像素坐标 + 分类） */
export interface Colony {
  id: number;
  x: number;
  y: number;
  r: number;
  area: number;
  meanRgb: [number, number, number];
  colorClass: ColonyColorClass;
  sizeClass: ColonySizeClass;
  /** 自动分割是否被人工改动过 */
  edited?: boolean;
}

export type CountStatus = 'auto' | 'reviewed';

/** 一块平板的计数记录（自动结果 + 人工复核工作集） */
export interface CountRecord {
  plateId: string;
  /** 自动分割原始结果 */
  autoColonies: Colony[];
  /** 当前工作集（复核增删后） */
  colonies: Colony[];
  status: CountStatus;
  /** 分割耗时 ms（纯算法） */
  segmentMs: number;
  /** 端到端（渲染+分割）耗时 ms */
  totalMs: number;
  mode: LightMode;
  algorithmVersion: string;
  ranAt: number;
  reviewedAt?: number;
}

/** 单块板的精度评估结果（与真值匹配后） */
export interface PlateEval {
  plateId: string;
  plateName: string;
  mode: LightMode;
  trueCount: number;
  estCount: number;
  /** 相对误差 |est-true|/true */
  relError: number;
  absError: number;
  tp: number;
  fp: number;
  fn: number;
  precision: number;
  recall: number;
  meanCenterDist: number;
  segmentMs: number;
  totalMs: number;
  /** 逐菌落匹配结果（供调试） */
  matches: { trueId: number; estId: number; dist: number }[];
}

export interface BenchmarkSummary {
  mode: LightMode;
  plates: number;
  totalTrue: number;
  totalEst: number;
  overallRelError: number;
  meanPlateRelError: number;
  maxPlateRelError: number;
  platesWithin5Pct: number;
  meanPrecision: number;
  meanRecall: number;
  meanCenterDist: number;
  maxSegmentMs: number;
  meanSegmentMs: number;
  maxTotalMs: number;
  perPlate: PlateEval[];
}

/** 报表中一个平板的采用值行 */
export interface ReportPlateRow {
  plate: Plate;
  sample: Sample;
  autoCount: number | null;
  reviewedCount: number | null;
  adoptedCount: number | null;
  status: CountStatus | 'none';
  segmentMs: number | null;
  /** 换算后的菌落浓度 CFU/mL（或 CFU/g） */
  cfuPerMl: number | null;
}

export interface ReportSampleSummary {
  sample: Sample;
  plates: ReportPlateRow[];
  adoptedCounts: number[];
  meanCount: number | null;
  sdCount: number | null;
  cfuPerMl: number | null;
  cfuCiLow?: number | null;
  cfuCiHigh?: number | null;
}

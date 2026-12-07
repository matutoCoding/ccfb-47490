// 菌落成像计数系统 —— 核心数据类型

/** 打光模式：顶光(epi) / 底光(透射) / 暗场 */
export type LightMode = 'top' | 'back' | 'dark';

export const LIGHT_MODES: { id: LightMode; label: string; short: string; hint: string }[] = [
  { id: 'top', label: '顶光', short: '顶', hint: '上方入射光，呈现菌落立体形貌与颜色，适合形态观察' },
  { id: 'back', label: '底光', short: '底', hint: '底部透射光，菌落呈深色剪影、琼脂明亮，最适合自动分割计数' },
  { id: 'dark', label: '暗场', short: '暗', hint: '暗场照明，菌落边缘散射形成亮晕，对比度高' },
];

/** 菌落颜色分类 */
export type ColorClassId = 'white' | 'cream' | 'yellow' | 'orange' | 'pink';

export const COLOR_CLASSES: { id: ColorClassId; label: string; swatch: string; prototype: [number, number, number] }[] = [
  { id: 'white', label: '乳白', swatch: '#f4f1e6', prototype: [246, 244, 236] },
  { id: 'cream', label: '淡黄', swatch: '#e9d9a4', prototype: [235, 221, 168] },
  { id: 'yellow', label: '金黄', swatch: '#e6c14e', prototype: [230, 190, 72] },
  { id: 'orange', label: '橙黄', swatch: '#dd9442', prototype: [221, 148, 64] },
  { id: 'pink', label: '粉红', swatch: '#cd6070', prototype: [205, 96, 112] },
];

export const COLOR_CLASS_MAP: Record<ColorClassId, { label: string; swatch: string }> =
  Object.fromEntries(COLOR_CLASSES.map((c) => [c.id, { label: c.label, swatch: c.swatch }])) as Record<
    ColorClassId,
    { label: string; swatch: string }
  >;

/** 菌落大小分类（按直径 mm） */
export type SizeClassId = 'small' | 'medium' | 'large';

export const SIZE_CLASSES: { id: SizeClassId; label: string; range: string }[] = [
  { id: 'small', label: '小菌落', range: '直径 ≤ 2.2 mm' },
  { id: 'medium', label: '中菌落', range: '直径 2.2–4.5 mm' },
  { id: 'large', label: '大菌落', range: '直径 > 4.5 mm' },
];

/** 光栅图像（与 ImageData 同构，便于 Node 与浏览器共用） */
export interface RGBAImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/** 培养皿圆（像素坐标）。r 为琼脂有效半径，outerR 为皿外缘 */
export interface DishCircle {
  cx: number;
  cy: number;
  r: number;
  outerR?: number;
  /** 琼脂半径对应的毫米数（标准 90mm 皿琼脂约 84mm 直径） */
  mmRadius?: number;
}

/** 样品 */
export interface Sample {
  id: string;
  name: string;
  batchNo: string;
  /** 稀释度指数 d：稀释比例 10^-d（如 2 表示 1:100） */
  dilutionExponent: number;
  medium: string;
  /** 每板接种量 mL */
  volumeMl: number;
  matrix?: string;
  createdAt: number;
}

/** 仿真菌落规格（真值，仅用于生成图像与基准评分，分割算法不可读） */
export interface ColonySpec {
  id: number;
  x: number;
  y: number;
  /** 半径 px（REF_SIZE 坐标系） */
  r: number;
  colorClass: ColorClassId;
  rgb: [number, number, number];
  /** 形状/纹理随机种子 */
  seed: number;
  /** 不透明度/对比度强度 0.7–1 */
  strength: number;
  /** 穹顶高度系数 */
  dome: number;
  /** 粘连簇编号（同簇为故意接触/重叠的菌落） */
  cluster?: number;
}

/** 仿真平板规格（可由 index+seed 确定性重建） */
export interface PlateSpec {
  id: string;
  index: number;
  seed: number;
  sampleId: string;
  label: string;
  source: 'sim';
  refSize: number;
  dish: DishCircle;
  medium: string;
  agarRgb: [number, number, number];
  profile: string;
  colonies: ColonySpec[];
  createdAt: number;
}

/** 平板记录（IndexedDB plates  store） */
export interface PlateRecord {
  id: string;
  label: string;
  kind: 'sim' | 'import';
  sampleId: string;
  createdAt: number;
  /** sim：测试板序号 0..49 */
  simIndex?: number;
  seed?: number;
  /** import：图片 Blob */
  imageBlob?: Blob;
  fileName?: string;
  width?: number;
  height?: number;
  note?: string;
}

/** 检出菌落 */
export interface DetectedColony {
  id: string;
  x: number;
  y: number;
  r: number;
  area: number;
  colorClass: ColorClassId;
  sizeClass: SizeClassId;
  rgb: [number, number, number];
  confidence: number;
  /** 距离变换峰值（估计的核半径） */
  peakD: number;
  origin: 'auto' | 'manual-add';
  /** 复核中人工改判颜色 */
  classOverridden?: boolean;
}

/** 分割参数 */
export interface SegmentParams {
  bgRadius: number;
  minColonyR: number;
  minPeakD: number;
  peakSep: number;
  thrScale: number;
  thrMode: 'otsu' | 'robust' | 'max';
  /** 开运算半径（去噪点） */
  openRadius: number;
  /** 闭运算半径（填补环形/缺口，暗场亮边与顶光低对比场景用） */
  closeRadius: number;
  /** 距离变换 3×3 盒式平滑次数（抑制环形/碎裂掩码的次级峰） */
  dSmooth: number;
  /** 近重合重复检出合并系数：中心距 < mergeK*(r1+r2) 时合并（0 关闭） */
  mergeK: number;
}

/** 计数结果（IndexedDB results store，主键 plateId） */
export interface CountResult {
  plateId: string;
  mode: LightMode;
  width: number;
  height: number;
  colonies: DetectedColony[];
  /** 自动计数原始快照（复核重置用） */
  autoSnapshot: DetectedColony[];
  total: number;
  classCounts: Record<ColorClassId, number>;
  sizeCounts: Record<SizeClassId, number>;
  segmentMs: number;
  totalMs: number;
  params: SegmentParams;
  status: 'auto' | 'reviewed';
  createdAt: number;
  updatedAt: number;
}

/** 复核操作事件 */
export interface ReviewEvent {
  id: string;
  plateId: string;
  ts: number;
  type: 'add' | 'delete' | 'class-change' | 'reset' | 'save';
  detail: string;
  colonyId?: string;
}

/** 报表行 */
export interface ReportRow {
  plateId: string;
  plateLabel: string;
  dilutionExponent: number;
  dilutionFactor: number;
  volumeMl: number;
  rawCount: number | null;
  finalCount: number | null;
  classCounts: Record<ColorClassId, number>;
  cfuPerSampleG: number | null;
  status: string;
}

/** 报表快照 */
export interface ReportRecord {
  id: string;
  title: string;
  sampleId: string | 'all';
  createdAt: number;
  rows: ReportRow[];
  conclusion: string;
}

/** 基准测试单板行 */
export interface BenchRow {
  plateId: string;
  index: number;
  sampleId: string;
  profile: string;
  trueCount: number;
  detectedCount: number;
  errorPct: number;
  tp: number;
  fp: number;
  fn: number;
  precision: number;
  recall: number;
  renderMs: number;
  segmentMs: number;
  totalMs: number;
  trueClassCounts: Record<ColorClassId, number>;
  detClassCounts: Record<ColorClassId, number>;
}

export interface BenchReport {
  mode: LightMode;
  generatedAt: number;
  renderer: 'webgl2' | 'cpu';
  plates: number;
  passCount: number;
  maxErrorPct: number;
  meanErrorPct: number;
  maxTotalMs: number;
  meanTotalMs: number;
  worstPlateId: string;
  rows: BenchRow[];
}

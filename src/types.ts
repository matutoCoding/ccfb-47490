// 领域模型与 IndexedDB 持久化类型

import type { LightingMode } from './sim/scene.ts';
import type { ColorClass, Segment, SizeClass } from './segment/segment.ts';

/** 样品(批号 + 稀释度 + 培养基) */
export interface Sample {
  id: string;
  batchNo: string; // 批号
  sampleName: string; // 样品名称
  dilution: number; // 稀释倍数,如 100 = 10^-2
  medium: string; // 培养基
  inoculumMl: number; // 接种体积 mL
  createdAt: number;
  note?: string;
}

/** 平板(隶属于样品,含图像与计数) */
export interface Plate {
  id: string;
  sampleId: string;
  code: string; // 平板编号
  source: 'simulation' | 'import';
  lighting: LightingMode;
  imageWidth: number;
  imageHeight: number;
  /** 仿真场景种子(仅仿真平板),用于复现 */
  simSeed?: number;
  simTruthCount?: number; // 仿真真值(仅仿真平板,用于核对)
  imageData?: ImageData; // 导入或仿真生成的位图(运行期)
  thumbnail?: string; // dataURL 缩略图,持久化用
  createdAt: number;
  reviewed: boolean; // 是否已复核
}

/** 一次计数结果(平板可多次重算,保留最新) */
export interface CountRecord {
  id: string;
  plateId: string;
  segments: StoredSegment[];
  autoCount: number; // 自动分割数
  finalCount: number; // 人工复核后最终数
  elapsedMs: number;
  typicalRadius: number;
  createdAt: number;
}

export interface StoredSegment {
  id: number;
  x: number;
  y: number;
  area: number;
  radius: number;
  meanRgb: [number, number, number];
  sizeClass: SizeClass;
  colorClass: ColorClass;
  source: 'auto' | 'manual';
}

/** 复核状态 */
export type ReviewStatus = 'pending' | 'reviewed';

export interface ReviewRecord {
  plateId: string;
  status: ReviewStatus;
  addedIds: number[]; // 人工新增
  removedIds: number[]; // 人工删除
  reviewer?: string;
  reviewedAt?: number;
}

export function toStoredSegment(s: Segment): StoredSegment {
  return {
    id: s.id,
    x: s.x,
    y: s.y,
    area: s.area,
    radius: s.radius,
    meanRgb: s.meanRgb,
    sizeClass: s.sizeClass,
    colorClass: s.colorClass,
    source: s.source,
  };
}

export type { ColorClass, SizeClass };

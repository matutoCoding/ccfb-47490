// 页面共享的应用上下文

import type { Repo } from '../data/db';
import type { PlateImager } from '../core/benchmark';
import type { AnalyzedPlate } from '../core/analysis';
import type { DishRenderer } from '../gl/DishRenderer';
import type { LightMode, PlateRecord } from '../core/types';

export interface AppCtx {
  repo: Repo;
  readonly mode: LightMode;
  setMode: (m: LightMode) => void;
  readonly selectedPlateId: string | null;
  setSelectedPlate: (id: string | null) => void;
  navigate: (hash: string) => void;
  toast: (msg: string, type?: 'ok' | 'err' | 'info') => void;
  getRenderer: () => DishRenderer | null;
  getImager: () => PlateImager;
  analyzePlate: (plate: PlateRecord, mode?: LightMode) => Promise<AnalyzedPlate>;
  /** 重新挂载当前路由（数据变更后刷新） */
  reload: () => void;
  /** 全局数据版本号，页面可据此刷新 */
  readonly dataVersion: number;
  bumpData: () => void;
}

export type PageMount = (container: HTMLElement, ctx: AppCtx, param?: string) => () => void | void;

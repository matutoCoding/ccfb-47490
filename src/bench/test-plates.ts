// 50 个测试仿真平板工厂:覆盖稀疏/常规/密集/粘连/超密五个档位
// 每个平板带真值菌落数,用于离线计数误差基准(<5% 目标)

import { generateScene, type LightingMode, type SimScene } from '../sim/scene.ts';

export interface TestPlate {
  code: string; // 平板编号
  tier: string; // 密度档位
  seed: number;
  targetCount: number;
  scene: SimScene;
  preferredMode: LightingMode;
  medium: string;
  dilution: number; // 稀释倍数(如 100 = 10^-2)
}

const MEDIA = ['PCA 平板计数琼脂', 'VRBA 结晶紫中性红胆盐琼脂', 'MRS 乳酸菌琼脂', 'NA 营养琼脂'];

interface TierDef {
  name: string;
  count: [number, number];
  clusterRatio: [number, number];
  overlap: [number, number];
  rMean: number;
}

const TIERS: TierDef[] = [
  { name: '稀疏', count: [25, 60], clusterRatio: [0.12, 0.25], overlap: [0.92, 1.02], rMean: 12 },
  { name: '常规', count: [80, 160], clusterRatio: [0.22, 0.38], overlap: [0.9, 1.0], rMean: 11 },
  { name: '密集', count: [180, 280], clusterRatio: [0.3, 0.45], overlap: [0.88, 0.98], rMean: 10 },
  { name: '强粘连', count: [120, 240], clusterRatio: [0.5, 0.68], overlap: [0.85, 0.95], rMean: 11 },
  // 超密压力档:控制在培养皿可成像上限内,菌落更小但仍保持可分辨的物理间距
  { name: '超密压力', count: [300, 380], clusterRatio: [0.35, 0.5], overlap: [0.88, 0.98], rMean: 7.5 },
];

const DILUTIONS = [10, 100, 1000, 10000];

/** 生成确定性的 50 个测试平板 */
export function buildTestPlates(size = 768): TestPlate[] {
  const plates: TestPlate[] = [];
  let index = 0;
  for (let t = 0; t < TIERS.length; t++) {
    const tier = TIERS[t]!;
    for (let j = 0; j < 10; j++) {
      const seed = 1000 + t * 100 + j * 7 + 13;
      // 确定性伪随机(不用 Math.random,保证可复现)
      const r = pseudo(seed);
      const count = Math.round(lerp(tier.count[0], tier.count[1], r()));
      const clusterRatio = lerp(tier.clusterRatio[0], tier.clusterRatio[1], r());
      const overlap = lerp(tier.overlap[0], tier.overlap[1], r());
      const scene = generateScene({
        seed,
        count,
        width: size,
        height: size,
        clusterRatio,
        touchOverlap: overlap,
        rMean: tier.rMean,
        rSd: tier.rMean * 0.28,
        rMin: Math.max(3.5, tier.rMean * 0.42),
        rMax: tier.rMean * 1.9,
        noiseLevel: 6 + r() * 4,
        blurRadius: 1,
      });
      plates.push({
        code: `SIM-${String(index + 1).padStart(3, '0')}`,
        tier: tier.name,
        seed,
        targetCount: count,
        scene,
        // 默认顶光;真实使用可在打光页切换
        preferredMode: 'top',
        medium: MEDIA[(t + j) % MEDIA.length]!,
        dilution: DILUTIONS[(t + j) % DILUTIONS.length]!,
      });
      index++;
    }
  }
  return plates;
}

function pseudo(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

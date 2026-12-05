// 可复现伪随机数工具:mulberry32 + 高斯采样,仿真与测试全部基于种子,结果可复现

export class Rng {
  private state: number;

  constructor(seed: number) {
    // 保证非零状态
    this.state = seed >>> 0 || 0x9e3779b9;
  }

  /** [0,1) 均匀分布 */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** [min,max) 均匀分布 */
  uniform(min: number, max: number): number {
    return min + this.next() * (max - min);
  }

  /** 整数 [min,max] */
  int(min: number, max: number): number {
    return Math.floor(this.uniform(min, max + 1));
  }

  /** 标准正态分布(Box-Muller) */
  gaussian(): number {
    let u = 0;
    let v = 0;
    while (u === 0) u = this.next();
    while (v === 0) v = this.next();
    return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
  }

  /** 截断正态,均值 mean、标准差 sd,结果限制在 [min,max] */
  gaussianClamped(mean: number, sd: number, min: number, max: number): number {
    const x = mean + this.gaussian() * sd;
    return Math.max(min, Math.min(max, x));
  }

  pick<T>(arr: readonly T[]): T {
    const item = arr[Math.floor(this.next() * arr.length)];
    if (item === undefined) throw new Error('pick from empty array');
    return item;
  }
}

/** 字符串/数字混合种子转 uint32 */
export function hashSeed(input: string | number): number {
  const s = String(input);
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

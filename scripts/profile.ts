/** 分阶段耗时剖析：npx tsx scripts/profile.ts <plateIndex> */
import { generateTestPlates } from '../src/core/simulator';
import { renderPlateCpu } from '../src/core/renderCpu';
import { toGray, boxBlur, otsuThreshold, labelComponents, chamferDistance, seededWatershed } from '../src/vision/imageOps';
import { detectDish } from '../src/vision/dishDetect';
import { detectDistanceSeeds } from '../src/vision/seedDetect';
import { SEG_PARAMS } from '../src/core/constants';

const idx = Number(process.argv[2] ?? '5');
const spec = generateTestPlates()[idx - 1];
const t = (label: string, fn: () => void): void => {
  const a = performance.now();
  fn();
  console.log(`${label}: ${(performance.now() - a).toFixed(1)}ms`);
};

let img = renderPlateCpu(spec, 'bottom');
console.log(`plate ${spec.id} true=${spec.trueCount}`);

t('renderCpu', () => {
  img = renderPlateCpu(spec, 'bottom');
});

const W = img.width;
const H = img.height;
const n = W * H;
let gray!: Float32Array;
let bgL!: Float32Array;
let dish!: ReturnType<typeof detectDish>;
let searchMask!: Uint8Array;
let sig!: Float32Array;
let rawBin!: Uint8Array;
let cc!: ReturnType<typeof labelComponents>;
let bin!: Uint8Array;
let seeds!: ReturnType<typeof detectDistanceSeeds>['seeds'];
let wl!: Int32Array;

t('detectDish', () => {
  dish = detectDish(img);
  searchMask = new Uint8Array(n);
  const searchR = dish.r * SEG_PARAMS.searchRadiusScale;
  for (let y = 0; y < H; y++) {
    const dy = y - dish.cy;
    for (let x = 0; x < W; x++) {
      const dx = x - dish.cx;
      if (dx * dx + dy * dy <= searchR * searchR) searchMask[y * W + x] = 1;
    }
  }
});

t('toGray', () => {
  gray = toGray(img);
});
t('boxBlur bgL r48', () => {
  bgL = boxBlur(gray, W, H, 48);
});
t('buildResponse(bottom)', () => {
  sig = new Float32Array(n);
  for (let p = 0; p < n; p++) {
    const v = bgL[p] - gray[p];
    sig[p] = v > 0 ? Math.min(255, v) : 0;
    if (!searchMask[p]) sig[p] = 0;
  }
});
t('otsu', () => {
  otsuThreshold(sig, searchMask);
});
t('bin+labelComponents', () => {
  rawBin = new Uint8Array(n);
  const T = 26;
  for (let p = 0; p < n; p++) if (searchMask[p] && sig[p] >= T) rawBin[p] = 1;
  cc = labelComponents(rawBin, W, H);
  const keep = new Uint8Array(cc.count + 1);
  for (let l = 1; l <= cc.count; l++) if (cc.areas[l] >= 22) keep[l] = 1;
  bin = new Uint8Array(n);
  for (let p = 0; p < n; p++) if (keep[cc.labels[p]]) bin[p] = 1;
  console.log(`  cc.count=${cc.count}`);
});
t('chamfer', () => {
  chamferDistance(bin, W, H);
});
t('detectDistanceSeeds', () => {
  seeds = detectDistanceSeeds(bin, W, H).seeds;
  console.log(`  seeds=${seeds.length}`);
});
t('watershed', () => {
  wl = seededWatershed(bin, W, H, seeds.map((s) => ({ x: s.x, y: s.y })));
});
t('aggregate', () => {
  const area = new Int32Array(seeds.length + 1);
  for (let p = 0; p < n; p++) {
    const l = wl[p];
    if (l) area[l]++;
  }
  console.log(`  labels area>=16: ${Array.from(area).filter((a) => a >= 16).length}`);
});

// 再跑一次完整 segment 看稳态
import { segmentPlate } from '../src/vision/segment';
for (let k = 0; k < 3; k++) {
  const a = performance.now();
  const out = segmentPlate(img, 'bottom');
  console.log(`segmentPlate run${k}: ${(performance.now() - a).toFixed(1)}ms colonies=${out.colonies.length}`);
}

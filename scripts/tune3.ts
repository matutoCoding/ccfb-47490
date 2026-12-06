/** 顶光/暗场模式专属参数快速调优：npx tsx scripts/tune3.ts */
import { generateTestPlates } from '../src/core/simulator';
import { renderPlateCpu } from '../src/core/renderCpu';
import { segmentPlate, type SegmentOptions } from '../src/vision/segment';
import type { LightMode } from '../src/core/types';

const plates = generateTestPlates();

function runMode(mode: LightMode, presets: SegmentOptions[]): void {
  console.log(`\n########## mode=${mode} 缓存渲染 ##########`);
  const cache = plates.map((spec) => ({ spec, img: renderPlateCpu(spec, mode) }));
  for (const opts of presets) {
    let tt = 0;
    let te = 0;
    let w5 = 0;
    let maxRel = 0;
    let maxSeg = 0;
    const worst: string[] = [];
    for (const { spec, img } of cache) {
      const out = segmentPlate(img, mode, opts);
      const t = spec.trueCount;
      const e = out.colonies.length;
      const rel = Math.abs(e - t) / t;
      tt += t;
      te += e;
      if (rel <= 0.05) w5++;
      maxRel = Math.max(maxRel, rel);
      maxSeg = Math.max(maxSeg, out.segmentMs);
      if (rel > 0.1) worst.push(`${spec.index}:${t}->${e}`);
    }
    console.log(
      `opts=${JSON.stringify(opts)} => overall=${(((Math.abs(te - tt) / tt) * 100).toFixed(1))}% w5=${w5}/50 max=${(maxRel * 100).toFixed(0)}% seg=${maxSeg.toFixed(0)}ms worst>${worst.slice(0, 10).join(' ')}`,
    );
  }
}

runMode('top', [
  { thresholdScale: 0.55, mfScoreMin: 25, seedSigMin: 22, blobNmsFactor: 0.55 }, // 当前底光默认
  { thresholdScale: 0.65, mfScoreMin: 40, seedSigMin: 32, blobNmsFactor: 0.7 },
  { thresholdScale: 0.7, mfScoreMin: 55, seedSigMin: 40, blobNmsFactor: 0.8 },
  { thresholdScale: 0.6, mfScoreMin: 35, seedSigMin: 30, blobNmsFactor: 0.75 },
]);

runMode('dark', [
  { thresholdScale: 0.5, mfScoreMin: 20, seedSigMin: 22, blobNmsFactor: 0.55 },
  { thresholdScale: 0.6, mfScoreMin: 40, seedSigMin: 30, blobNmsFactor: 0.7, scales: [4, 5.5, 7, 9, 11.5, 14.5, 18] },
  { thresholdScale: 0.7, mfScoreMin: 55, seedSigMin: 40, blobNmsFactor: 0.8, scales: [4, 5.5, 7, 9, 11.5, 14.5] },
  { thresholdScale: 0.65, mfScoreMin: 45, seedSigMin: 35, blobNmsFactor: 0.75, scales: [4, 6, 8, 11, 15] },
]);

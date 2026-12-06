/**
 * 单板调试：渲染 → 分割 → 导出 PNG（原图 / 真值+检测叠加 / 二值+种子 / 响应热图）
 * 用法：npx tsx scripts/debug-plate.ts <plateIndex 1-50> [mode]
 */
import { generateTestPlates } from '../src/core/simulator';
import { renderPlateCpu } from '../src/core/renderCpu';
import { segmentPlate } from '../src/vision/segment';
import { writePng, drawRing, drawDot } from './png';
import type { LightMode } from '../src/core/types';

const idx = Number(process.argv[2] ?? '1');
const mode = (process.argv[3] as LightMode) ?? 'bottom';
const plates = generateTestPlates();
const spec = plates[idx - 1];
if (!spec) {
  console.error(`plate index ${idx} out of range 1..50`);
  process.exit(1);
}

const img = renderPlateCpu(spec, mode);
const out = segmentPlate(img, mode);
const { debug } = out;

console.log(`plate ${spec.id} medium=${spec.mediumId} seed=${spec.seed} mode=${mode}`);
console.log(`truth=${spec.trueCount} detected=${out.colonies.length} threshold=${out.threshold.toFixed(1)} segMs=${out.segmentMs.toFixed(1)}`);
console.log(`dish=(${out.dish.cx.toFixed(0)},${out.dish.cy.toFixed(0)},r=${out.dish.r.toFixed(1)}) src=${out.dish.source} conf=${out.dish.confidence.toFixed(2)}`);
console.log(`seeds=${debug.seeds.length} searchR=${debug.searchR.toFixed(1)}`);
let binPixels = 0;
for (let p = 0; p < debug.bin.length; p++) if (debug.bin[p]) binPixels++;
console.log(`binary foreground pixels=${binPixels} (${((binPixels / debug.bin.length) * 100).toFixed(1)}%)`);

const tag = `${String(idx).padStart(3, '0')}-${mode}`;
const dir = 'debug-out';

// 1) 原图
writePng(`${dir}/${tag}-render.png`, img.width, img.height, img.data);

// 2) 叠加：绿=真值，红=检测，蓝点=种子
const overlay = new Uint8ClampedArray(img.data);
for (const c of spec.colonies) drawRing(overlay, img.width, img.height, c.x, c.y, c.r, [0, 220, 80], 2);
for (const c of out.colonies) drawRing(overlay, img.width, img.height, c.x, c.y, c.r, [235, 40, 40], 1.5);
for (const s of debug.seeds) drawDot(overlay, img.width, img.height, s.x, s.y, 2.2, [40, 90, 255]);
writePng(`${dir}/${tag}-overlay.png`, img.width, img.height, overlay);

// 3) 二值图（白）+ 种子（红）
const binImg = new Uint8ClampedArray(img.width * img.height * 4);
for (let p = 0; p < debug.bin.length; p++) {
  const i = p * 4;
  if (debug.bin[p]) {
    binImg[i] = 255;
    binImg[i + 1] = 255;
    binImg[i + 2] = 255;
    binImg[i + 3] = 255;
  } else {
    binImg[i + 3] = 255;
  }
}
for (const s of debug.seeds) drawDot(binImg, img.width, img.height, s.x, s.y, 3, [255, 0, 0]);
writePng(`${dir}/${tag}-bin.png`, img.width, img.height, binImg);

// 4) 响应热图（蓝→红）
const heat = new Uint8ClampedArray(img.width * img.height * 4);
for (let p = 0; p < debug.sig.length; p++) {
  const v = Math.min(255, debug.sig[p]);
  const i = p * 4;
  heat[i] = v > 128 ? 255 : Math.round(v * 0.4);
  heat[i + 1] = Math.round(180 * (1 - Math.abs(v - 128) / 128));
  heat[i + 2] = v < 128 ? 255 : Math.round(255 * (1 - v / 255));
  heat[i + 3] = 255;
}
writePng(`${dir}/${tag}-heat.png`, img.width, img.height, heat);

console.log(`written ${dir}/${tag}-{render,overlay,bin,heat}.png`);

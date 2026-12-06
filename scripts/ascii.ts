/** ASCII 打印指定真值菌落周围的响应/二值/距离图，定位分割形状问题 */
import { generateTestPlates } from '../src/core/simulator';
import { renderPlateCpu } from '../src/core/renderCpu';
import { segmentPlate } from '../src/vision/segment';

const plateIdx = Number(process.argv[2] ?? '33');
const colonyId = Number(process.argv[3] ?? '39');
const radius = Number(process.argv[4] ?? '34');
const spec = generateTestPlates()[plateIdx - 1];
const colony = spec.colonies.find((c) => c.id === colonyId);
if (!colony) {
  console.error(`colony #${colonyId} not found; ids:`, spec.colonies.map((c) => c.id).join(','));
  process.exit(1);
}
const img = renderPlateCpu(spec, 'bottom');
const out = segmentPlate(img, 'bottom');
const { sig, bin, dist } = out.debug;

console.log(`plate ${spec.id} colony #${colony.id} at (${colony.x.toFixed(1)},${colony.y.toFixed(1)}) r=${colony.r.toFixed(1)} ${colony.colorClass} T=${out.threshold.toFixed(1)}`);
const cx = Math.round(colony.x);
const cy = Math.round(colony.y);
const R = radius;

function dump(title: string, fn: (x: number, y: number) => string): void {
  console.log(`\n--- ${title} (每格 2px, 中心 @${cx},${cy}) ---`);
  for (let y = cy - R; y <= cy + R; y += 2) {
    let row = '';
    for (let x = cx - R; x <= cx + R; x += 2) {
      row += fn(x, y);
    }
    console.log(row);
  }
}

dump('SIG (响应, 字符=强度)', (x, y) => {
  const v = sig[y * img.width + x];
  if (v < 8) return ' ';
  if (v < 16) return '.';
  if (v < 24) return ':';
  if (v < 32) return 'o';
  if (v < 48) return 'O';
  if (v < 70) return '#';
  return '@';
});

dump('BIN (二值)', (x, y) => (bin[y * img.width + x] ? '#' : ' '));

dump('DIST (距离峰)', (x, y) => {
  const d = dist[y * img.width + x];
  if (d < 1) return ' ';
  if (d < 3) return '.';
  if (d < 6) return ':';
  if (d < 10) return 'o';
  if (d < 15) return 'O';
  return '@';
});

// 真值圆轮廓标记（在 BIN 图上用 C 标出理论边缘）
console.log('\n--- 真值半径参考: r=', colony.r.toFixed(1), '---');

/**
 * 检测报表领域逻辑：稀释度换算、菌落总数(CFU/mL 或 CFU/g)、
 * 按样品聚合、CSV 与自包含 HTML 报表生成。
 *
 * 换算口径（GB 4789.2 思路的简化透明模型）：
 *   平板上菌落数 C 来自接种体积 V(mL)、稀释倍数 D（如 100 = 10^-2）的平板；
 *   则原始样品浓度 ≈ C × D / V  (CFU/mL；固体样品按 1:10 匀浆时同数值记作 CFU/g)。
 * 同一样品的多个平行板取算术平均后再换算，并给标准差。
 */
import type {
  CountRecord,
  Plate,
  ReportPlateRow,
  ReportSampleSummary,
  Sample,
} from './types';
import { MEDIA, getMedium } from './media';

/** 稀释倍数 → 实验室常用标注，如 100 → "10⁻²" */
export function dilutionText(factor: number): string {
  if (factor <= 0) return '—';
  const log = Math.log10(factor);
  if (Math.abs(log - Math.round(log)) < 1e-6) {
    const n = Math.round(log);
    if (n === 0) return '原液';
    const sup: Record<number, string> = { 1: '⁻¹', 2: '⁻²', 3: '⁻³', 4: '⁻⁴', 5: '⁻⁵', 6: '⁻⁶' };
    return `10${sup[n] ?? `^-${n}`}`;
  }
  return `1:${factor}`;
}

/** 单块板换算浓度 CFU/mL（或 CFU/g） */
export function plateCfu(count: number, sample: Sample): number {
  const v = sample.volumeMl > 0 ? sample.volumeMl : 1;
  return (count * sample.dilutionFactor) / v;
}

export function adoptedCountFor(plate: Plate, counts: Map<string, CountRecord>): number | null {
  const rec = counts.get(plate.id);
  if (!rec) return null;
  return rec.colonies.length;
}

export function buildReportData(samples: Sample[], plates: Plate[], counts: CountRecord[]): ReportSampleSummary[] {
  const countMap = new Map(counts.map((c) => [c.plateId, c]));
  const result: ReportSampleSummary[] = [];

  for (const sample of samples) {
    const samplePlates = plates.filter((p) => p.sampleId === sample.id);
    const rows: ReportPlateRow[] = samplePlates.map((plate) => {
      const rec = countMap.get(plate.id);
      const autoCount = rec ? rec.autoColonies.length : null;
      const reviewedCount = rec && rec.status === 'reviewed' ? rec.colonies.length : null;
      const adopted = rec ? rec.colonies.length : null;
      return {
        plate,
        sample,
        autoCount,
        reviewedCount,
        adoptedCount: adopted,
        status: rec?.status ?? 'none',
        segmentMs: rec?.segmentMs ?? null,
        cfuPerMl: adopted === null ? null : plateCfu(adopted, sample),
      };
    });

    const adoptedCounts = rows.map((r) => r.adoptedCount).filter((v): v is number => v !== null);
    const meanCount = adoptedCounts.length ? adoptedCounts.reduce((a, b) => a + b, 0) / adoptedCounts.length : null;
    const sdCount =
      adoptedCounts.length > 1 && meanCount !== null
        ? Math.sqrt(adoptedCounts.reduce((s, c) => s + (c - meanCount) ** 2, 0) / (adoptedCounts.length - 1))
        : null;
    const cfuPerMl = meanCount === null ? null : plateCfu(meanCount, sample);
    // 以均值 ± SD 给出不确定度参考区间（平行板离散）
    const cfuLow = meanCount === null || sdCount === null ? null : plateCfu(Math.max(0, meanCount - sdCount), sample);
    const cfuHigh = meanCount === null || sdCount === null ? null : plateCfu(meanCount + sdCount, sample);

    result.push({ sample, plates: rows, adoptedCounts, meanCount, sdCount, cfuPerMl, cfuCiLow: cfuLow, cfuCiHigh: cfuHigh });
  }

  // 有数据的样品排前面，其余按批号
  return result.sort((a, b) => {
    const da = a.cfuPerMl === null ? 1 : 0;
    const db = b.cfuPerMl === null ? 1 : 0;
    if (da !== db) return da - db;
    return a.sample.batchNo.localeCompare(b.sample.batchNo);
  });
}

function csvCell(v: string | number | null | undefined): string {
  const s = v === null || v === undefined ? '' : String(v);
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

/** 生成 CSV（带 BOM，Excel 中文不乱码） */
export function buildCSV(summaries: ReportSampleSummary[]): string {
  const header = [
    '样品批号', '样品名称', '培养基', '稀释度', '稀释倍数', '接种量(mL)',
    '平板编号', '平板来源', '自动计数', '复核计数', '采用计数', '状态',
    '单板换算 CFU/mL或g', '样品平均菌落数', '平行板SD', '样品结果 CFU/mL或g', '备注',
  ];
  const lines = [header.map(csvCell).join(',')];
  for (const s of summaries) {
    const med = getMedium(s.sample.mediumId);
    const dil = dilutionText(s.sample.dilutionFactor);
    for (const r of s.plates) {
      lines.push(
        [
          s.sample.batchNo,
          s.sample.productName,
          med.name,
          dil,
          s.sample.dilutionFactor,
          s.sample.volumeMl,
          r.plate.name,
          r.plate.source === 'sim' ? '仿真' : '照片导入',
          r.autoCount,
          r.reviewedCount ?? '',
          r.adoptedCount ?? '',
          r.status === 'reviewed' ? '已复核' : r.status === 'auto' ? '自动' : '未计数',
          r.cfuPerMl === null ? '' : Math.round(r.cfuPerMl),
          s.meanCount === null ? '' : s.meanCount.toFixed(1),
          s.sdCount === null ? '' : s.sdCount.toFixed(1),
          s.cfuPerMl === null ? '' : Math.round(s.cfuPerMl),
          s.sample.note ?? '',
        ]
          .map(csvCell)
          .join(','),
      );
    }
  }
  // 开头 U+FEFF BOM，保证 Excel 打开 CSV 时中文不乱码
  return '﻿' + lines.join('\r\n');
}

/** 生成自包含 HTML 检测报表（可直接打印/另存 PDF） */
export function buildHTMLReport(summaries: ReportSampleSummary[], generatedAt: number, labName = '食品微生物检测实验室'): string {
  const fmt = (n: number | null | undefined, digits = 0): string =>
    n === null || n === undefined ? '—' : n.toLocaleString('zh-CN', { maximumFractionDigits: digits, minimumFractionDigits: digits });
  const rowsHtml = summaries
    .map((s) => {
      const med = getMedium(s.sample.mediumId);
      const plateRows = s.plates
        .map(
          (r) => `<tr>
        <td>${escapeHtml(r.plate.name)}</td>
        <td>${r.plate.source === 'sim' ? '仿真' : '照片'}</td>
        <td class="num">${r.autoCount ?? '—'}</td>
        <td class="num">${r.reviewedCount ?? '—'}</td>
        <td class="num"><b>${r.adoptedCount ?? '—'}</b></td>
        <td class="num">${r.cfuPerMl === null ? '—' : fmt(r.cfuPerMl)}</td>
        <td>${r.status === 'reviewed' ? '已复核' : r.status === 'auto' ? '自动' : '未计数'}</td>
      </tr>`,
        )
        .join('');
      return `
      <section class="sample">
        <h2>${escapeHtml(s.sample.batchNo)} · ${escapeHtml(s.sample.productName)}
          <span class="tag" style="background:rgb(${med.agar.join(',')})">${escapeHtml(med.name)}</span>
          <span class="tag">稀释 ${dilutionText(s.sample.dilutionFactor)}（×${s.sample.dilutionFactor}）</span>
          <span class="tag">接种 ${s.sample.volumeMl} mL</span>
        </h2>
        <table>
          <thead><tr><th>平板</th><th>来源</th><th>自动</th><th>复核</th><th>采用</th><th>换算 CFU/mL(或g)</th><th>状态</th></tr></thead>
          <tbody>${plateRows || '<tr><td colspan="7" class="empty">暂无平板</td></tr>'}</tbody>
        </table>
        <div class="summary-line">
          平行板平均菌落数 <b>${fmt(s.meanCount, 1)}</b>（SD ${fmt(s.sdCount, 1)}，n=${s.adoptedCounts.length}）；
          样品菌落总数结果 <b class="result">${s.cfuPerMl === null ? '待计数' : `${fmt(s.cfuPerMl)} CFU/mL（或 CFU/g）`}</b>
          ${s.cfuCiLow !== null ? `（平行板离散参考区间 ${fmt(s.cfuCiLow)}–${fmt(s.cfuCiHigh)}）` : ''}
          ${s.sample.note ? `；备注：${escapeHtml(s.sample.note)}` : ''}
        </div>
      </section>`;
    })
    .join('');

  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/>
<title>菌落总数检测报表 · ${new Date(generatedAt).toLocaleString('zh-CN')}</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: "Microsoft YaHei", "PingFang SC", -apple-system, sans-serif; color: #16202b; margin: 0; padding: 32px; background: #fff; }
  .report-head { border-bottom: 3px solid #0e7490; padding-bottom: 16px; margin-bottom: 24px; display: flex; justify-content: space-between; flex-wrap: wrap; gap: 12px; }
  h1 { font-size: 24px; margin: 0 0 6px; color: #0b2233; }
  .meta { color: #46566a; font-size: 13px; }
  section.sample { margin-bottom: 28px; page-break-inside: avoid; }
  h2 { font-size: 16px; margin: 0 0 10px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .tag { font-size: 11.5px; font-weight: 600; background: #e0f2fe; color: #155e75; border-radius: 999px; padding: 2px 10px; }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  th, td { border: 1px solid #d7dee8; padding: 6px 9px; text-align: left; }
  th { background: #f2f6fa; }
  td.num, th.num { text-align: right; font-family: Consolas, monospace; }
  .empty { text-align: center; color: #7c8ca0; }
  .summary-line { margin-top: 10px; font-size: 13px; background: #f7f9fc; border-left: 4px solid #0e7490; padding: 10px 14px; border-radius: 0 8px 8px 0; }
  .result { color: #0e7490; font-size: 15px; }
  .sign { margin-top: 40px; display: flex; justify-content: space-between; color: #46566a; font-size: 13px; }
  .foot { margin-top: 26px; color: #7c8ca0; font-size: 11.5px; border-top: 1px solid #dde4ec; padding-top: 10px; }
  @media print { body { padding: 0; } }
</style></head>
<body>
  <div class="report-head">
    <div>
      <h1>菌落总数检测报表</h1>
      <div class="meta">${escapeHtml(labName)} · 依据平板计数法（稀释度换算）· 系统自动生成</div>
    </div>
    <div class="meta right">
      报表生成时间：${new Date(generatedAt).toLocaleString('zh-CN')}<br/>
      样品批次：${summaries.length} 个 · 平板：${summaries.reduce((n, s) => n + s.plates.length, 0)} 块
    </div>
  </div>
  ${rowsHtml}
  <div class="sign">
    <span>检验员（自动计数 + 人工复核）：____________</span>
    <span>审核人：____________</span>
    <span>批准日期：____________</span>
  </div>
  <div class="foot">
    说明：本表计数由浏览器端 WebGL2 成像与自研分割算法自动完成，粘连菌落经距离峰/分水岭拆分，
    并可在复核页人工增删；结果换算口径为 C×稀释倍数/接种体积。仿真测试板数据仅用于算法验证。
  </div>
</body></html>`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

export { MEDIA };

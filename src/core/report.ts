// 报表计算：按稀释度/接种量换算菌落总数（CFU/g 或 CFU/mL）

import { COLOR_CLASSES, type CountResult, type PlateRecord, type ReportRecord, type ReportRow, type Sample } from './types';

export function dilutionFactor(exponent: number): number {
  return Math.pow(10, exponent);
}

/** 单板折算：N × 稀释倍数 / 接种量(mL) */
export function cfuFromCount(count: number, exponent: number, volumeMl: number): number {
  const v = volumeMl > 0 ? volumeMl : 1;
  return (count * dilutionFactor(exponent)) / v;
}

export function formatCfu(v: number | null): string {
  if (v === null) return '—';
  if (v >= 10000) return `${(v / 10000).toFixed(2)}万`;
  return Math.round(v).toLocaleString('zh-CN');
}

export interface ReportBuildInput {
  sample: Sample;
  plates: PlateRecord[];
  results: Map<string, CountResult>;
}

/** 构建单个样品的报表行与结论 */
export function buildSampleReport(input: ReportBuildInput, reportId?: string): ReportRecord {
  const { sample, plates, results } = input;
  const rows: ReportRow[] = plates
    .slice()
    .sort((a, b) => a.label.localeCompare(b.label, 'zh-CN', { numeric: true }))
    .map((p) => {
      const r = results.get(p.id);
      const finalCount = r ? r.total : null;
      const classCounts =
        r?.classCounts ?? { white: 0, cream: 0, yellow: 0, orange: 0, pink: 0 };
      return {
        plateId: p.id,
        plateLabel: p.label,
        dilutionExponent: sample.dilutionExponent,
        dilutionFactor: dilutionFactor(sample.dilutionExponent),
        volumeMl: sample.volumeMl,
        rawCount: r?.autoSnapshot.length ?? null,
        finalCount,
        classCounts,
        cfuPerSampleG: finalCount !== null ? cfuFromCount(finalCount, sample.dilutionExponent, sample.volumeMl) : null,
        status: !r ? '未计数' : r.status === 'reviewed' ? '已复核' : '自动计数',
      };
    });

  const counted = rows.filter((r) => r.finalCount !== null);
  let conclusion = '该样品暂无已计数平板，请先在「计数」页运行自动计数。';
  if (counted.length > 0) {
    const avgCount = counted.reduce((s, r) => s + (r.finalCount ?? 0), 0) / counted.length;
    const cfu = cfuFromCount(Math.round(avgCount * 10) / 10, sample.dilutionExponent, sample.volumeMl);
    const classTotals = COLOR_CLASSES.map((c) => ({
      id: c.id,
      label: c.label,
      n: counted.reduce((s, r) => s + r.classCounts[c.id], 0),
    }));
    const classText = classTotals.filter((c) => c.n > 0).map((c) => `${c.label} ${c.n}`).join('、');
    conclusion =
      `样品「${sample.name}」（批号 ${sample.batchNo}，${sample.medium}，稀释度 10^-${sample.dilutionExponent}，` +
      `接种量 ${sample.volumeMl} mL）共 ${counted.length} 个平板，平均菌落数 ${avgCount.toFixed(1)} CFU/板，` +
      `按 N × ${dilutionFactor(sample.dilutionExponent)} ÷ ${sample.volumeMl} 换算，` +
      `菌落总数约 ${formatCfu(cfu)} CFU/g(mL)。颜色构成：${classText || '—'}。`;
  }

  return {
    id: reportId ?? `report-${sample.id}-${Date.now().toString(36)}`,
    title: `菌落总数检测报表 · ${sample.batchNo}`,
    sampleId: sample.id,
    createdAt: Date.now(),
    rows,
    conclusion,
  };
}

/** 全部样品汇总报表 */
export function buildAllSamplesReport(samples: Sample[], plates: PlateRecord[], results: Map<string, CountResult>): ReportRecord {
  const rows: ReportRow[] = [];
  for (const s of samples) {
    const ps = plates.filter((p) => p.sampleId === s.id);
    const rep = buildSampleReport({ sample: s, plates: ps, results });
    rows.push(...rep.rows);
  }
  const counted = rows.filter((r) => r.finalCount !== null);
  const conclusion = `共 ${samples.length} 个样品、${plates.length} 个平板，其中 ${counted.length} 个已计数。`;
  return {
    id: `report-all-${Date.now().toString(36)}`,
    title: `菌落总数检测汇总报表 · ${new Date().toLocaleDateString('zh-CN')}`,
    sampleId: 'all',
    createdAt: Date.now(),
    rows,
    conclusion,
  };
}

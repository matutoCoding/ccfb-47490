// 报表导出：CSV（带 BOM，Excel 中文不乱码）与文件下载

import { COLOR_CLASSES, type ReportRecord } from './types';

function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function reportToCsv(r: ReportRecord, sampleName?: string, batchNo?: string, medium?: string): string {
  const header = [
    '报表标题', '样品名称', '批号', '培养基', '平板编号', '稀释度', '稀释倍数', '接种量(mL)',
    '自动计数', '最终计数',
    ...COLOR_CLASSES.map((c) => `${c.label}菌落`),
    '折算菌落总数(CFU/g或mL)', '状态',
  ];
  const lines = [header.map(csvCell).join(',')];
  for (const row of r.rows) {
    lines.push(
      [
        r.title,
        sampleName ?? '',
        batchNo ?? '',
        medium ?? '',
        row.plateLabel,
        `10^-${row.dilutionExponent}`,
        row.dilutionFactor,
        row.volumeMl,
        row.rawCount ?? '',
        row.finalCount ?? '',
        ...COLOR_CLASSES.map((c) => row.classCounts[c.id]),
        row.cfuPerSampleG === null ? '' : Math.round(row.cfuPerSampleG),
        row.status,
      ]
        .map(csvCell)
        .join(','),
    );
  }
  lines.push('');
  lines.push(csvCell(r.conclusion));
  return '﻿' + lines.join('\r\n'); // UTF-8 BOM
}

export function downloadText(filename: string, text: string, mime = 'text/csv;charset=utf-8'): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

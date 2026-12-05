// 报表页面:汇总检测结果,导出 CSV 检测报表

import { h, clear, fmtTime } from '../dom.ts';
import { store } from '../store.ts';
import { computeCfu } from '../segment/cfu.ts';
import type { Plate } from '../types.ts';

interface Row {
  plate: Plate;
  batchNo: string;
  sampleName: string;
  medium: string;
  dilution: number;
  autoCount: number;
  finalCount: number;
  cfu: number;
  cfuLabel: string;
  countable: boolean;
  reviewed: boolean;
  elapsedMs: number;
}

function buildRows(): Row[] {
  const rows: Row[] = [];
  for (const plate of store.plates) {
    const sample = store.samples.find((s) => s.id === plate.sampleId);
    const count = store.countFor(plate.id);
    const finalCount = count?.finalCount ?? 0;
    const cfu = computeCfu({
      count: finalCount,
      dilution: sample?.dilution ?? 100,
      inoculumMl: sample?.inoculumMl ?? 1,
    });
    rows.push({
      plate,
      batchNo: sample?.batchNo ?? '—',
      sampleName: sample?.sampleName ?? '—',
      medium: sample?.medium ?? '—',
      dilution: sample?.dilution ?? 100,
      autoCount: count?.autoCount ?? 0,
      finalCount,
      cfu: cfu.cfuPerMl,
      cfuLabel: cfu.cfuLabel,
      countable: cfu.countable,
      reviewed: plate.reviewed,
      elapsedMs: count?.elapsedMs ?? 0,
    });
  }
  return rows;
}

function download(filename: string, content: string, mime: string): void {
  const blob = new Blob(['﻿' + content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename }) as HTMLAnchorElement;
  a.click();
  URL.revokeObjectURL(url);
}

function toCsv(rows: Row[]): string {
  const head = ['平板编号', '批号', '样品名称', '培养基', '稀释度', '自动计数', '复核后计数', 'CFU/mL', '是否可计数', '复核状态', '分割耗时ms', '创建时间'];
  const lines = rows.map((r) => [
    r.plate.code, r.batchNo, r.sampleName, r.medium,
    `10^-${Math.log10(r.dilution)}`, r.autoCount, r.finalCount,
    r.cfu.toFixed(0), r.countable ? '是' : '否',
    r.reviewed ? '已复核' : '待复核', r.elapsedMs.toFixed(0),
    fmtTime(r.plate.createdAt),
  ].map((v) => `"${String(v).replace(/"/g, '""')}"`).join(','));
  return [head.join(','), ...lines].join('\n');
}

export function renderReports(container: HTMLElement): void {
  clear(container);
  const rows = buildRows();
  container.append(
    h('h1', { class: 'page-title' }, '检测报表'),
    h('p', { class: 'page-sub' }, '汇总所有平板的计数与 CFU 换算结果,支持导出 CSV 与打印'),
  );

  // KPI
  const totalPlates = rows.length;
  const reviewed = rows.filter((r) => r.reviewed).length;
  const countable = rows.filter((r) => r.countable).length;
  const avgTime = totalPlates ? rows.reduce((s, r) => s + r.elapsedMs, 0) / totalPlates : 0;
  container.append(h('div', { class: 'kpi-grid', style: 'margin-bottom:18px' },
    h('div', { class: 'kpi' }, h('div', { class: 'num' }, String(totalPlates)), h('div', { class: 'lbl' }, '平板总数')),
    h('div', { class: 'kpi' }, h('div', { class: 'num' }, String(reviewed)), h('div', { class: 'lbl' }, '已复核')),
    h('div', { class: 'kpi' }, h('div', { class: 'num' }, String(countable)), h('div', { class: 'lbl' }, '落在可计数区间')),
    h('div', { class: 'kpi' }, h('div', { class: 'num' }, avgTime.toFixed(0) + 'ms'), h('div', { class: 'lbl' }, '平均单板耗时')),
  ));

  // 工具栏
  container.append(h('div', { class: 'toolbar' },
    h('button', {
      class: 'btn',
      onclick: () => download(`检测报表_${new Date().toISOString().slice(0, 10)}.csv`, toCsv(rows), 'text/csv;charset=utf-8'),
    }, '⬇ 导出 CSV 报表'),
    h('button', { class: 'btn secondary', onclick: () => window.print() }, '🖨 打印 / 另存 PDF'),
    h('div', { class: 'spacer' }),
    h('span', { class: 'muted' }, `共 ${rows.length} 条记录`),
  ));

  if (rows.length === 0) {
    container.append(h('div', { class: 'card empty' }, '暂无检测数据'));
    return;
  }

  const table = h('table', {},
    h('thead', {}, h('tr', {},
      h('th', {}, '平板'), h('th', {}, '批号/样品'), h('th', {}, '培养基'), h('th', {}, '稀释度'),
      h('th', {}, '自动'), h('th', {}, '复核后'), h('th', {}, 'CFU/mL'), h('th', {}, '状态'), h('th', {}, '耗时'),
    )),
    h('tbody', {}),
  );
  const tbody = table.querySelector('tbody')!;
  for (const r of rows) {
    tbody.append(h('tr', {},
      h('td', { class: 'mono' }, r.plate.code),
      h('td', {}, h('div', {}, r.batchNo), h('div', { class: 'muted', style: 'font-size:11px' }, r.sampleName)),
      h('td', { style: 'font-size:12px' }, r.medium),
      h('td', {}, `10^-${Math.log10(r.dilution)}`),
      h('td', { class: 'mono' }, String(r.autoCount)),
      h('td', { class: 'mono', style: 'font-weight:700;color:var(--accent)' }, String(r.finalCount)),
      h('td', { class: 'mono', style: 'font-size:12px' }, r.cfu.toFixed(0)),
      h('td', {},
        r.reviewed ? h('span', { class: 'tag green' }, '已复核') : h('span', { class: 'tag gray' }, '待复核'),
        ' ',
        r.countable ? h('span', { class: 'tag blue' }, '可计数') : h('span', { class: 'tag amber' }, '超范围'),
      ),
      h('td', { class: 'muted mono' }, r.elapsedMs.toFixed(0) + 'ms'),
    ));
  }
  container.append(h('div', { class: 'card' }, table));
}

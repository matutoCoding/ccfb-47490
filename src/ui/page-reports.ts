// 页面 6：检测报表（按稀释度换算菌落总数、CSV 导出、打印、快照存档）

import type { PageMount } from './context';
import { esc, toast, fmtTime } from './components';
import { buildAllSamplesReport, buildSampleReport, formatCfu } from '../core/report';
import { downloadText } from '../core/exporters';
import { COLOR_CLASSES, type CountResult, type PlateRecord, type ReportRecord, type Sample } from '../core/types';

function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const mountReports: PageMount = (container, ctx, param) => {
  let alive = true;
  let samples: Sample[] = [];
  let plates: PlateRecord[] = [];
  let resultsMap = new Map<string, CountResult>();
  let scope: string = param && param !== 'all' ? param : 'all';
  let current: ReportRecord | null = null;

  container.innerHTML = `
    <div class="page-head">
      <div>
        <h2>检测报表</h2>
        <p class="page-desc">按样品批号汇总各平板计数，依稀释度与接种量换算菌落总数（CFU/g 或 CFU/mL），可导出 CSV 或打印归档。</p>
      </div>
      <div class="head-actions">
        <select id="report-scope" class="plate-select" style="min-width:260px"></select>
        <button class="btn btn-secondary" id="btn-csv">⬇ 导出 CSV</button>
        <button class="btn btn-secondary" id="btn-print">🖨 打印 / PDF</button>
        <button class="btn btn-primary" id="btn-save-report">💾 存档报表</button>
      </div>
    </div>
    <div class="report-toolbar card-light">
      <span class="muted" id="report-meta"></span>
      <button class="btn btn-sm btn-ghost" id="btn-go-bench">→ 去运行 50 板自检并写入数据</button>
    </div>
    <div id="report-print-area" class="report-print"></div>
    <div class="card saved-reports-card">
      <div class="card-h"><h3>已存档报表</h3></div>
      <div id="saved-reports" class="saved-list"><span class="muted pad">暂无存档</span></div>
    </div>`;

  const scopeSel = container.querySelector<HTMLSelectElement>('#report-scope')!;
  scopeSel.addEventListener('change', () => { scope = scopeSel.value; renderReport(); });
  container.querySelector('#btn-csv')!.addEventListener('click', exportCsv);
  container.querySelector('#btn-print')!.addEventListener('click', () => window.print());
  container.querySelector('#btn-save-report')!.addEventListener('click', async () => {
    if (!current) return;
    await ctx.repo.saveReport(current);
    toast('报表快照已存入 IndexedDB', 'ok');
    loadSaved();
  });
  container.querySelector('#btn-go-bench')!.addEventListener('click', () => ctx.navigate('#/count'));

  function renderReport(): void {
    if (scope === 'all') {
      current = buildAllSamplesReport(samples, plates, resultsMap);
    } else {
      const s = samples.find((x) => x.id === scope);
      if (!s) { current = buildAllSamplesReport(samples, plates, resultsMap); }
      else {
        const ps = plates.filter((p) => p.sampleId === s.id);
        current = buildSampleReport({ sample: s, plates: ps, results: resultsMap });
      }
    }
    const area = container.querySelector('#report-print-area')!;
    const counted = current.rows.filter((r) => r.finalCount !== null).length;
    container.querySelector('#report-meta')!.textContent =
      `报表生成时间 ${fmtTime(current.createdAt)} · ${current.rows.length} 个平板 · ${counted} 个已有计数结果`;

    // 按样品分组渲染
    const groups = new Map<string, ReportRecord['rows']>();
    for (const row of current.rows) {
      const key = plates.find((p) => p.id === row.plateId)?.sampleId ?? 'unknown';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(row);
    }
    const sampleById = new Map(samples.map((s) => [s.id, s]));

    area.innerHTML = `
      <div class="report-doc">
        <div class="report-header">
          <div class="report-brand">
            <div class="report-logo">◉</div>
            <div>
              <h1>食品微生物菌落总数检测报表</h1>
              <div class="report-org">ColonyScope 培养皿菌落成像计数系统 · 自动分割 + 人工复核</div>
            </div>
          </div>
          <div class="report-no">报表编号：${esc(current.id.slice(-10).toUpperCase())}</div>
        </div>
        <div class="report-info-grid">
          <div><span>报表标题：</span><b>${esc(current.title)}</b></div>
          <div><span>生成时间：</span>${fmtTime(current.createdAt)}</div>
          <div><span>检测依据：</span>GB 4789.2 菌落总数测定（稀释平板计数法）</div>
          <div><span>检验员：</span>____________　　复核员：____________</div>
        </div>
        ${[...groups.entries()].map(([sid, rows]) => {
          const s = sampleById.get(sid);
          return `
          <div class="report-sample-block">
            <div class="report-sample-h">
              <b>样品：${esc(s?.name ?? sid)}</b>
              批号 <code>${esc(s?.batchNo ?? '—')}</code>
              培养基 ${esc(s?.medium ?? '—')}
              稀释度 10^-${s?.dilutionExponent ?? '?'}
              接种量 ${s?.volumeMl ?? 1} mL
            </div>
            <table class="tbl report-table">
              <thead><tr>
                <th>平板编号</th><th>稀释倍数</th><th>接种量</th><th>自动计数</th><th>最终计数</th>
                ${COLOR_CLASSES.map((c) => `<th>${c.label}</th>`).join('')}
                <th>折算 CFU/g(mL)</th><th>状态</th>
              </tr></thead>
              <tbody>
                ${rows.map((r) => `<tr>
                  <td class="strong">${esc(r.plateLabel)}</td>
                  <td>1:${r.dilutionFactor}</td>
                  <td>${r.volumeMl} mL</td>
                  <td>${r.rawCount ?? '—'}</td>
                  <td class="strong">${r.finalCount ?? '—'}</td>
                  ${COLOR_CLASSES.map((c) => `<td>${r.classCounts[c.id] || ''}</td>`).join('')}
                  <td class="num-ok strong">${r.cfuPerSampleG === null ? '—' : formatCfu(r.cfuPerSampleG)}</td>
                  <td>${esc(r.status)}</td>
                </tr>`).join('')}
              </tbody>
            </table>
            <div class="report-conclusion">${esc(buildGroupConclusion(s, rows))}</div>
          </div>`;
        }).join('')}
        <div class="report-footer">
          <span>注：CFU/g(mL) = 平板最终菌落数 × 稀释倍数 ÷ 接种量(mL)；报表数据来自 IndexedDB 本地存储，可追溯复核事件。</span>
        </div>
      </div>`;
  }

  function buildGroupConclusion(s: Sample | undefined, rows: ReportRecord['rows']): string {
    const counted = rows.filter((r) => r.finalCount !== null);
    if (!s || counted.length === 0) return '本组暂无计数数据。';
    const avg = counted.reduce((sum, r) => sum + (r.finalCount ?? 0), 0) / counted.length;
    const cfu = (avg * Math.pow(10, s.dilutionExponent)) / (s.volumeMl > 0 ? s.volumeMl : 1);
    return `结论：本组 ${counted.length} 个平板平均菌落数 ${avg.toFixed(1)} CFU/板，换算菌落总数约 ${formatCfu(cfu)} CFU/g(mL)。`;
  }

  function exportCsv(): void {
    if (!current) return;
    const lines: string[] = [];
    lines.push([
      '报表标题', '样品名称', '批号', '培养基', '平板编号', '稀释度', '稀释倍数', '接种量(mL)',
      '自动计数', '最终计数', ...COLOR_CLASSES.map((c) => `${c.label}菌落`), '折算CFU/g(mL)', '状态',
    ].map(csvCell).join(','));
    for (const row of current.rows) {
      const p = plates.find((x) => x.id === row.plateId);
      const s = samples.find((x) => x.id === p?.sampleId);
      lines.push([
        current.title, s?.name ?? '', s?.batchNo ?? '', s?.medium ?? '', row.plateLabel,
        `10^-${row.dilutionExponent}`, row.dilutionFactor, row.volumeMl,
        row.rawCount ?? '', row.finalCount ?? '',
        ...COLOR_CLASSES.map((c) => row.classCounts[c.id]),
        row.cfuPerSampleG === null ? '' : Math.round(row.cfuPerSampleG), row.status,
      ].map(csvCell).join(','));
    }
    lines.push('');
    lines.push(csvCell(current.conclusion));
    const name = scope === 'all' ? '菌落总数汇总报表' : `检测报表_${samples.find((s) => s.id === scope)?.batchNo ?? scope}`;
    downloadText(`${name}.csv`, '﻿' + lines.join('\r\n'));
    toast('CSV 已导出（UTF-8 BOM，Excel 可直接打开）', 'ok');
  }

  async function loadSaved(): Promise<void> {
    const reports = await ctx.repo.listReports();
    if (!alive || !container.isConnected) return;
    const box = container.querySelector('#saved-reports')!;
    if (!reports.length) { box.innerHTML = '<span class="muted pad">暂无存档</span>'; return; }
    box.innerHTML = reports
      .map((r) => `<div class="saved-item" data-id="${esc(r.id)}">
        <div><b>${esc(r.title)}</b><div class="muted">${fmtTime(r.createdAt)} · ${r.rows.length} 行</div></div>
        <div class="saved-actions">
          <button class="btn btn-sm btn-ghost act-view" data-id="${esc(r.id)}">查看</button>
          <button class="btn btn-sm btn-danger-ghost act-del" data-id="${esc(r.id)}">删除</button>
        </div></div>`)
      .join('');
    box.querySelectorAll('.act-view').forEach((b) =>
      b.addEventListener('click', () => {
        const r = reports.find((x) => x.id === (b as HTMLElement).dataset.id)!;
        current = r;
        renderSavedReport(r);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }),
    );
    box.querySelectorAll('.act-del').forEach((b) =>
      b.addEventListener('click', async () => {
        await ctx.repo.deleteReport((b as HTMLElement).dataset.id!);
        toast('报表快照已删除', 'ok');
        loadSaved();
      }),
    );
  }

  function renderSavedReport(r: ReportRecord): void {
    const area = container.querySelector('#report-print-area')!;
    area.innerHTML = `<div class="report-doc"><div class="report-header"><div><h1>${esc(r.title)}</h1><div class="report-org">存档快照 · ${fmtTime(r.createdAt)}</div></div></div>
      <table class="tbl report-table"><thead><tr><th>平板</th><th>稀释度</th><th>自动</th><th>最终</th><th>折算</th><th>状态</th></tr></thead>
      <tbody>${r.rows.map((row) => `<tr><td>${esc(row.plateLabel)}</td><td>1:${row.dilutionFactor}</td><td>${row.rawCount ?? '—'}</td><td>${row.finalCount ?? '—'}</td><td>${row.cfuPerSampleG === null ? '—' : formatCfu(row.cfuPerSampleG)}</td><td>${esc(row.status)}</td></tr>`).join('')}</tbody></table>
      <div class="report-conclusion">${esc(r.conclusion)}</div></div>`;
  }

  async function init(): Promise<void> {
    [samples, plates] = await Promise.all([ctx.repo.listSamples(), ctx.repo.listPlates()]);
    const rs = await ctx.repo.listResults();
    resultsMap = new Map(rs.map((r) => [r.plateId, r]));
    if (!alive || !container.isConnected) return;
    scopeSel.innerHTML = `<option value="all">全部样品（汇总）</option>` +
      samples.map((s) => `<option value="${esc(s.id)}">${esc(s.batchNo)} · ${esc(s.name)}</option>`).join('');
    if (scope !== 'all' && !samples.some((s) => s.id === scope)) scope = 'all';
    scopeSel.value = scope;
    renderReport();
    loadSaved();
  }

  void init();
  return () => { alive = false; };
};

/** 检测报表页：样品/平板汇总、稀释换算、CSV/HTML 导出、50 板 WebGL 精度验证 */
import type { AppContext, PageResult } from '../app';
import { h, toast, downloadText } from '../dom';
import { buildReportData, buildCSV, buildHTMLReport, dilutionText } from '../../core/report';
import { getMedium } from '../../core/media';
import { runBrowserBenchmark } from '../../services/browserEval';
import { batchCountPlates } from '../../services/batchCount';
import type { BenchmarkSummary } from '../../core/types';

export function renderReportsPage(ctx: AppContext): PageResult {
  const root = h('div', {});
  let scopeId = 'all';
  let evalSummary: BenchmarkSummary | null = null;
  let evalRunning = false;
  let batchRunning = false;
  let cancelBatch = false;

  const scopeSelect = h('select', {
    style: { width: 'auto', minWidth: '220px' },
    onChange: () => {
      scopeId = scopeSelect.value;
      renderReport();
    },
  }, h('option', { value: 'all' }, '全部样品'), ...ctx.data.samples.map((s) => h('option', { value: s.id }, `${s.batchNo} · ${s.productName}`))) as HTMLSelectElement;

  const csvBtn = h('button', { class: 'btn btn-primary', onClick: () => exportCSV() }, '📄 导出 CSV');
  const htmlBtn = h('button', { class: 'btn', onClick: () => exportHTML(false) }, '🌐 导出 HTML 报表');
  const printBtn = h('button', { class: 'btn', onClick: () => exportHTML(true) }, '🖨 打印 / PDF');
  const batchBtn = h('button', {
    class: 'btn btn-accent',
    onClick: () => void runBatchCount(),
  }, '⚙ 一键批量计数');
  const evalBtn = h('button', {
    class: 'btn',
    onClick: () => void runEval(),
  }, '🎯 运行 50 板精度评估（WebGL）');

  const head = h('div', { class: 'page-head' },
    h('div', {},
      h('h1', { class: 'page-title' }, '📊 检测报表'),
      h('div', { class: 'page-sub' }, '按稀释度与接种量换算菌落总数（CFU/mL 或 CFU/g），支持 CSV（Excel）与自包含 HTML 报表导出；右侧可对 50 块仿真板跑真实 WebGL 链路精度验证。'),
    ),
    h('div', { class: 'page-actions no-print' }, scopeSelect, batchBtn, evalBtn, csvBtn, htmlBtn, printBtn),
  );

  const evalCard = h('div', { class: 'card', style: { marginBottom: '16px' } });
  const reportArea = h('div', {});

  root.append(head, evalCard, reportArea);

  function currentSummaries() {
    const all = buildReportData(ctx.data.samples, ctx.data.plates, ctx.data.counts);
    return scopeId === 'all' ? all : all.filter((s) => s.sample.id === scopeId);
  }

  function exportCSV(): void {
    const summaries = currentSummaries();
    if (!summaries.length) {
      toast('没有可导出的样品数据', 'warn');
      return;
    }
    downloadText(`菌落总数检测报表_${dateStamp()}.csv`, buildCSV(summaries), 'text/csv;charset=utf-8');
    toast('CSV 已导出', 'ok');
  }

  function exportHTML(print: boolean): void {
    const summaries = currentSummaries();
    if (!summaries.length) {
      toast('没有可导出的样品数据', 'warn');
      return;
    }
    const html = buildHTMLReport(summaries, Date.now());
    if (print) {
      const w = window.open('', '_blank');
      if (!w) {
        toast('浏览器拦截了新窗口，请允许弹窗后重试', 'err');
        return;
      }
      w.document.write(html);
      w.document.close();
      w.focus();
      setTimeout(() => {
        try {
          w.print();
        } catch {
          /* ignore */
        }
      }, 350);
    } else {
      downloadText(`菌落总数检测报表_${dateStamp()}.html`, html, 'text/html;charset=utf-8');
      toast('HTML 报表已导出', 'ok');
    }
  }

  async function runBatchCount(): Promise<void> {
    if (batchRunning) return;
    const plates = scopeId === 'all' ? ctx.data.plates : ctx.data.plates.filter((p) => p.sampleId === scopeId);
    if (!plates.length) {
      toast('当前范围内没有平板', 'warn');
      return;
    }
    if (ctx.data.counts.length === 0 && !ctx.data.plates.some((p) => p.isTestSet)) {
      // 允许继续
    }
    batchRunning = true;
    cancelBatch = false;
    batchBtn.disabled = true;
    batchBtn.textContent = '批量计数中…';
    renderEvalShell('批量计数', 0, plates.length, '准备中…');
    const result = await batchCountPlates(
      plates,
      (p) => renderEvalShell('批量计数', p.done, p.total, `${p.name} → ${p.count} 个（${p.ms.toFixed(0)}ms, ${p.backend}）`),
      () => cancelBatch,
    );
    batchRunning = false;
    batchBtn.disabled = false;
    batchBtn.textContent = '⚙ 一键批量计数';
    if (result.failed.length) toast(`${result.records.length} 块完成，${result.failed.length} 块失败`, 'warn', 5000);
    else toast(`批量计数完成：${result.records.length} 块，用时 ${(result.totalMs / 1000).toFixed(1)}s`, 'ok', 4200);
    await ctx.reload();
  }

  async function runEval(): Promise<void> {
    if (evalRunning) return;
    const testPlates = ctx.data.plates.filter((p) => p.isTestSet).sort((a, b) => a.id.localeCompare(b.id));
    if (testPlates.length === 0) {
      toast('测试集不存在，请先到平板页生成 50 块测试板', 'warn');
      return;
    }
    evalRunning = true;
    evalBtn.disabled = true;
    evalBtn.textContent = '评估中…';
    renderEvalShell('50 板 WebGL 精度评估', 0, testPlates.length, '初始化…');
    try {
      const summaries = await runBrowserBenchmark(testPlates, ['bottom'], (done, total, plateId, _mode, backend) => {
        renderEvalShell('50 板 WebGL 精度评估', done, total, `${plateId}（${backend}）`);
      });
      evalSummary = summaries[0];
      renderEvalResult(evalSummary);
      const s = evalSummary;
      const pass = s.overallRelError < 0.05 && s.maxSegmentMs < 2000;
      toast(`评估完成：合计误差 ${(s.overallRelError * 100).toFixed(2)}%，逐板≤5% 共 ${s.platesWithin5Pct}/50，最大分割 ${s.maxSegmentMs.toFixed(0)}ms`, pass ? 'ok' : 'warn', 6000);
    } catch (err) {
      console.error(err);
      evalCard.replaceChildren(h('div', { class: 'card-title' }, '🎯 50 板精度评估'), h('div', { class: 'badge badge-red' }, '评估失败：' + String(err)));
      toast('精度评估失败：' + String(err), 'err');
    } finally {
      evalRunning = false;
      evalBtn.disabled = false;
      evalBtn.textContent = '🎯 运行 50 板精度评估（WebGL）';
    }
  }

  function renderEvalShell(title: string, done: number, total: number, label: string): void {
    const pct = total ? Math.round((done / total) * 100) : 0;
    evalCard.replaceChildren(
      h('div', { class: 'card-title' }, '🎯 算法验证', h('span', { class: 'hint' }, title)),
      h('div', { class: 'flex', style: { justifyContent: 'space-between', marginBottom: '8px' } },
        h('span', { class: 'small muted' }, label),
        h('span', { class: 'mono small' }, `${done}/${total}（${pct}%）`),
      ),
      h('div', { class: 'progress' }, h('div', { style: { width: `${pct}%` } })),
    );
  }

  function renderEvalResult(s: BenchmarkSummary): void {
    const passBatch = s.overallRelError < 0.05;
    const passTime = s.maxSegmentMs < 2000;
    const rows = s.perPlate.map((p) =>
      h('tr', {},
        h('td', { class: 'mono' }, p.plateId),
        h('td', { class: 'num' }, String(p.trueCount)),
        h('td', { class: 'num' }, String(p.estCount)),
        h('td', { class: 'num' },
          h('span', { class: `badge ${p.relError <= 0.05 ? 'badge-green' : p.relError <= 0.1 ? 'badge-amber' : 'badge-red'}` }, `${(p.relError * 100).toFixed(1)}%`)),
        h('td', { class: 'num small' }, `${p.fp}/${p.fn}`),
        h('td', { class: 'num small mono' }, `${p.segmentMs.toFixed(0)}ms`),
      ),
    );
    const table = h('details', { class: 'mt-12' },
      h('summary', { style: { cursor: 'pointer', fontWeight: 700, marginBottom: '8px' } }, `逐板明细（${s.plates} 块，点击展开）`),
      h('div', { class: 'table-wrap', style: { maxHeight: '360px', overflowY: 'auto' } },
        h('table', { class: 'data' },
          h('thead', {}, h('tr', {}, h('th', {}, '平板'), h('th', { class: 'num' }, '真值'), h('th', { class: 'num' }, '检出'), h('th', { class: 'num' }, '相对误差'), h('th', { class: 'num' }, 'FP/FN'), h('th', { class: 'num' }, '分割耗时'))),
          h('tbody', {}, ...rows),
        ),
      ),
    );

    evalCard.replaceChildren(
      h('div', { class: 'card-title' }, '🎯 50 板 WebGL 链路精度评估',
        h('span', { class: 'hint' }, `模式：${s.mode === 'bottom' ? '底光' : s.mode} · 浏览器真实渲染 + 分割`)),
      h('div', { class: 'grid grid-4' },
        evalStat('合计计数误差', `${(s.overallRelError * 100).toFixed(2)}%`, passBatch ? 'good' : 'bad', `真值 ${s.totalTrue} / 检出 ${s.totalEst}`),
        evalStat('逐板 ≤5%', `${s.platesWithin5Pct}/${s.plates}`, s.platesWithin5Pct >= 40 ? 'good' : 'warn', `平均逐板误差 ${(s.meanPlateRelError * 100).toFixed(1)}% · 最大 ${(s.maxPlateRelError * 100).toFixed(1)}%`),
        evalStat('分割耗时', `最大 ${s.maxSegmentMs.toFixed(0)}ms`, passTime ? 'good' : 'bad', `平均 ${s.meanSegmentMs.toFixed(0)}ms（预算 2000ms）`),
        evalStat('匹配质量', `${(s.meanPrecision * 100).toFixed(0)}% / ${(s.meanRecall * 100).toFixed(0)}%`, '', `平均中心偏差 ${s.meanCenterDist.toFixed(1)}px`),
      ),
      h('div', { class: 'flex mt-8', style: { gap: '8px', flexWrap: 'wrap' } },
        h('span', { class: `badge ${passBatch ? 'badge-green' : 'badge-red'}` }, passBatch ? '✔ 批次误差 < 5% 达标' : '✘ 批次误差超标'),
        h('span', { class: `badge ${passTime ? 'badge-green' : 'badge-red'}` }, passTime ? '✔ 单板 < 2s 达标' : '✘ 耗时超标'),
        h('span', { class: 'badge badge-gray' }, '注：少量高粘连密集板误差偏大，可在复核页人工校正后作为采用值'),
      ),
      table,
    );
  }

  function evalStat(label: string, value: string, cls: string, sub: string): HTMLElement {
    return h('div', { class: `stat ${cls}` }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), h('div', { class: 'sub' }, sub));
  }

  function renderReport(): void {
    reportArea.replaceChildren();
    const summaries = currentSummaries();
    const totalPlates = summaries.reduce((n, s) => n + s.plates.length, 0);
    const counted = summaries.reduce((n, s) => n + s.plates.filter((r) => r.adoptedCount !== null).length, 0);
    const reviewed = summaries.reduce((n, s) => n + s.plates.filter((r) => r.status === 'reviewed').length, 0);

    reportArea.append(
      h('div', { class: 'grid grid-4', style: { marginBottom: '16px' } },
        stat('样品批次', String(summaries.length)),
        stat('平板总数', String(totalPlates)),
        stat('已计数', `${counted}/${totalPlates}`, counted === totalPlates && totalPlates > 0 ? 'good' : 'warn'),
        stat('已人工复核', String(reviewed)),
      ),
    );

    if (summaries.length === 0 || totalPlates === 0) {
      reportArea.append(h('div', { class: 'card' }, h('div', { class: 'empty' },
        h('div', { class: 'big' }, '📊'), h('h3', {}, '暂无报表数据'),
        h('p', { class: 'muted' }, '请先在"平板"页生成测试集或导入照片，然后点击"一键批量计数"。'),
        h('button', { class: 'btn btn-primary mt-12', onClick: () => ctx.go('plates') }, '前往平板页 →'),
      )));
      return;
    }

    for (const s of summaries) {
      const med = getMedium(s.sample.mediumId);
      const card = h('div', { class: 'card' });
      card.append(
        h('div', { class: 'card-title' },
          `🧪 ${s.sample.batchNo} · ${s.sample.productName}`,
          h('span', { class: 'badge badge-cyan' }, med.name),
          h('span', { class: 'badge badge-gray' }, `稀释 ${dilutionText(s.sample.dilutionFactor)} ×${s.sample.dilutionFactor}`),
          h('span', { class: 'badge badge-gray' }, `接种 ${s.sample.volumeMl}mL`),
        ),
      );

      const rows = s.plates.map((r) =>
        h('tr', {},
          h('td', {}, r.plate.name, r.plate.isTestSet ? h('span', { class: 'badge badge-cyan mt-8', style: { marginLeft: '6px' } }, '测试') : null),
          h('td', {}, r.plate.source === 'sim' ? '仿真' : '照片'),
          h('td', { class: 'num' }, r.autoCount ?? '—'),
          h('td', { class: 'num' }, r.reviewedCount ?? '—'),
          h('td', { class: 'num', style: { fontWeight: 800 } }, r.adoptedCount ?? '—'),
          h('td', { class: 'num mono' }, r.cfuPerMl === null ? '—' : Math.round(r.cfuPerMl).toLocaleString()),
          h('td', {}, h('span', { class: `badge ${r.status === 'reviewed' ? 'badge-green' : r.status === 'auto' ? 'badge-blue' : 'badge-gray'}` },
            r.status === 'reviewed' ? '已复核' : r.status === 'auto' ? '自动' : '未计数')),
          h('td', {}, h('div', { class: 'row-actions' },
            h('button', { class: 'btn btn-sm', onClick: () => ctx.go(`count/${r.plate.id}`) }, '计数'),
            h('button', { class: 'btn btn-sm', onClick: () => ctx.go(`review/${r.plate.id}`) }, '复核'),
          )),
        ),
      );
      card.append(
        h('div', { class: 'table-wrap' },
          h('table', { class: 'data' },
            h('thead', {}, h('tr', {},
              h('th', {}, '平板'), h('th', {}, '来源'), h('th', { class: 'num' }, '自动数'), h('th', { class: 'num' }, '复核数'),
              h('th', { class: 'num' }, '采用数'), h('th', { class: 'num' }, 'CFU/mL(或g)'), h('th', {}, '状态'), h('th', {}, '操作'),
            )),
            h('tbody', {}, ...rows),
          ),
        ),
        h('div', { class: 'flex mt-12', style: { gap: '18px', flexWrap: 'wrap', background: 'var(--bg-soft)', padding: '12px 14px', borderRadius: '8px' } },
          h('span', { class: 'small' }, `平行板平均菌落：`, h('b', { class: 'mono' }, s.meanCount === null ? '—' : s.meanCount.toFixed(1)), `（SD ${s.sdCount === null ? '—' : s.sdCount.toFixed(1)}，n=${s.adoptedCounts.length}）`),
          h('span', { class: 'small' }, '样品结果：',
            h('span', { style: { color: 'var(--brand-dark)', fontWeight: 800, fontSize: '15px' } },
              s.cfuPerMl === null ? '待计数' : `${Math.round(s.cfuPerMl).toLocaleString()} CFU/mL（或 CFU/g）`),
          ),
          s.cfuCiLow !== null ? h('span', { class: 'small muted' }, `离散区间 ${Math.round(s.cfuCiLow!).toLocaleString()}–${Math.round(s.cfuCiHigh!).toLocaleString()}`) : null,
          s.sample.note ? h('span', { class: 'small muted' }, `备注：${s.sample.note}`) : null,
        ),
      );
      reportArea.append(card);
    }
  }

  function stat(label: string, value: string, cls = ''): HTMLElement {
    return h('div', { class: `stat ${cls}` }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value));
  }

  function dateStamp(): string {
    const d = new Date();
    return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
  }

  // 初始评估卡片占位
  evalCard.append(h('div', { class: 'card-title' }, '🎯 算法验证'),
    h('p', { class: 'small muted', style: { margin: 0 } }, '点击"运行 50 板精度评估（WebGL）"，将在浏览器内用真实 WebGL2 成像链路对 50 块确定性测试板逐板计数并与真值比对；也可运行 `npm run benchmark` 在 Node 侧复现。'));

  renderReport();

  return { el: root };
}

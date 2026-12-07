// 页面 4：自动计数工作台 + 50 板基准自检

import type { AppCtx, PageMount } from './context';
import { esc, toast, progressBar } from './components';
import { PlateViewer } from './viewer';
import { runBenchmarkMode } from '../core/benchmark';
import { paramsForMode, type SegmentResult } from '../core/segment';
import { makeResult } from '../core/analysis';
import { COLOR_CLASSES, LIGHT_MODES, type BenchReport, type LightMode, type PlateRecord } from '../core/types';

export const mountCount: PageMount = (container, ctx, param) => {
  let alive = true;
  let plates: PlateRecord[] = [];
  let currentId: string | null = param ?? ctx.selectedPlateId;
  let viewer: PlateViewer | null = null;
  let busy = false;
  let benchMode: LightMode = 'back';

  container.innerHTML = `
    <div class="page-head">
      <div>
        <h2>菌落计数</h2>
        <p class="page-desc">选择平板与打光模式，自动分割、粘连拆分、颜色/大小分类；单板目标耗时 &lt; 2 秒，仿真 50 板计数误差 &lt; 5%。</p>
      </div>
      <div class="head-actions">
        <label class="check-line"><input type="checkbox" id="chk-labels" /> 显示编号</label>
        <button class="btn btn-primary" id="btn-run">▶ 开始自动计数</button>
      </div>
    </div>

    <div class="count-layout">
      <div class="card viewer-card">
        <div class="viewer-toolbar">
          <select id="plate-select" class="plate-select"></select>
          <div class="segmented" id="mode-seg">
            ${LIGHT_MODES.map((m) => `<button class="seg-btn" data-mode="${m.id}" title="${esc(m.hint)}">${m.label}</button>`).join('')}
          </div>
        </div>
        <div class="viewer-stage" id="viewer-stage"></div>
        <div class="viewer-foot" id="count-foot"><span class="muted">选择平板后自动计数</span></div>
      </div>

      <aside class="side-panel count-side">
        <div class="card result-card" id="result-card">
          <div class="result-total-row">
            <div>
              <div class="result-total" id="res-total">–</div>
              <div class="muted">检出菌落总数（个）</div>
            </div>
            <div class="sla-badge" id="sla-badge"><span class="sla-ms" id="res-ms">–</span><span>单板耗时</span></div>
          </div>
          <div class="result-meta" id="result-meta"></div>
          <div class="class-breakdown" id="class-breakdown"></div>
          <div class="size-breakdown" id="size-breakdown"></div>
          <div class="card-actions" style="margin-top:12px">
            <button class="btn btn-secondary btn-block" id="btn-to-review">送入复核 →</button>
          </div>
        </div>
        <div class="card">
          <div class="card-h"><h3>检出菌落清单</h3><span class="muted" id="col-list-count"></span></div>
          <div class="col-list" id="col-list"><div class="muted pad">暂无数据</div></div>
        </div>
      </aside>
    </div>

    <div class="card bench-card">
      <div class="card-h">
        <h3>🧪 50 板基准自检（仿真测试集，真值已知）</h3>
        <div class="bench-controls">
          <div class="segmented seg-sm" id="bench-mode-seg">
            <button class="seg-btn active" data-mode="back">底光</button>
            <button class="seg-btn" data-mode="dark">暗场</button>
            <button class="seg-btn" data-mode="top">顶光</button>
          </div>
          <button class="btn btn-primary" id="btn-bench">运行 50 板自检</button>
        </div>
      </div>
      <div id="bench-progress" class="bench-progress hidden">${progressBar(0)}<span id="bench-progress-text">准备中…</span></div>
      <div class="bench-stats" id="bench-stats"><div class="muted pad">点击「运行 50 板自检」，将逐板执行 WebGL2 成像 → 分割 → 与真值匹配评分；结果同时写入 IndexedDB，可直接生成报表。</div></div>
      <div class="table-wrap bench-table-wrap">
        <table class="tbl tbl-sm" id="bench-table">
          <thead><tr><th>板号</th><th>样品</th><th>剖面</th><th>真值</th><th>检出</th><th>误差</th><th>TP</th><th>FP</th><th>FN</th><th>渲染ms</th><th>分割ms</th></tr></thead>
          <tbody id="bench-tbody"></tbody>
        </table>
      </div>
    </div>`;

  const stage = container.querySelector<HTMLElement>('#viewer-stage')!;
  viewer = new PlateViewer(stage, {
    onPick: (p) => {
      if (p.colony) {
        viewer?.setSelected(p.colony.id);
        const row = container.querySelector(`.col-row[data-cid="${CSS.escape(p.colony.id)}"]`);
        row?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        container.querySelectorAll('.col-row').forEach((r) => r.classList.toggle('active', r.getAttribute('data-cid') === p.colony!.id));
      }
    },
  });

  const select = container.querySelector<HTMLSelectElement>('#plate-select')!;
  const seg = container.querySelector('#mode-seg')!;
  const benchSeg = container.querySelector('#bench-mode-seg')!;
  const chkLabels = container.querySelector<HTMLInputElement>('#chk-labels')!;

  function syncModeUI(): void {
    seg.querySelectorAll<HTMLButtonElement>('.seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.mode === ctx.mode));
  }
  seg.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.seg-btn');
    if (!btn || busy) return;
    ctx.setMode(btn.dataset.mode as LightMode);
    syncModeUI();
    runCurrent();
  });
  benchSeg.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.seg-btn');
    if (!btn) return;
    benchMode = btn.dataset.mode as LightMode;
    benchSeg.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
  });
  chkLabels.addEventListener('change', () => viewer?.setShowLabels(chkLabels.checked));
  select.addEventListener('change', () => { currentId = select.value; ctx.setSelectedPlate(currentId); runCurrent(); });
  container.querySelector('#btn-run')!.addEventListener('click', () => runCurrent(true));
  container.querySelector('#btn-to-review')!.addEventListener('click', () => {
    if (!currentId) return;
    ctx.setSelectedPlate(currentId);
    ctx.navigate(`#/review/${currentId}`);
  });
  container.querySelector('#btn-bench')!.addEventListener('click', () => runBench());

  function renderResultPanel(analyzed: Awaited<ReturnType<AppCtx['analyzePlate']>>): void {
    const r = analyzed.result;
    container.querySelector('#res-total')!.textContent = String(r.total);
    container.querySelector('#res-ms')!.textContent = `${r.totalMs} ms`;
    const sla = container.querySelector('#sla-badge')!;
    sla.className = `sla-badge ${r.totalMs < 2000 ? 'sla-ok' : 'sla-bad'}`;
    sla.innerHTML = `<span class="sla-ms">${r.totalMs} ms</span><span>${r.totalMs < 2000 ? '✓ ＜2s 达标' : '超过 2s'}</span>`;
    container.querySelector('#result-meta')!.innerHTML =
      `<span>模式 <b>${LIGHT_MODES.find((m) => m.id === r.mode)?.label}</b></span>` +
      `<span>分割 ${r.segmentMs} ms</span><span>图像 ${r.width}×${r.height}</span>`;
    const maxClass = Math.max(1, ...COLOR_CLASSES.map((c) => r.classCounts[c.id]));
    container.querySelector('#class-breakdown')!.innerHTML =
      `<div class="break-title">按颜色分类</div>` +
      COLOR_CLASSES.map((c) => {
        const n = r.classCounts[c.id];
        return `<div class="break-row"><span class="break-label"><i class="swatch" style="background:${c.swatch}"></i>${c.label}</span>
          <div class="break-track"><div class="break-fill" style="width:${(n / maxClass) * 100}%;background:${c.swatch}"></div></div>
          <b class="break-num">${n}</b></div>`;
      }).join('');
    const sizeMeta: [string, string, number][] = [['small', '小 ≤2.2mm', r.sizeCounts.small], ['medium', '中 2.2–4.5mm', r.sizeCounts.medium], ['large', '大 >4.5mm', r.sizeCounts.large]];
    container.querySelector('#size-breakdown')!.innerHTML =
      `<div class="break-title">按大小分类</div>` +
      sizeMeta.map(([id, label, n]) => `<div class="break-row"><span class="break-label">${label}</span>
        <div class="break-track"><div class="break-fill break-fill-size" data-size="${id}" style="width:${Math.min(100, (n / Math.max(1, r.total)) * 260)}%"></div></div>
        <b class="break-num">${n}</b></div>`).join('');
    container.querySelector('#col-list-count')!.textContent = `${r.colonies.length} 个`;
    container.querySelector('#col-list')!.innerHTML = r.colonies
      .map((c, i) => {
        const meta = COLOR_CLASSES.find((x) => x.id === c.colorClass)!;
        return `<div class="col-row" data-cid="${esc(c.id)}">
          <span class="col-idx">${i + 1}</span>
          <i class="swatch" style="background:${meta.swatch}"></i>
          <span class="col-pos">(${c.x.toFixed(0)},${c.y.toFixed(0)}) r${c.r.toFixed(1)}</span>
          <span class="col-cls">${meta.label}·${c.sizeClass === 'small' ? '小' : c.sizeClass === 'medium' ? '中' : '大'}</span>
          <span class="col-conf">${Math.round(c.confidence * 100)}%</span>
        </div>`;
      })
      .join('');
    container.querySelectorAll('.col-row').forEach((row) =>
      row.addEventListener('click', () => {
        const cid = row.getAttribute('data-cid')!;
        viewer?.setSelected(cid);
        container.querySelectorAll('.col-row').forEach((x) => x.classList.toggle('active', x === row));
      }),
    );
  }

  async function runCurrent(manual = false): Promise<void> {
    if (busy) return;
    const plate = plates.find((p) => p.id === currentId);
    if (!plate) return;
    busy = true;
    const btn = container.querySelector<HTMLButtonElement>('#btn-run')!;
    btn.disabled = true; btn.textContent = '计数中…';
    container.querySelector('#count-foot')!.innerHTML = `<span class="loading-inline">正在成像与分割…</span>`;
    try {
      const analyzed = await ctx.analyzePlate(plate, ctx.mode);
      if (!alive || !container.isConnected) return;
      viewer?.setImage(analyzed.image);
      viewer?.setColonies(analyzed.result.colonies);
      renderResultPanel(analyzed);
      await ctx.repo.saveResult(analyzed.result);
      container.querySelector('#count-foot')!.innerHTML =
        `<span class="dot-ok"></span> ${esc(plate.label)} · ${LIGHT_MODES.find((m) => m.id === analyzed.result.mode)?.label}成像 · ` +
        `检出 <b>${analyzed.result.total}</b> 个 · 总耗时 ${analyzed.result.totalMs} ms（分割 ${analyzed.result.segmentMs} ms）· 已存入 IndexedDB`;
      if (manual) toast(`「${plate.label}」计数完成：${analyzed.result.total} 个菌落，耗时 ${analyzed.result.totalMs} ms`, 'ok');
    } catch (err) {
      console.error(err);
      toast('计数失败：' + (err as Error).message, 'err');
      container.querySelector('#count-foot')!.textContent = '计数失败';
    } finally {
      busy = false;
      btn.disabled = false; btn.textContent = '▶ 开始自动计数';
    }
  }

  async function runBench(): Promise<void> {
    const btn = container.querySelector<HTMLButtonElement>('#btn-bench')!;
    btn.disabled = true;
    const progWrap = container.querySelector<HTMLElement>('#bench-progress')!;
    progWrap.classList.remove('hidden');
    progWrap.innerHTML = `${progressBar(0)}<span id="bench-progress-text">准备中…</span>`;
    const bar = progWrap.querySelector('.progress-bar') as HTMLElement;
    const text = progWrap.querySelector('#bench-progress-text') as HTMLElement;
    container.querySelector('#bench-stats')!.innerHTML = '<div class="muted pad">正在运行…</div>';
    try {
      const imager = ctx.getImager();
      const params = paramsForMode(benchMode);
      const report = await runBenchmarkMode(imager, benchMode, {
        params,
        yieldEach: true,
        onProgress: (done, total, row) => {
          bar.style.width = `${(done / total) * 100}%`;
          text.textContent = `${done}/${total} · ${row.plateId} 真值${row.trueCount} 检出${row.detectedCount} 误差${row.errorPct}%`;
        },
        onPlate: (spec, row, res: SegmentResult) => {
          // 同步写入 IndexedDB，供报表/复核使用
          const colonies = res.colonies.map((c, i) => ({ ...c, id: `${spec.id}-c${i + 1}` }));
          const cr = makeResult(spec.id, benchMode, res.mask.length ? Math.sqrt(res.mask.length) : 768, Math.sqrt(res.mask.length), colonies, row.segmentMs, row.totalMs, params);
          void ctx.repo.saveResult(cr);
        },
      });
      renderBenchReport(report);
      toast(`自检完成（${benchMode}）：${report.passCount}/50 板误差 ≤5%，最大 ${report.maxErrorPct}%`, report.passCount === 50 ? 'ok' : 'info', 5000);
    } catch (err) {
      console.error(err);
      toast('基准运行失败：' + (err as Error).message, 'err');
    } finally {
      btn.disabled = false;
    }
  }

  function renderBenchReport(r: BenchReport): void {
    container.querySelector('#bench-stats')!.innerHTML = `
      <div class="bench-stat ${r.passCount === 50 ? 'bs-ok' : 'bs-warn'}"><div class="bs-num">${r.passCount}<span>/50</span></div><div class="bs-label">误差≤5% 板数（${LIGHT_MODES.find((m) => m.id === r.mode)?.label}）</div></div>
      <div class="bench-stat"><div class="bs-num">${r.maxErrorPct}%</div><div class="bs-label">最大单板误差 · ${r.worstPlateId}</div></div>
      <div class="bench-stat"><div class="bs-num">${r.meanErrorPct}%</div><div class="bs-label">平均误差</div></div>
      <div class="bench-stat ${r.maxTotalMs < 2000 ? 'bs-ok' : 'bs-bad'}"><div class="bs-num">${r.maxTotalMs}<span>ms</span></div><div class="bs-label">最大单板耗时（含成像）</div></div>
      <div class="bench-stat"><div class="bs-num">${r.meanTotalMs}<span>ms</span></div><div class="bs-label">平均单板耗时</div></div>
      <div class="bench-stat"><div class="bs-num">${r.renderer === 'webgl2' ? 'WebGL2' : 'CPU'}</div><div class="bs-label">成像引擎</div></div>`;
    const tbody = container.querySelector('#bench-tbody')!;
    tbody.innerHTML = r.rows
      .slice()
      .sort((a, b) => a.index - b.index)
      .map((row) => {
        const errCls = row.errorPct <= 5 ? 'err-ok' : row.errorPct <= 10 ? 'err-warn' : 'err-bad';
        return `<tr class="bench-row" data-id="${esc(row.plateId)}">
          <td class="strong">${esc(row.plateId)}</td><td>${esc(row.sampleId)}</td><td>${esc(row.profile)}</td>
          <td>${row.trueCount}</td><td>${row.detectedCount}</td>
          <td class="${errCls}"><b>${row.errorPct.toFixed(2)}%</b></td>
          <td>${row.tp}</td><td class="${row.fp ? 'num-warn' : ''}">${row.fp}</td><td class="${row.fn ? 'num-warn' : ''}">${row.fn}</td>
          <td>${row.renderMs}</td><td>${row.segmentMs}</td>
        </tr>`;
      })
      .join('');
    tbody.querySelectorAll('.bench-row').forEach((tr) =>
      tr.addEventListener('click', () => {
        currentId = (tr as HTMLElement).dataset.id!;
        select.value = currentId;
        ctx.setSelectedPlate(currentId);
        runCurrent();
        document.querySelector('.count-layout')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }),
    );
  }

  async function init(): Promise<void> {
    plates = await ctx.repo.listPlates();
    if (!alive || !container.isConnected) return;
    if (!currentId || !plates.some((p) => p.id === currentId)) {
      currentId = plates.find((p) => p.kind === 'sim')?.id ?? plates[0]?.id ?? null;
    }
    const samples = await ctx.repo.listSamples();
    select.innerHTML = plates
      .map((p) => {
        const s = samples.find((x) => x.id === p.sampleId);
        return `<option value="${esc(p.id)}">${esc(p.label)} · ${esc(s?.batchNo ?? p.sampleId)}${p.kind === 'import' ? ' · 照片' : ''}</option>`;
      })
      .join('');
    if (currentId) select.value = currentId;
    syncModeUI();
    // 若已有结果，先加载图像与叠加（避免重复计算）；否则自动计数
    const existing = currentId ? await ctx.repo.getResult(currentId) : null;
    if (!alive || !container.isConnected) return;
    if (existing && currentId) {
      const plate = plates.find((p) => p.id === currentId)!;
      try {
        const analyzed = await ctx.analyzePlate(plate, existing.mode);
        if (!alive) return;
        viewer?.setImage(analyzed.image);
        viewer?.setColonies(existing.colonies);
        renderResultPanel({ result: existing, image: analyzed.image, dish: analyzed.dish });
        container.querySelector('#count-foot')!.innerHTML =
          `<span class="dot-ok"></span> ${esc(existing.plateId)} · ${LIGHT_MODES.find((m) => m.id === existing.mode)?.label}结果 · ` +
          `已保存 ${existing.total} 个菌落（${existing.status === 'reviewed' ? '已复核' : '自动计数'}）· 总耗时 ${existing.totalMs} ms`;
        ctx.setMode(existing.mode);
        syncModeUI();
      } catch {
        runCurrent();
      }
    } else {
      runCurrent();
    }
  }

  void init();
  return () => { alive = false; viewer?.destroy(); };
};

// 页面 5：人工复核（点选增删菌落、颜色改判、撤销、保存复核、操作日志）

import type { PageMount } from './context';
import { esc, toast, modal, fmtTime } from './components';
import { PlateViewer, type ViewerPick } from './viewer';
import { estimateManualColony, classifySize } from '../core/segment';
import { tallyColonies } from '../core/analysis';
import { COLOR_CLASSES, COLOR_CLASS_MAP, type CountResult, type DetectedColony, type DishCircle, type PlateRecord } from '../core/types';

const PX_PER_MM_768 = 330 / 42;

export const mountReview: PageMount = (container, ctx, param) => {
  let alive = true;
  let plates: PlateRecord[] = [];
  let currentId: string | null = param ?? ctx.selectedPlateId;
  let viewer: PlateViewer | null = null;

  // 复核会话状态
  let working: DetectedColony[] = [];
  let image: { width: number; height: number; data: Uint8ClampedArray } | null = null;
  let dish: DishCircle = { cx: 384, cy: 384, r: 330, mmRadius: 42 };
  let savedResult: CountResult | null = null;
  let selectedId: string | null = null;
  let tool: 'select' | 'add' = 'select';
  const history: DetectedColony[][] = [];
  let manualSeq = 0;
  let events: { id: string; ts: number; type: string; detail: string }[] = [];

  container.innerHTML = `
    <div class="page-head">
      <div>
        <h2>人工复核</h2>
        <p class="page-desc">在图像上点选菌落查看详情；切换「添加」后点击图像补录，「选择」模式下点击菌落可删除或改判颜色。所有修改记录留痕。</p>
      </div>
    </div>
    <div class="review-layout">
      <aside class="review-list card">
        <div class="card-h"><h3>待复核平板</h3></div>
        <div class="review-plate-list" id="review-plate-list"><div class="muted pad">加载中…</div></div>
      </aside>
      <div class="card viewer-card review-center">
        <div class="viewer-toolbar">
          <div class="tool-group" id="tool-group">
            <button class="btn btn-sm tool-btn active" data-tool="select">🖱 选择/删除</button>
            <button class="btn btn-sm tool-btn" data-tool="add">＋ 点选添加</button>
          </div>
          <div class="tool-group">
            <button class="btn btn-sm btn-ghost" id="btn-undo" title="撤销 (Ctrl+Z)">↶ 撤销</button>
            <button class="btn btn-sm btn-ghost" id="btn-reset">重置为自动结果</button>
            <button class="btn btn-sm btn-primary" id="btn-save">💾 保存复核</button>
          </div>
        </div>
        <div class="viewer-stage" id="viewer-stage"></div>
        <div class="viewer-foot" id="review-foot"></div>
      </div>
      <aside class="review-side">
        <div class="card" id="detail-card">
          <div class="card-h"><h3>选中菌落</h3></div>
          <div id="col-detail"><div class="muted pad">点击图上的菌落查看详情</div></div>
        </div>
        <div class="card">
          <div class="card-h"><h3>复核操作记录</h3><button class="btn btn-sm btn-ghost" id="btn-refresh-events">刷新</button></div>
          <div class="event-log" id="event-log"><div class="muted pad">暂无记录</div></div>
        </div>
      </aside>
    </div>`;

  const stage = container.querySelector<HTMLElement>('#viewer-stage')!;
  viewer = new PlateViewer(stage, {
    onPick: (p: ViewerPick) => handlePick(p),
    onAdd: (x, y) => handleAdd(x, y),
  });

  container.querySelectorAll<HTMLButtonElement>('.tool-btn').forEach((b) =>
    b.addEventListener('click', () => {
      tool = b.dataset.tool as 'select' | 'add';
      container.querySelectorAll('.tool-btn').forEach((x) => x.classList.toggle('active', x === b));
      viewer?.setTool(tool);
    }),
  );
  container.querySelector('#btn-undo')!.addEventListener('click', undo);
  container.querySelector('#btn-reset')!.addEventListener('click', resetToAuto);
  container.querySelector('#btn-save')!.addEventListener('click', saveReview);
  container.querySelector('#btn-refresh-events')!.addEventListener('click', loadEvents);

  window.addEventListener('keydown', onKey);
  function onKey(e: KeyboardEvent): void {
    if (!container.isConnected) { window.removeEventListener('keydown', onKey); return; }
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
    if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId && tool === 'select') {
      e.preventDefault();
      deleteSelected();
    }
  }

  function pushHistory(): void {
    history.push(working.map((c) => ({ ...c })));
    if (history.length > 60) history.shift();
  }

  function refreshViewer(): void {
    viewer?.setColonies(working);
    viewer?.setSelected(selectedId);
    renderCounts();
    renderDetail();
  }

  function renderCounts(): void {
    const autoN = savedResult?.autoSnapshot.length ?? working.length;
    const added = working.filter((c) => c.origin === 'manual-add').length;
    const deleted = Math.max(0, autoN - (working.length - added));
    container.querySelector('#review-foot')!.innerHTML =
      `自动检出 <b>${autoN}</b> → 当前 <b class="num-ok">${working.length}</b> ` +
      `<span class="muted">（人工添加 ${added} · 净删除约 ${deleted}）</span>`;
  }

  function renderDetail(): void {
    const box = container.querySelector('#col-detail')!;
    const c = working.find((x) => x.id === selectedId);
    if (!c) { box.innerHTML = '<div class="muted pad">点击图上的菌落查看详情</div>'; return; }
    const meta = COLOR_CLASS_MAP[c.colorClass];
    box.innerHTML = `
      <div class="detail-head">
        <i class="swatch" style="background:${meta.swatch};width:18px;height:18px;border-radius:50%"></i>
        <b>菌落 ${esc(c.id.slice(-10))}</b>
        ${c.origin === 'manual-add' ? '<span class="badge badge-orange">人工添加</span>' : '<span class="badge badge-blue">自动检出</span>'}
      </div>
      <div class="info-row"><span>中心坐标</span><code>(${c.x.toFixed(1)}, ${c.y.toFixed(1)})</code></div>
      <div class="info-row"><span>等效半径</span><span>${c.r.toFixed(1)} px（约 ${(2 * c.r / PX_PER_MM_768).toFixed(2)} mm 直径）</span></div>
      <div class="info-row"><span>面积</span><span>${c.area} px²</span></div>
      <div class="info-row"><span>置信度</span><span>${Math.round(c.confidence * 100)}%</span></div>
      <label class="field" style="margin-top:10px"><span>颜色分类（可人工改判）</span>
        <select id="detail-color">
          ${COLOR_CLASSES.map((cc) => `<option value="${cc.id}" ${c.colorClass === cc.id ? 'selected' : ''}>${cc.label}</option>`).join('')}
        </select>
      </label>
      <button class="btn btn-danger btn-block" id="detail-delete" style="margin-top:10px">🗑 删除该菌落（Delete）</button>`;
    box.querySelector<HTMLSelectElement>('#detail-color')!.addEventListener('change', (e) => {
      const v = (e.target as HTMLSelectElement).value as DetectedColony['colorClass'];
      pushHistory();
      c.colorClass = v;
      c.classOverridden = true;
      void ctx.repo.addEvent({ plateId: currentId!, type: 'class-change', colonyId: c.id, detail: `颜色改判为 ${COLOR_CLASS_MAP[v].label}` });
      void loadEvents();
      refreshViewer();
    });
    box.querySelector('#detail-delete')!.addEventListener('click', deleteSelected);
  }

  function handlePick(p: ViewerPick): void {
    if (tool !== 'select') return;
    selectedId = p.colony?.id ?? null;
    viewer?.setSelected(selectedId);
    renderDetail();
  }

  function handleAdd(x: number, y: number): void {
    if (!image || !currentId) return;
    const est = estimateManualColony(image, ctx.mode, dish, x, y);
    pushHistory();
    manualSeq++;
    const pxPerMm = dish.r / (dish.mmRadius ?? 42);
    const id = `manual-${Date.now().toString(36)}-${manualSeq}`;
    const colony: DetectedColony = {
      id,
      x: Math.round(x * 10) / 10,
      y: Math.round(y * 10) / 10,
      r: est.r,
      area: Math.round(Math.PI * est.r * est.r),
      colorClass: est.colorClass,
      sizeClass: classifySize(est.r, pxPerMm),
      rgb: est.rgb,
      confidence: 1,
      peakD: est.r,
      origin: 'manual-add',
    };
    working.push(colony);
    selectedId = id;
    viewer?.setSelected(id);
    void ctx.repo.addEvent({ plateId: currentId, type: 'add', colonyId: id, detail: `人工添加菌落 @(${colony.x},${colony.y}) r=${colony.r}` });
    void loadEvents();
    refreshViewer();
    toast('已添加菌落，可在右侧改判颜色或删除', 'ok', 1800);
  }

  function deleteSelected(): void {
    if (!selectedId || !currentId) return;
    const idx = working.findIndex((c) => c.id === selectedId);
    if (idx < 0) return;
    const c = working[idx];
    pushHistory();
    working.splice(idx, 1);
    void ctx.repo.addEvent({ plateId: currentId, type: 'delete', colonyId: c.id, detail: `删除菌落 @(${c.x.toFixed(0)},${c.y.toFixed(0)}) ${COLOR_CLASS_MAP[c.colorClass].label}` });
    selectedId = null;
    void loadEvents();
    refreshViewer();
  }

  function undo(): void {
    const prev = history.pop();
    if (!prev) { toast('没有可撤销的操作', 'info', 1400); return; }
    working = prev;
    selectedId = null;
    refreshViewer();
    toast('已撤销上一步', 'info', 1200);
  }

  async function resetToAuto(): Promise<void> {
    if (!savedResult) return;
    const ok = await new Promise<boolean>((resolve) => {
      modal({
        title: '重置复核',
        bodyHTML: '<p>放弃当前所有人工增删与改判，恢复为自动计数的原始菌落列表？</p>',
        okText: '重置',
        onOk: () => resolve(true),
      });
      const obs = new MutationObserver(() => { if (!document.querySelector('.modal-overlay')) { obs.disconnect(); resolve(false); } });
      obs.observe(document.body, { childList: true, subtree: true });
    });
    if (!ok) return;
    pushHistory();
    working = savedResult.autoSnapshot.map((c) => ({ ...c }));
    selectedId = null;
    await ctx.repo.addEvent({ plateId: currentId!, type: 'reset', detail: '重置为自动结果' });
    void loadEvents();
    refreshViewer();
    toast('已恢复自动结果', 'ok');
  }

  async function saveReview(): Promise<void> {
    if (!savedResult || !currentId) return;
    pushHistory(); // 保存本身不入撤销栈也无妨
    const { classCounts, sizeCounts } = tallyColonies(working);
    savedResult.colonies = working.map((c) => ({ ...c }));
    savedResult.total = working.length;
    savedResult.classCounts = classCounts;
    savedResult.sizeCounts = sizeCounts;
    savedResult.status = 'reviewed';
    savedResult.updatedAt = Date.now();
    await ctx.repo.saveResult(savedResult);
    await ctx.repo.addEvent({ plateId: currentId, type: 'save', detail: `保存复核结果：${working.length} 个菌落` });
    ctx.bumpData();
    await loadEvents();
    renderPlateList();
    toast(`复核已保存：${working.length} 个菌落，报表将使用复核后数据`, 'ok', 4000);
  }

  async function loadEvents(): Promise<void> {
    if (!currentId) return;
    events = await ctx.repo.listEvents(currentId);
    if (!alive || !container.isConnected) return;
    const log = container.querySelector('#event-log')!;
    if (!events.length) { log.innerHTML = '<div class="muted pad">暂无记录</div>'; return; }
    const typeLabel: Record<string, string> = { add: '添加', delete: '删除', 'class-change': '改判', reset: '重置', save: '保存' };
    log.innerHTML = events
      .slice(0, 40)
      .map((e) => `<div class="ev-item ev-${e.type}"><span class="ev-type">${typeLabel[e.type] ?? e.type}</span><span class="ev-detail">${esc(e.detail)}</span><span class="ev-time">${fmtTime(e.ts).slice(5)}</span></div>`)
      .join('');
  }

  async function renderPlateList(): Promise<void> {
    const rs = await ctx.repo.listResults();
    const map = new Map(rs.map((r) => [r.plateId, r]));
    const samples = await ctx.repo.listSamples();
    const list = container.querySelector('#review-plate-list')!;
    list.innerHTML = plates
      .map((p) => {
        const r = map.get(p.id);
        const s = samples.find((x) => x.id === p.sampleId);
        const active = p.id === currentId ? 'active' : '';
        const badge = !r ? '<span class="badge badge-gray">未计数</span>'
          : r.status === 'reviewed' ? `<span class="badge badge-green">复核 ${r.total}</span>`
          : `<span class="badge badge-blue">待复核 ${r.total}</span>`;
        return `<button class="review-plate-item ${active}" data-id="${esc(p.id)}">
          <div class="rpi-top"><b>${esc(p.label)}</b>${badge}</div>
          <div class="rpi-sub">${esc(s?.batchNo ?? p.sampleId)} · ${p.kind === 'sim' ? '仿真' : '照片'}</div>
        </button>`;
      })
      .join('');
    list.querySelectorAll('.review-plate-item').forEach((b) =>
      b.addEventListener('click', () => loadPlate((b as HTMLElement).dataset.id!)),
    );
  }

  async function loadPlate(id: string): Promise<void> {
    currentId = id;
    ctx.setSelectedPlate(id);
    selectedId = null;
    history.length = 0;
    const plate = plates.find((p) => p.id === id);
    if (!plate) return;
    const existing = await ctx.repo.getResult(id);
    const mode = existing?.mode ?? ctx.mode;
    ctx.setMode(mode);
    try {
      const analyzed = await ctx.analyzePlate(plate, mode);
      if (!alive || !container.isConnected) return;
      image = analyzed.image;
      dish = analyzed.dish;
      if (existing) {
        savedResult = existing;
        working = existing.colonies.map((c) => ({ ...c }));
      } else {
        // 没有结果：用本次自动分析结果并暂存为 auto
        savedResult = analyzed.result;
        working = analyzed.result.colonies.map((c) => ({ ...c }));
        await ctx.repo.saveResult(analyzed.result);
      }
      viewer?.setImage(image);
      viewer?.setTool(tool);
      refreshViewer();
      void loadEvents();
      renderPlateList();
    } catch (err) {
      console.error(err);
      toast('加载平板失败：' + (err as Error).message, 'err');
    }
  }

  async function init(): Promise<void> {
    plates = await ctx.repo.listPlates();
    if (!alive || !container.isConnected) return;
    if (!currentId || !plates.some((p) => p.id === currentId)) {
      const rs = await ctx.repo.listResults();
      const reviewedOrCounted = plates.find((p) => rs.some((r) => r.plateId === p.id)) ?? plates.find((p) => p.kind === 'sim');
      currentId = reviewedOrCounted?.id ?? plates[0]?.id ?? null;
    }
    await renderPlateList();
    if (currentId) await loadPlate(currentId);
  }

  void init();
  return () => { alive = false; window.removeEventListener('keydown', onKey); viewer?.destroy(); };
};

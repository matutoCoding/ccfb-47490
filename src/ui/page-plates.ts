// 页面 2：平板库（50 张仿真测试板卡片墙 + 照片导入 + 数据集重置）

import type { PageMount } from './context';
import { esc, toast, modal } from './components';
import { drawPlateThumb } from './thumb';
import { resetTestPlates } from '../data/seed';
import type { PlateRecord, Sample } from '../core/types';

export const mountPlates: PageMount = (container, ctx, param) => {
  let alive = true;
  let filterSample = param && param !== 'all' ? param : 'all';
  let filterKind = 'all';

  container.innerHTML = `
    <div class="page-head">
      <div>
        <h2>平板库</h2>
        <p class="page-desc">系统内置 50 张带真值的仿真测试平板（确定性生成，含密度梯度与粘连簇）；也可导入实验室平板照片。</p>
      </div>
      <div class="head-actions">
        <input type="file" id="import-files" accept="image/*" multiple hidden />
        <button class="btn btn-secondary" id="btn-import">📷 导入平板照片</button>
        <button class="btn btn-ghost" id="btn-reset">↻ 重新生成 50 张测试板</button>
      </div>
    </div>
    <div class="toolbar card-light">
      <label class="filter">样品：
        <select id="f-sample"><option value="all">全部样品</option></select>
      </label>
      <label class="filter">来源：
        <select id="f-kind">
          <option value="all">全部</option>
          <option value="sim">仿真测试板</option>
          <option value="import">导入照片</option>
        </select>
      </label>
      <span class="muted" id="plate-count"></span>
    </div>
    <div class="plate-grid" id="plate-grid"></div>`;

  const grid = container.querySelector('#plate-grid')!;
  const sampleSel = container.querySelector<HTMLSelectElement>('#f-sample')!;
  const kindSel = container.querySelector<HTMLSelectElement>('#f-kind')!;
  sampleSel.value = filterSample;
  kindSel.value = filterKind;

  container.querySelector('#btn-import')!.addEventListener('click', () => {
    container.querySelector<HTMLInputElement>('#import-files')!.click();
  });
  container.querySelector<HTMLInputElement>('#import-files')!.addEventListener('change', async (e) => {
    const files = Array.from((e.target as HTMLInputElement).files ?? []);
    if (!files.length) return;
    const samples = await ctx.repo.listSamples();
    const targetSample = filterSample !== 'all' ? filterSample : samples[0]?.id;
    if (!targetSample) { toast('请先在样品页创建样品', 'err'); return; }
    let ok = 0;
    for (const file of files) {
      try {
        const bmp = await createImageBitmap(file);
        const rec: PlateRecord = {
          id: `plate-imp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          label: `IMP-${String(Date.now()).slice(-5)}`,
          kind: 'import',
          sampleId: targetSample,
          createdAt: Date.now(),
          imageBlob: file,
          fileName: file.name,
          width: bmp.width,
          height: bmp.height,
        };
        bmp.close?.();
        await ctx.repo.savePlate(rec);
        ok++;
      } catch (err) {
        console.error(err);
      }
    }
    toast(`已导入 ${ok} 张平板照片`, 'ok');
    ctx.bumpData();
    render();
  });

  container.querySelector('#btn-reset')!.addEventListener('click', () => {
    modal({
      title: '重新生成测试数据集',
      bodyHTML: `<p>将重新生成 <b>50 张仿真测试平板</b>（编号 P-001 ~ P-050，同一种子可复现），并清除这些板的计数结果与复核记录。导入的照片不受影响。</p>`,
      okText: '重新生成',
      onOk: async () => {
        const n = await resetTestPlates(ctx.repo);
        ctx.bumpData();
        toast(`已重置 ${n} 张测试板`, 'ok');
        render();
      },
    });
  });

  sampleSel.addEventListener('change', () => { filterSample = sampleSel.value; renderCards(); });
  kindSel.addEventListener('change', () => { filterKind = kindSel.value; renderCards(); });

  let samples: Sample[] = [];
  let plates: PlateRecord[] = [];
  let results = new Map<string, { total: number; status: string }>();

  async function render(): Promise<void> {
    [samples, plates] = await Promise.all([ctx.repo.listSamples(), ctx.repo.listPlates()]);
    const rs = await ctx.repo.listResults();
    results = new Map(rs.map((r) => [r.plateId, { total: r.total, status: r.status }]));
    if (!alive || !container.isConnected) return;
    const cur = sampleSel.value;
    sampleSel.innerHTML = `<option value="all">全部样品</option>` +
      samples.map((s) => `<option value="${esc(s.id)}">${esc(s.batchNo)} · ${esc(s.name)}</option>`).join('');
    sampleSel.value = cur;
    renderCards();
  }

  function renderCards(): void {
    let list = plates.slice();
    if (filterSample !== 'all') list = list.filter((p) => p.sampleId === filterSample);
    if (filterKind !== 'all') list = list.filter((p) => p.kind === filterKind);
    container.querySelector('#plate-count')!.textContent = `显示 ${list.length} 张`;
    grid.innerHTML = list
      .map((p) => {
        const s = samples.find((x) => x.id === p.sampleId);
        const r = results.get(p.id);
        const badge = !r ? '<span class="badge badge-gray">未计数</span>'
          : r.status === 'reviewed' ? `<span class="badge badge-green">已复核 · ${r.total}</span>`
          : `<span class="badge badge-blue">已计数 · ${r.total}</span>`;
        const sourceTag = p.kind === 'sim'
          ? `<span class="tag tag-sim">仿真 #${(p.simIndex ?? 0) + 1}/50</span>`
          : `<span class="tag tag-imp">照片${p.fileName ? ' · ' + esc(p.fileName.slice(0, 14)) : ''}</span>`;
        return `<div class="plate-card" data-id="${esc(p.id)}">
          <div class="thumb"><canvas width="320" height="320" data-thumb="${esc(p.id)}"></canvas>${badge}</div>
          <div class="plate-meta">
            <div class="plate-title"><b>${esc(p.label)}</b> ${sourceTag}</div>
            <div class="plate-sub">${esc(s?.name ?? '未关联样品')} · <code>${esc(s?.batchNo ?? '—')}</code></div>
            <div class="plate-sub">${esc(s?.medium ?? '')} · 10^-${s?.dilutionExponent ?? '?'}</div>
            <div class="card-actions">
              <button class="btn btn-sm btn-secondary act-light">💡 打光</button>
              <button class="btn btn-sm btn-primary act-count">🔬 计数</button>
              <button class="btn btn-sm btn-ghost act-review">✎ 复核</button>
            </div>
          </div>
        </div>`;
      })
      .join('') || `<div class="empty-row card">没有符合筛选条件的平板。</div>`;

    // 缩略图
    list.forEach((p, i) => {
      const cv = grid.querySelector<HTMLCanvasElement>(`canvas[data-thumb="${CSS.escape(p.id)}"]`);
      if (!cv) return;
      setTimeout(() => {
        if (alive && cv.isConnected) drawPlateThumb(cv, p, ctx.getRenderer());
      }, i * 12);
    });

    grid.querySelectorAll('.plate-card').forEach((card) => {
      const id = (card as HTMLElement).dataset.id!;
      card.querySelector('.act-light')!.addEventListener('click', () => { ctx.setSelectedPlate(id); ctx.navigate('#/lighting'); });
      card.querySelector('.act-count')!.addEventListener('click', () => { ctx.setSelectedPlate(id); ctx.navigate(`#/count/${id}`); });
      card.querySelector('.act-review')!.addEventListener('click', () => { ctx.setSelectedPlate(id); ctx.navigate(`#/review/${id}`); });
      const thumb = card.querySelector('.thumb')!;
      thumb.addEventListener('dblclick', () => { ctx.setSelectedPlate(id); ctx.navigate(`#/count/${id}`); });
    });
  }

  void render();
  return () => { alive = false; };
};

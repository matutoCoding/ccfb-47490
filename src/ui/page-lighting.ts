// 页面 3：打光成像（顶光 / 底光 / 暗场切换，WebGL2 实时渲染）

import type { PageMount } from './context';
import { esc, toast } from './components';
import { PlateViewer } from './viewer';
import { loadImageBlob } from '../core/image-io';
import { renderSceneCPU } from '../core/raster';
import { getTestPlate } from '../core/simulator';
import { LIGHT_MODES, type LightMode, type PlateRecord } from '../core/types';

export const mountLighting: PageMount = (container, ctx, param) => {
  let alive = true;
  let plates: PlateRecord[] = [];
  let currentId: string | null = param && param !== 'all' ? param : ctx.selectedPlateId;
  let viewer: PlateViewer | null = null;

  container.innerHTML = `
    <div class="page-head">
      <div>
        <h2>打光成像</h2>
        <p class="page-desc">切换顶光 / 底光 / 暗场三种照明，观察菌落形貌、颜色与对比度变化；选择推荐的底光进行自动计数。</p>
      </div>
    </div>
    <div class="lighting-layout">
      <div class="card viewer-card">
        <div class="viewer-toolbar">
          <div class="plate-switch">
            <button class="btn btn-sm btn-ghost" id="prev-plate" title="上一张">‹</button>
            <select id="plate-select" class="plate-select"></select>
            <button class="btn btn-sm btn-ghost" id="next-plate" title="下一张">›</button>
          </div>
          <div class="segmented" id="mode-seg">
            ${LIGHT_MODES.map((m) => `<button class="seg-btn" data-mode="${m.id}">${m.label}</button>`).join('')}
          </div>
        </div>
        <div class="viewer-stage" id="viewer-stage"></div>
        <div class="viewer-foot" id="imaging-info"></div>
      </div>
      <aside class="side-panel">
        <div class="card">
          <div class="card-h"><h3>照明模式</h3></div>
          <div class="mode-list" id="mode-list">
            ${LIGHT_MODES.map((m) => `
              <button class="mode-card" data-mode="${m.id}">
                <div class="mode-card-h"><span class="mode-dot mode-dot-${m.id}"></span><b>${m.label}</b><span class="mode-tag">${m.id === 'back' ? '推荐计数' : m.id === 'dark' ? '高对比' : '形貌颜色'}</span></div>
                <p>${m.hint}</p>
              </button>`).join('')}
          </div>
        </div>
        <div class="card">
          <div class="card-h"><h3>当前平板</h3></div>
          <div id="plate-info" class="plate-info"><span class="muted">加载中…</span></div>
          <button class="btn btn-primary btn-block" id="go-count">用当前打光去计数 →</button>
          <button class="btn btn-secondary btn-block" id="go-review" style="margin-top:8px">进入复核</button>
        </div>
        <div class="card card-note">
          <b>成像说明</b>
          <p>培养皿、琼脂、菌落与三种光照均由 WebGL2 片元/实例化着色器实时生成；仿真板可复现，导入照片使用原始成像。底光（透射）下菌落呈深色剪影、与明亮琼脂对比最强，是自动分割的推荐模式。</p>
        </div>
      </aside>
    </div>`;

  const stage = container.querySelector<HTMLElement>('#viewer-stage')!;
  viewer = new PlateViewer(stage, { showLabels: false });

  const select = container.querySelector<HTMLSelectElement>('#plate-select')!;
  const seg = container.querySelector('#mode-seg')!;

  function syncModeUI(): void {
    seg.querySelectorAll<HTMLButtonElement>('.seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.mode === ctx.mode));
    container.querySelectorAll<HTMLButtonElement>('.mode-card').forEach((b) => b.classList.toggle('active', b.dataset.mode === ctx.mode));
  }

  seg.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.seg-btn');
    if (!btn) return;
    ctx.setMode(btn.dataset.mode as LightMode);
    syncModeUI();
    showCurrent();
  });
  container.querySelectorAll('.mode-card').forEach((b) =>
    b.addEventListener('click', () => {
      ctx.setMode((b as HTMLElement).dataset.mode as LightMode);
      syncModeUI();
      showCurrent();
    }),
  );

  select.addEventListener('change', () => { currentId = select.value; ctx.setSelectedPlate(currentId); showCurrent(); });
  container.querySelector('#prev-plate')!.addEventListener('click', () => stepPlate(-1));
  container.querySelector('#next-plate')!.addEventListener('click', () => stepPlate(1));
  container.querySelector('#go-count')!.addEventListener('click', () => {
    if (!currentId) return;
    ctx.setSelectedPlate(currentId);
    ctx.navigate(`#/count/${currentId}`);
  });
  container.querySelector('#go-review')!.addEventListener('click', () => {
    if (!currentId) return;
    ctx.setSelectedPlate(currentId);
    ctx.navigate(`#/review/${currentId}`);
  });

  function stepPlate(dir: number): void {
    if (!plates.length) return;
    const idx = plates.findIndex((p) => p.id === currentId);
    const next = (idx + dir + plates.length) % plates.length;
    currentId = plates[next].id;
    select.value = currentId;
    ctx.setSelectedPlate(currentId);
    showCurrent();
  }

  async function showCurrent(): Promise<void> {
    const plate = plates.find((p) => p.id === currentId);
    if (!plate || !viewer) return;
    const info = container.querySelector('#plate-info')!;
    const sample = await ctx.repo.getSample(plate.sampleId);
    if (!alive || !container.isConnected) return;
    info.innerHTML = `
      <div class="info-row"><span>平板编号</span><b>${esc(plate.label)}</b></div>
      <div class="info-row"><span>样品</span><b>${esc(sample?.name ?? '—')}</b></div>
      <div class="info-row"><span>批号</span><code>${esc(sample?.batchNo ?? '—')}</code></div>
      <div class="info-row"><span>培养基</span><span>${esc(sample?.medium ?? '—')}</span></div>
      <div class="info-row"><span>来源</span><span>${plate.kind === 'sim' ? '仿真生成（带真值）' : '照片导入'}</span></div>`;

    const imagingInfo = container.querySelector('#imaging-info')!;
    try {
      if (plate.kind === 'sim' && plate.simIndex !== undefined) {
        const spec = getTestPlate(plate.simIndex);
        const renderer = ctx.getRenderer();
        let img;
        let engine = 'CPU 光栅回退';
        if (renderer) {
          img = renderer.render(spec, ctx.mode);
          engine = `WebGL2 · ${renderer.glInfo.slice(0, 48)}`;
        } else {
          img = renderSceneCPU(spec, ctx.mode);
        }
        if (alive && viewer) viewer.setImage(img);
        imagingInfo.innerHTML = `<span class="dot-ok"></span> 768×768 · ${LIGHT_MODES.find((m) => m.id === ctx.mode)?.label} · ${engine} · ${spec.colonies.length} 个仿真菌落（真值仅用于基准评分）`;
      } else if (plate.imageBlob) {
        const img = await loadImageBlob(plate.imageBlob);
        if (alive && viewer) viewer.setImage(img);
        imagingInfo.innerHTML = `<span class="dot-warn"></span> 导入照片 ${img.width}×${img.height} · 原始成像（打光切换仅对仿真板生效，计数使用通用色差分割）`;
      }
    } catch (err) {
      console.error(err);
      toast('成像失败：' + (err as Error).message, 'err');
    }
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
    showCurrent();
  }

  void init();
  return () => { alive = false; viewer?.destroy(); };
};

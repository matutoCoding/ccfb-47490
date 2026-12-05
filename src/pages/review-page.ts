// 复核页面:人工点选新增/删除菌落,确认最终计数

import { h, clear, toast } from '../dom.ts';
import { store } from '../store.ts';
import { PlateRenderer, drawOverlay } from '../webgl/renderer.ts';
import { loadPlateImage } from './plates.ts';
import type { StoredSegment } from '../types.ts';

export function renderReview(
  container: HTMLElement,
  plateId: string,
  navigate: (route: string) => void,
): void {
  clear(container);
  const found = store.plates.find((p) => p.id === plateId);
  if (!found) { container.append(h('div', { class: 'empty' }, '平板不存在')); return; }
  const plate = found;
  const sample = store.samples.find((s) => s.id === plate.sampleId);
  const initial = store.countFor(plateId);

  container.append(
    h('h1', { class: 'page-title' }, `人工复核 · ${plate.code}`),
    h('p', { class: 'page-sub' }, '删除模式:点击菌落移除;新增模式:点击空白处添加。绿色=自动,红色=人工新增'),
  );

  const stage = h('div', { class: 'stage-wrap' },
    h('canvas', { id: 'glcanvas' }),
    h('canvas', { id: 'overlay', class: 'interactive' }),
  );

  let renderer: PlateRenderer | null = null;
  let segments: StoredSegment[] = initial ? structuredClone(initial.segments) : [];
  const removedIds: number[] = [];
  const added: StoredSegment[] = [];
  let mode: 'remove' | 'add' = 'remove';
  let nextId = segments.reduce((m, s) => Math.max(m, s.id), -1) + 1;

  function visibleSegments(): StoredSegment[] {
    return segments.filter((s) => !removedIds.includes(s.id)).concat(added);
  }

  function paint(): void {
    if (!renderer) return;
    const vis = visibleSegments();
    renderer.render(vis, true, plate.lighting);
    const overlay = stage.querySelector<HTMLCanvasElement>('#overlay')!;
    const glCanvas = stage.querySelector<HTMLCanvasElement>('#glcanvas')!;
    const dpr = window.devicePixelRatio || 1;
    overlay.width = glCanvas.width;
    overlay.height = glCanvas.height;
    const ctx = overlay.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const cw = glCanvas.clientWidth;
    const ch = glCanvas.clientHeight;
    const scale = Math.min(cw / renderer.imageSize.w, ch / renderer.imageSize.h);
    drawOverlay(ctx, vis, (x, y) => renderer!.imageToCanvas(x, y), scale, { showLabels: true, showColor: true });
    countEl.textContent = String(vis.length);
  }

  const countEl = h('span', { class: 'v', style: 'color:var(--accent);font-size:22px' }, String(visibleSegments().length));

  function setMode(m: 'remove' | 'add'): void {
    mode = m;
    removeBtn.classList.toggle('active', m === 'remove');
    addBtn.classList.toggle('active', m === 'add');
    const overlay = stage.querySelector<HTMLCanvasElement>('#overlay')!;
    overlay.style.cursor = m === 'remove' ? 'not-allowed' : 'crosshair';
  }
  const removeBtn = h('button', { onclick: () => setMode('remove') }, '🗑 删除模式');
  const addBtn = h('button', { onclick: () => setMode('add') }, '➕ 新增模式');

  function onCanvasClick(e: MouseEvent): void {
    if (!renderer) return;
    const overlay = stage.querySelector<HTMLCanvasElement>('#overlay')!;
    const rect = overlay.getBoundingClientRect();
    const [ix, iy] = renderer.canvasToImage(e.clientX - rect.left, e.clientY - rect.top);
    if (mode === 'remove') {
      // 找最近的可见菌落
      const vis = visibleSegments();
      let nearest: StoredSegment | null = null;
      let best = Infinity;
      for (const s of vis) {
        const d = Math.hypot(s.x - ix, s.y - iy);
        if (d < best) { best = d; nearest = s; }
      }
      if (nearest && best <= nearest.radius + 4) {
        if (nearest.source === 'manual') {
          const idx = added.findIndex((a) => a.id === nearest!.id);
          if (idx >= 0) added.splice(idx, 1);
        } else if (!removedIds.includes(nearest.id)) {
          removedIds.push(nearest.id);
        }
        paint();
      }
    } else {
      const r = initial?.typicalRadius ?? 10;
      added.push({
        id: nextId++, x: ix, y: iy,
        area: Math.PI * r * r, radius: r,
        meanRgb: [200, 200, 200], sizeClass: 'medium', colorClass: 'cream', source: 'manual',
      });
      paint();
    }
  }

  const side = h('div', { class: 'side-panel' },
    h('div', { class: 'card' },
      h('h3', {}, '复核工具'),
      h('div', { class: 'seg-tabs' }, removeBtn, addBtn),
      h('div', { style: 'margin-top:14px' },
        h('div', { class: 'stat-row' }, h('span', { class: 'k' }, '当前最终计数'), countEl),
        h('div', { class: 'stat-row' }, h('span', { class: 'k' }, '已删除'), h('span', { class: 'v' }, String(removedIds.length))),
        h('div', { class: 'stat-row' }, h('span', { class: 'k' }, '已新增'), h('span', { class: 'v' }, String(added.length))),
      ),
    ),
    h('button', {
      class: 'btn', style: 'width:100%',
      onclick: async () => {
        await store.applyReview(plate.id, segments, added, removedIds);
        toast('复核结果已保存');
        navigate('review');
      },
    }, '✓ 确认复核并保存'),
    h('button', {
      class: 'btn secondary', style: 'width:100%',
      onclick: () => { removedIds.length = 0; added.length = 0; paint(); },
    }, '撤销全部修改'),
    h('button', { class: 'btn secondary', onclick: () => navigate(`counting/${plate.id}`) }, '← 返回计数'),
  );

  container.append(h('div', { class: 'workbench' }, stage, side));

  requestAnimationFrame(() => {
    const image = loadPlateImage(plate.id, plate.imageWidth, plate.imageHeight)
      ?? (() => {
        const cached = sessionStorage.getItem(`img_${plate.id}_${plate.lighting}`);
        return cached ? new ImageData(new Uint8ClampedArray(JSON.parse(cached)), plate.imageWidth, plate.imageHeight) : null;
      })();
    if (!image) { toast('图像数据缺失,请先在计数页运行分割'); return; }
    renderer = new PlateRenderer(stage.querySelector('canvas')!);
    renderer.setImage(image.data, image.width, image.height);
    renderer.render([], false);
    stage.querySelector<HTMLCanvasElement>('#overlay')!.addEventListener('click', onCanvasClick);
    setMode('remove');
    paint();
  });
  void sample;
}

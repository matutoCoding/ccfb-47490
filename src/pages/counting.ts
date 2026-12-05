// 计数页面:自动分割、标注叠加、颜色/大小分类、CFU 换算

import { h, clear, toast } from '../dom.ts';
import { store } from '../store.ts';
import { PlateRenderer, drawOverlay } from '../webgl/renderer.ts';
import { segmentColonies, type SegmentationResult } from '../segment/segment.ts';
import { computeCfu } from '../segment/cfu.ts';
import { loadPlateImage } from './plates.ts';
import type { StoredSegment } from '../types.ts';

export function renderCounting(
  container: HTMLElement,
  plateId: string,
  navigate: (route: string) => void,
): void {
  clear(container);
  const found = store.plates.find((p) => p.id === plateId);
  if (!found) { container.append(h('div', { class: 'empty' }, '平板不存在')); return; }
  const plate = found;
  const sample = store.samples.find((s) => s.id === plate.sampleId);

  container.append(
    h('h1', { class: 'page-title' }, `自动计数 · ${plate.code}`),
    h('p', { class: 'page-sub' }, '距离变换 + 分水岭分割粘连菌落,自动按颜色与大小分类'),
  );

  const stage = h('div', { class: 'stage-wrap' },
    h('canvas', { id: 'glcanvas' }),
    h('canvas', { id: 'overlay' }),
  );

  let renderer: PlateRenderer | null = null;
  let result: SegmentationResult | null = null;
  let segments: StoredSegment[] = [];
  let showLabels = true;
  let showColor = true;

  function paint(): void {
    if (!renderer || segments.length === 0) return;
    renderer.render(segments, true, plate.lighting);
    const overlay = stage.querySelector<HTMLCanvasElement>('#overlay')!;
    const glCanvas = stage.querySelector<HTMLCanvasElement>('#glcanvas')!;
    const dpr = window.devicePixelRatio || 1;
    overlay.width = glCanvas.width;
    overlay.height = glCanvas.height;
    overlay.style.width = glCanvas.style.width || `${glCanvas.clientWidth}px`;
    overlay.style.height = glCanvas.style.height || `${glCanvas.clientHeight}px`;
    const ctx = overlay.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const cw = glCanvas.clientWidth;
    const ch = glCanvas.clientHeight;
    const scale = Math.min(cw / renderer.imageSize.w, ch / renderer.imageSize.h);
    drawOverlay(
      ctx, segments,
      (x, y) => renderer!.imageToCanvas(x, y),
      scale,
      { showLabels, showColor },
    );
  }

  function buildStats(): HTMLElement {
    const wrap = h('div', {});
    if (!result) {
      wrap.append(h('div', { class: 'muted' }, '尚未运行分割'));
      return wrap;
    }
    const autoCount = segments.length;
    const cfu = computeCfu({
      count: autoCount,
      dilution: sample?.dilution ?? 100,
      inoculumMl: sample?.inoculumMl ?? 1,
    });
    // 颜色/大小分布
    const colorCount: Record<string, number> = {};
    const sizeCount: Record<string, number> = {};
    for (const s of segments) {
      colorCount[s.colorClass] = (colorCount[s.colorClass] ?? 0) + 1;
      sizeCount[s.sizeClass] = (sizeCount[s.sizeClass] ?? 0) + 1;
    }
    const colorName: Record<string, string> = { cream: '奶油色', yellow: '黄色', red: '红色', white: '白色' };
    const sizeName: Record<string, string> = { small: '小', medium: '中', large: '大' };

    wrap.append(
      h('div', { class: 'kpi-grid' },
        h('div', { class: 'kpi' }, h('div', { class: 'num' }, String(autoCount)), h('div', { class: 'lbl' }, '菌落总数')),
        h('div', { class: 'kpi' }, h('div', { class: 'num' }, result.elapsedMs.toFixed(0) + 'ms'), h('div', { class: 'lbl' }, '单板耗时')),
      ),
      h('div', { style: 'margin-top:14px' },
        h('div', { class: 'stat-row' }, h('span', { class: 'k' }, '典型半径'), h('span', { class: 'v mono' }, result.typicalRadius.toFixed(1) + ' px')),
        h('div', { class: 'stat-row' }, h('span', { class: 'k' }, '颜色分类'),
          h('span', { class: 'v', style: 'font-size:12px' }, Object.entries(colorCount).map(([k, v]) => `${colorName[k] ?? k} ${v}`).join(' · '))),
        h('div', { class: 'stat-row' }, h('span', { class: 'k' }, '大小分类'),
          h('span', { class: 'v', style: 'font-size:12px' }, Object.entries(sizeCount).map(([k, v]) => `${sizeName[k] ?? k} ${v}`).join(' · '))),
      ),
      h('div', { class: 'card', style: 'margin-top:14px;background:var(--panel-2)' },
        h('h3', { style: 'margin-bottom:8px' }, 'CFU 换算'),
        h('div', { class: 'mono', style: 'font-size:15px;font-weight:700;color:var(--accent)' }, cfu.cfuLabel),
        h('div', { class: 'muted', style: `margin-top:6px;font-size:12px;color:${cfu.countable ? 'var(--accent)' : 'var(--warn)'}` }, cfu.note),
      ),
    );
    return wrap;
  }

  const statsHost = h('div', { class: 'card' }, h('h3', {}, '计数结果'), buildStats());

  async function runSegmentation(): Promise<void> {
    const image = loadPlateImage(plate.id, plate.imageWidth, plate.imageHeight)
      ?? (() => {
        const cached = sessionStorage.getItem(`img_${plate.id}_${plate.lighting}`);
        return cached ? new ImageData(new Uint8ClampedArray(JSON.parse(cached)), plate.imageWidth, plate.imageHeight) : null;
      })();
    if (!image) { toast('图像数据缺失'); return; }
    if (!renderer) renderer = new PlateRenderer(stage.querySelector('canvas')!);
    renderer.setImage(image.data, image.width, image.height);
    result = segmentColonies(image, { mode: plate.lighting });
    segments = result.segments.map((s) => ({
      id: s.id, x: s.x, y: s.y, area: s.area, radius: s.radius,
      meanRgb: s.meanRgb, sizeClass: s.sizeClass, colorClass: s.colorClass, source: s.source,
    }));
    await store.saveCount(plate.id, result);
    statsHost.replaceChildren(h('h3', {}, '计数结果'), buildStats());
    requestAnimationFrame(paint);
    toast(`分割完成:${segments.length} 菌落,耗时 ${result.elapsedMs.toFixed(0)}ms`);
  }

  const side = h('div', { class: 'side-panel' },
    h('div', { class: 'card' },
      h('h3', {}, '操作'),
      h('button', { class: 'btn', style: 'width:100%', onclick: runSegmentation }, '▶ 运行自动分割'),
      h('div', { style: 'height:10px' }),
      h('button', {
        class: 'btn secondary', style: 'width:100%',
        onclick: () => { showLabels = !showLabels; paint(); },
      }, '切换编号显示'),
      h('div', { style: 'height:10px' }),
      h('button', {
        class: 'btn secondary', style: 'width:100%',
        onclick: () => { showColor = !showColor; paint(); },
      }, '切换颜色标注'),
    ),
    statsHost,
    h('button', { class: 'btn', onclick: () => navigate(`review/${plate.id}`) }, '进入人工复核 →'),
    h('button', { class: 'btn secondary', onclick: () => navigate(`lighting/${plate.id}`) }, '← 返回打光'),
  );

  container.append(h('div', { class: 'workbench' }, stage, side));
  requestAnimationFrame(() => {
    const cached = store.countFor(plate.id);
    if (cached) {
      segments = cached.segments;
      runSegmentation(); // 自动重算以恢复可视化
    }
  });
}

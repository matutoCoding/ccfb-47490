// 打光页面:WebGL2 显示平板,顶光/底光/暗场切换

import { h, clear, toast } from '../dom.ts';
import { store } from '../store.ts';
import { PlateRenderer } from '../webgl/renderer.ts';
import { rasterize } from '../sim/rasterizer.ts';
import { generateScene } from '../sim/scene.ts';
import type { LightingMode } from '../sim/scene.ts';
import { loadPlateImage } from './plates.ts';

const MODE_LABEL: Record<LightingMode, string> = {
  top: '顶光(反射)',
  bottom: '底光(透射)',
  darkfield: '暗场',
};

export function renderLighting(
  container: HTMLElement,
  plateId: string,
  navigate: (route: string) => void,
): void {
  clear(container);
  const found = store.plates.find((p) => p.id === plateId);
  if (!found) {
    container.append(h('div', { class: 'empty' }, '平板不存在'));
    return;
  }
  const plate = found;

  container.append(
    h('h1', { class: 'page-title' }, `打光成像 · ${plate.code}`),
    h('p', { class: 'page-sub' }, '切换三种打光方式观察菌落成像差异,随后进入自动计数'),
  );

  const stage = h('div', { class: 'stage-wrap' },
    h('canvas', { id: 'glcanvas' }),
  );
  let renderer: PlateRenderer | null = null;
  let currentMode: LightingMode = plate.lighting;

  function renderMode(mode: LightingMode): void {
    currentMode = mode;
    let image: ImageData | null = null;
    if (plate.source === 'simulation' && plate.simSeed !== undefined) {
      // 仿真平板:按所选打光重新渲染同一场景,保证三种模式几何一致
      const scene = generateScene({
        seed: plate.simSeed,
        count: plate.simTruthCount ?? 100,
        width: plate.imageWidth,
        height: plate.imageHeight,
      });
      const raster = rasterize(scene, mode);
      image = new ImageData(new Uint8ClampedArray(raster.data), raster.width, raster.height);
      sessionStorage.setItem(`img_${plate.id}_${mode}`, JSON.stringify(Array.from(image.data)));
    } else {
      // 导入图片:缓存的其它模式若无则回退原图
      const cached = sessionStorage.getItem(`img_${plate.id}_${mode}`);
      image = cached
        ? new ImageData(new Uint8ClampedArray(JSON.parse(cached)), plate.imageWidth, plate.imageHeight)
        : loadPlateImage(plate.id, plate.imageWidth, plate.imageHeight);
    }
    if (!image) { toast('图像数据缺失,请重新生成或导入'); return; }
    if (!renderer) renderer = new PlateRenderer(stage.querySelector('canvas')!);
    renderer.setImage(image.data, image.width, image.height);
    renderer.render([], false, mode);
    store.updatePlate({ id: plate.id, lighting: mode });
  }

  const tabs = h('div', { class: 'seg-tabs' },
    ...(Object.keys(MODE_LABEL) as LightingMode[]).map((m) =>
      h('button', {
        class: m === currentMode ? 'active' : '',
        onclick: () => {
          tabs.querySelectorAll('button').forEach((b) => b.classList.remove('active'));
          (tabs.querySelector(`button[data-m="${m}"]`) as HTMLElement)?.classList.add('active');
          renderMode(m);
        },
        'data-m': m,
      }, MODE_LABEL[m]),
    ),
  );

  const side = h('div', { class: 'side-panel' },
    h('div', { class: 'card' },
      h('h3', {}, '打光模式'),
      tabs,
      h('div', { class: 'muted', style: 'margin-top:12px;font-size:12px;line-height:1.7' },
        '顶光:菌落呈亮色,适合颜色与形态分类。', h('br'),
        '底光:透射成像,菌落为暗点,轮廓清晰。', h('br'),
        '暗场:散射光勾勒菌落亮环,边缘增强。',
      ),
    ),
    h('div', { class: 'card' },
      h('h3', {}, '平板信息'),
      h('div', { class: 'stat-row' }, h('span', { class: 'k' }, '来源'), h('span', { class: 'v' }, plate.source === 'simulation' ? '仿真' : '导入')),
      h('div', { class: 'stat-row' }, h('span', { class: 'k' }, '分辨率'), h('span', { class: 'v mono' }, `${plate.imageWidth}×${plate.imageHeight}`)),
      plate.simTruthCount !== undefined
        ? h('div', { class: 'stat-row' }, h('span', { class: 'k' }, '仿真真值'), h('span', { class: 'v' }, `${plate.simTruthCount}`))
        : h('div', {}),
    ),
    h('button', { class: 'btn', onclick: () => navigate(`counting/${plate.id}`) }, '进入自动计数 →'),
    h('button', { class: 'btn secondary', onclick: () => navigate('plates') }, '← 返回平板列表'),
  );

  container.append(h('div', { class: 'workbench' }, stage, side));
  // 初始渲染(等待 canvas 布局完成)
  requestAnimationFrame(() => renderMode(currentMode));
}

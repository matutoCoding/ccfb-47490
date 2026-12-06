/** 打光成像页：顶光/底光/暗场切换、亮度对比度调节、WebGL2 实时成像 */
import type { AppContext, PageResult } from '../app';
import { h } from '../dom';
import { PlateViewer } from '../PlateViewer';
import { LIGHT_MODES, type LightMode, type Plate } from '../../core/types';
import { getMedium } from '../../core/media';
import { dilutionText } from '../../core/report';

export function renderImagingPage(ctx: AppContext, param: string | null): PageResult {
  const root = h('div', {});
  const plates = [...ctx.data.plates].sort((a, b) => a.id.localeCompare(b.id));
  if (plates.length === 0) {
    root.append(
      h('div', { class: 'card' },
        h('div', { class: 'empty' },
          h('div', { class: 'big' }, '💡'),
          h('h3', {}, '还没有平板图像'),
          h('p', { class: 'muted' }, '请先到"平板"页生成 50 块测试平板或导入照片。'),
          h('button', { class: 'btn btn-primary mt-12', onClick: () => ctx.go('plates') }, '前往平板页 →'),
        ),
      ),
    );
    return { el: root };
  }

  let currentId = param && plates.some((p) => p.id === param) ? param : plates.find((p) => p.isTestSet)?.id ?? plates[0].id;
  let mode: LightMode = 'bottom';
  const adjust = { brightness: 1, contrast: 1 };
  let debounceTimer = 0;

  const viewer = new PlateViewer();
  viewer.setTool('view');

  // 右侧控制
  const plateSelect = h(
    'select',
    {
      style: { width: '100%' },
      onChange: () => {
        currentId = plateSelect.value;
        void loadCurrent();
      },
    },
    ...plates.map((p) => {
      const sample = ctx.data.samples.find((s) => s.id === p.sampleId);
      return h('option', { value: p.id, selected: p.id === currentId ? true : undefined }, `${p.name}${sample ? ` · ${sample.batchNo}` : ''}`);
    }),
  ) as HTMLSelectElement;

  const lightSwitch = h('div', { class: 'light-switch' });
  const modeDesc = h('div', { class: 'small muted', style: { minHeight: '34px', marginTop: '10px' } });
  for (const lm of LIGHT_MODES) {
    const btn = h('button', {
      type: 'button',
      class: lm.id === mode ? 'active' : '',
      onClick: () => {
        mode = lm.id;
        lightSwitch.querySelectorAll('button').forEach((b, i) => b.classList.toggle('active', LIGHT_MODES[i].id === mode));
        modeDesc.textContent = lm.desc;
        viewer.mode = mode;
        void loadCurrent();
      },
    }, h('span', { class: 'li' }, lm.id === 'top' ? '🔦' : lm.id === 'bottom' ? '⬇️' : '🌑'), h('span', {}, lm.name), h('small', {}, lm.short));
    lightSwitch.append(btn);
  }
  modeDesc.textContent = LIGHT_MODES.find((m) => m.id === mode)!.desc;

  const brightnessOut = h('output', {}, '1.00');
  const contrastOut = h('output', {}, '1.00');
  const brightnessRange = h('input', { type: 'range', min: '0.7', max: '1.4', step: '0.01', value: '1' }) as HTMLInputElement;
  const contrastRange = h('input', { type: 'range', min: '0.7', max: '1.4', step: '0.01', value: '1' }) as HTMLInputElement;
  brightnessRange.addEventListener('input', () => {
    adjust.brightness = Number(brightnessRange.value);
    brightnessOut.textContent = adjust.brightness.toFixed(2);
    scheduleRender();
  });
  contrastRange.addEventListener('input', () => {
    adjust.contrast = Number(contrastRange.value);
    contrastOut.textContent = adjust.contrast.toFixed(2);
    scheduleRender();
  });

  const infoBox = h('div', { class: 'card', style: { boxShadow: 'none', background: 'var(--bg-soft)' } });
  const coordsReadout = h('span', { class: 'mono small muted' }, '坐标 —');
  viewer.opts.onHover = (x, y) => {
    coordsReadout.textContent = x === null || y === null ? '坐标 —' : `x=${x.toFixed(0)}, y=${y.toFixed(0)}`;
  };

  const countBtn = h('button', {
    class: 'btn btn-primary',
    style: { width: '100%', padding: '11px' },
    onClick: () => ctx.go(`count/${currentId}`),
  }, '🔢 用当前打光模式自动计数 →');

  const right = h('div', {});
  right.append(
    h('div', { class: 'card' },
      h('div', { class: 'card-title' }, '选择平板'),
      plateSelect,
      h('div', { class: 'card-title', style: { marginTop: '16px' } }, '打光模式'),
      lightSwitch,
      modeDesc,
      h('div', { class: 'card-title', style: { marginTop: '16px' } }, '成像调节'),
      h('div', { class: 'slider-row' }, h('span', {}, '亮度'), brightnessRange, brightnessOut),
      h('div', { class: 'slider-row' }, h('span', {}, '对比度'), contrastRange, contrastOut),
      h('div', { class: 'flex', style: { justifyContent: 'space-between', marginTop: '6px' } },
        h('button', {
          class: 'btn btn-sm btn-ghost',
          onClick: () => {
            adjust.brightness = 1;
            adjust.contrast = 1;
            brightnessRange.value = '1';
            contrastRange.value = '1';
            brightnessOut.textContent = '1.00';
            contrastOut.textContent = '1.00';
            scheduleRender();
          },
        }, '重置调节'),
        coordsReadout,
      ),
    ),
    h('div', { class: 'card' },
      h('div', { class: 'card-title' }, '平板信息'),
      infoBox,
    ),
    h('div', { class: 'card' }, countBtn),
  );

  const workspace = h('div', { class: 'workspace' }, viewer.root, right);
  const head = h('div', { class: 'page-head' },
    h('div', {},
      h('h1', { class: 'page-title' }, '💡 打光成像'),
      h('div', { class: 'page-sub' }, '自研 WebGL2 着色器实时渲染三种光照：顶光呈现菌落立体高光，底光透射形成高对比剪影（计数首选），暗场突出浅色/微小菌落。'),
    ),
  );
  root.append(head, workspace);

  function renderInfo(p: Plate): void {
    const sample = ctx.data.samples.find((s) => s.id === p.sampleId);
    const med = p.spec ? getMedium(p.spec.mediumId) : sample ? getMedium(sample.mediumId) : null;
    const rows: [string, string][] = [
      ['平板编号', p.name],
      ['来源', p.source === 'sim' ? (p.isTestSet ? `仿真测试板 #${String(p.spec?.index ?? 0).padStart(3, '0')}` : '仿真生成') : `照片导入${p.fileName ? `（${p.fileName}）` : ''}`],
      ['培养基', med ? med.name : '—'],
      ['稀释度', sample ? `${dilutionText(sample.dilutionFactor)}（×${sample.dilutionFactor}）` : '—'],
      ['成像后端', viewer.backend === 'webgl2' ? 'WebGL2 着色器' : 'CPU 参考渲染'],
    ];
    if (p.isTestSet && p.spec) rows.push(['仿真真值', `${p.spec.trueCount} 个菌落（用于精度评估）`]);
    infoBox.replaceChildren(...rows.map(([k, v]) =>
      h('div', { class: 'flex', style: { justifyContent: 'space-between', padding: '4px 0', borderBottom: '1px dashed var(--line)' } },
        h('span', { class: 'small muted' }, k), h('span', { class: 'small', style: { fontWeight: 600, textAlign: 'right' } }, v)),
    ));
  }

  async function loadCurrent(): Promise<void> {
    const p = ctx.data.plates.find((x) => x.id === currentId);
    if (!p) return;
    viewer.setHudBadges([
      { text: LIGHT_MODES.find((m) => m.id === mode)!.name, cls: 'badge-cyan' },
      { text: viewer.backend ? (viewer.backend === 'webgl2' ? 'WebGL2' : 'CPU') : '渲染中', cls: 'badge-gray' },
    ]);
    const image = await viewer.load(p, mode, adjust);
    void image;
    viewer.setHudBadges([
      { text: LIGHT_MODES.find((m) => m.id === mode)!.name, cls: 'badge-cyan' },
      { text: viewer.backend === 'webgl2' ? 'WebGL2' : 'CPU 回退', cls: viewer.backend === 'webgl2' ? 'badge-green' : 'badge-amber' },
      { text: '960²', cls: 'badge-gray' },
    ]);
    renderInfo(p);
  }

  function scheduleRender(): void {
    window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(() => void loadCurrent(), 120);
  }

  void loadCurrent();

  return {
    el: root,
    destroy: () => {
      window.clearTimeout(debounceTimer);
      viewer.destroy();
    },
  };
}

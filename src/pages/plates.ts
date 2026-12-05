// 平板页面:仿真生成或导入平板照片,关联到样品

import { h, clear, toast } from '../dom.ts';
import { store } from '../store.ts';
import { generatePlateImage, importImageFile, makeThumbnail } from '../imaging.ts';
import { hashSeed } from '../sim/rng.ts';

let selectedSampleId = '';

export function renderPlates(container: HTMLElement, navigate: (route: string) => void): void {
  clear(container);
  container.append(
    h('h1', { class: 'page-title' }, '平板管理'),
    h('p', { class: 'page-sub' }, '为样品生成仿真平板,或导入真实平板照片'),
  );

  if (store.samples.length === 0) {
    container.append(h('div', { class: 'card empty' },
      h('div', { class: 'big' }, '🧫'),
      h('div', {}, '请先在「样品」页面创建样品,再添加平板'),
    ));
    return;
  }
  if (!selectedSampleId || !store.samples.some((s) => s.id === selectedSampleId)) {
    selectedSampleId = store.samples[0]!.id;
  }

  const sampleSelect = h('select', {},
    ...store.samples.map((s) => h('option', {
      value: s.id,
      text: `${s.batchNo} · ${s.sampleName}`,
      ...(s.id === selectedSampleId ? { selected: true } : {}),
    })),
  ) as HTMLSelectElement;
  sampleSelect.addEventListener('change', () => { selectedSampleId = sampleSelect.value; });

  const countInput = h('input', { type: 'number', value: '120', min: '10', max: '400' }) as HTMLInputElement;
  const seedInput = h('input', { placeholder: '留空随机,或输入种子', value: '' }) as HTMLInputElement;
  const sizeInput = h('select', {},
    h('option', { value: '512', text: '512×512 (快速)' }),
    h('option', { value: '768', text: '768×768 (标准)', selected: true }),
  ) as HTMLSelectElement;

  const simCard = h('div', { class: 'card' },
    h('h3', {}, '① 仿真生成平板'),
    h('div', { class: 'form-grid' },
      h('div', { class: 'field' }, h('label', {}, '所属样品'), sampleSelect),
      h('div', { class: 'field' }, h('label', {}, '目标菌落数'), countInput),
      h('div', { class: 'field' }, h('label', {}, '随机种子(可复现)'), seedInput),
      h('div', { class: 'field' }, h('label', {}, '成像分辨率'), sizeInput),
    ),
    h('div', { style: 'margin-top:14px;display:flex;gap:10px;flex-wrap:wrap' },
      h('button', {
        class: 'btn',
        onclick: async () => {
          const size = Number(sizeInput.value);
          const count = Math.max(10, Math.min(400, Number(countInput.value) || 120));
          const seed = seedInput.value.trim()
            ? hashSeed(seedInput.value.trim())
            : (Date.now() ^ (Math.random() * 0xffffffff)) >>> 0;
          const { image, truthCount } = generatePlateImage(
            { seed, count, width: size, height: size },
            'top',
          );
          const sample = store.samples.find((s) => s.id === selectedSampleId)!;
          const plate = await store.addPlate({
            sampleId: sample.id,
            code: `SIM-${String(store.plates.length + 1).padStart(3, '0')}`,
            source: 'simulation',
            lighting: 'top',
            imageWidth: size,
            imageHeight: size,
            simSeed: seed,
            simTruthCount: truthCount,
            thumbnail: makeThumbnail(image),
            reviewed: false,
          });
          sessionStorage.setItem(`img_${plate.id}`, JSON.stringify(Array.from(image.data)));
          toast(`已生成 ${plate.code},真值 ${truthCount} 菌落`);
        },
      }, '生成仿真平板'),
      h('button', {
        class: 'btn secondary',
        onclick: async () => {
          // 一键批量生成 10 个仿真平板
          const size = Number(sizeInput.value);
          const sample = store.samples.find((s) => s.id === selectedSampleId)!;
          for (let k = 0; k < 10; k++) {
            const seed = (Date.now() ^ (Math.random() * 0xffffffff) + k * 7919) >>> 0;
            const count = Math.max(10, Math.min(400, Number(countInput.value) || 120));
            const { image, truthCount } = generatePlateImage(
              { seed, count, width: size, height: size },
              'top',
            );
            const plate = await store.addPlate({
              sampleId: sample.id,
              code: `SIM-${String(store.plates.length + 1).padStart(3, '0')}`,
              source: 'simulation', lighting: 'top',
              imageWidth: size, imageHeight: size,
              simSeed: seed, simTruthCount: truthCount,
              thumbnail: makeThumbnail(image), reviewed: false,
            });
            sessionStorage.setItem(`img_${plate.id}`, JSON.stringify(Array.from(image.data)));
          }
          toast('已批量生成 10 个仿真平板');
        },
      }, '批量生成 10 个'),
    ),
  );

  // 导入
  const fileInput = h('input', { type: 'file', accept: 'image/*' }) as HTMLInputElement;
  const importCard = h('div', { class: 'card' },
    h('h3', {}, '② 导入平板照片'),
    h('div', { class: 'field' }, h('label', {}, '选择图像文件(PNG/JPG,自动缩放至 ≤1024px)'), fileInput),
    h('div', { style: 'margin-top:12px' },
      h('button', {
        class: 'btn secondary',
        onclick: async () => {
          const file = fileInput.files?.[0];
          if (!file) { toast('请先选择文件'); return; }
          const image = await importImageFile(file);
          const sample = store.samples.find((s) => s.id === selectedSampleId)!;
          const plate = await store.addPlate({
            sampleId: sample.id,
            code: `IMG-${String(store.plates.length + 1).padStart(3, '0')}`,
            source: 'import', lighting: 'top',
            imageWidth: image.width, imageHeight: image.height,
            thumbnail: makeThumbnail(image), reviewed: false,
          });
          sessionStorage.setItem(`img_${plate.id}`, JSON.stringify(Array.from(image.data)));
          toast(`已导入 ${plate.code}`);
        },
      }, '导入图像'),
    ),
  );

  container.append(simCard, importCard);

  // 平板网格
  const gridCard = h('div', { class: 'card' }, h('h3', {}, `平板列表 (${store.plates.length})`));
  if (store.plates.length === 0) {
    gridCard.append(h('div', { class: 'empty' }, '暂无平板'));
  } else {
    const grid = h('div', { class: 'grid' });
    for (const p of store.plates) {
      const sample = store.samples.find((s) => s.id === p.sampleId);
      const count = store.countFor(p.id);
      grid.append(h('div', {
        class: 'plate-card',
        onclick: () => navigate(`lighting/${p.id}`),
      },
        h('img', { src: p.thumbnail ?? '', alt: p.code }),
        h('div', { class: 'meta' },
          h('div', { class: 'code' }, p.code),
          h('div', { class: 'sub' }, sample?.batchNo ?? '—'),
          h('div', { style: 'margin-top:6px;display:flex;gap:6px' },
            p.reviewed
              ? h('span', { class: 'tag green' }, '已复核')
              : h('span', { class: 'tag gray' }, '待复核'),
            count
              ? h('span', { class: 'tag blue' }, `${count.finalCount} 菌落`)
              : h('span', { class: 'tag amber' }, '未计数'),
          ),
        ),
      ));
    }
    gridCard.append(grid);
  }
  container.append(gridCard);
}

/** 读取缓存的平板图像(由生成/导入时写入 sessionStorage) */
export function loadPlateImage(plateId: string, w: number, h: number): ImageData | null {
  const raw = sessionStorage.getItem(`img_${plateId}`);
  if (!raw) return null;
  const arr = JSON.parse(raw) as number[];
  return new ImageData(new Uint8ClampedArray(arr), w, h);
}

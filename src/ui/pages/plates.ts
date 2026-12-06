/** 平板页：50 块测试板播种、照片导入、仿真生成、平板列表与各功能页入口 */
import type { AppContext, PageResult } from '../app';
import { h, modal, confirmDialog, toast, fmtTime } from '../dom';
import { ensureTestDataset, savePlate, deletePlateCascade, saveSample } from '../../db/repository';
import { generateRandomPlate } from '../../core/simulator';
import { getMedium } from '../../core/media';
import type { Plate, Sample } from '../../core/types';

const FILTER_KEY = 'platesFilter';

interface FilterState {
  sampleId: string;
  source: string;
  q: string;
}

function readFilter(): FilterState {
  try {
    return { sampleId: '', source: 'all', q: '', ...JSON.parse(sessionStorage.getItem(FILTER_KEY) ?? '{}') };
  } catch {
    return { sampleId: '', source: 'all', q: '' };
  }
}

function uid(prefix: string): string {
  return `${prefix}-${crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(36).slice(2)}`;
}

async function ensurePhotoSample(ctx: AppContext): Promise<Sample> {
  const existing = ctx.data.samples.find((s) => s.id === 'sample-photo-default');
  if (existing) return existing;
  const s: Sample = {
    id: 'sample-photo-default',
    batchNo: 'BH-PHOTO-00',
    productName: '照片导入样品（请补录批号/稀释度）',
    mediumId: 'PCA',
    dilutionFactor: 1,
    volumeMl: 1,
    note: '导入照片自动归属；请到样品页编辑或在平板页改挂样品',
    createdAt: Date.now(),
  };
  await saveSample(s);
  return s;
}

function randomSimModal(ctx: AppContext, onDone: () => void): void {
  const sampleOptions = ctx.data.samples.length
    ? ctx.data.samples
    : [{ id: 'sample-sim-default', batchNo: 'BH-SIM-00', productName: '仿真生成样品', mediumId: 'PCA', dilutionFactor: 100, volumeMl: 1, createdAt: Date.now() } satisfies Sample];
  const sampleSel = h('select', {}, ...sampleOptions.map((s) => h('option', { value: s.id }, `${s.batchNo} · ${s.productName}`))) as HTMLSelectElement;
  const densitySel = h('select', {},
    h('option', { value: 'sparse' }, '稀疏（约 15–35 菌落）'),
    h('option', { value: 'normal', selected: true }, '常规（约 35–90 菌落）'),
    h('option', { value: 'dense' }, '密集（约 90–150 菌落，多粘连）'),
  ) as HTMLSelectElement;

  const content = h('form', {
    onSubmit: async (e: Event) => {
      e.preventDefault();
      const density = densitySel.value as 'sparse' | 'normal' | 'dense';
      const id = uid('plate-sim');
      const spec = generateRandomPlate(id, density);
      let sampleId = sampleSel.value;
      if (!ctx.data.samples.some((s) => s.id === sampleId)) {
        const s = sampleOptions[0];
        await saveSample(s);
        sampleId = s.id;
      }
      const plate: Plate = {
        id,
        sampleId,
        name: `仿真平板 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`,
        source: 'sim',
        spec,
        lightMode: 'bottom',
        createdAt: Date.now(),
      };
      await savePlate(plate);
      handle.close();
      toast(`已生成仿真平板（真值 ${spec.trueCount} 个菌落）`, 'ok');
      onDone();
    },
  },
    h('div', { class: 'field' }, h('label', {}, '归属样品'), sampleSel),
    h('div', { class: 'field' }, h('label', {}, '密度 / 粘连程度'), densitySel),
    h('div', { class: 'modal-foot' },
      h('button', { type: 'button', class: 'btn', onClick: () => handle.close() }, '取消'),
      h('button', { type: 'submit', class: 'btn btn-primary' }, '生成平板'),
    ),
  );
  const handle = modal(content);
}

export function renderPlatesPage(ctx: AppContext): PageResult {
  const root = h('div', {});
  const filter = readFilter();

  // 从样品页跳转带过来的筛选
  const presetSample = sessionStorage.getItem('platesSampleFilter');
  if (presetSample) {
    filter.sampleId = presetSample;
    sessionStorage.removeItem('platesSampleFilter');
  }

  const fileInput = h('input', { type: 'file', accept: 'image/*', multiple: true, style: { display: 'none' } }) as HTMLInputElement;

  const seedBtn = h('button', {
    class: 'btn btn-accent',
    onClick: async () => {
      const hasTest = ctx.data.plates.some((p) => p.isTestSet);
      if (hasTest) {
        const ok = await confirmDialog('50 块测试数据集已存在。重新生成将覆盖旧测试集及其计数记录（确定性种子，场景一致）。是否继续？', '重新生成测试集');
        if (!ok) return;
      }
      seedBtn.disabled = true;
      seedBtn.textContent = '正在生成 50 块平板…';
      try {
        const res = await ensureTestDataset(true);
        toast(`测试数据集就绪：${res.samples.length} 个样品 / ${res.plates.length} 块平板`, 'ok', 5000);
        await ctx.reload();
      } catch (err) {
        console.error(err);
        toast('生成失败：' + String(err), 'err');
        seedBtn.disabled = false;
        seedBtn.textContent = '一键生成 50 块测试平板';
      }
    },
  }, '🧫 一键生成 50 块测试平板');

  const importBtn = h('button', { class: 'btn btn-primary', onClick: () => fileInput.click() }, '📷 导入平板照片');
  const simBtn = h('button', { class: 'btn', onClick: () => randomSimModal(ctx, () => ctx.reload()) }, '✨ 仿真生成新平板');

  fileInput.addEventListener('change', async () => {
    const files = Array.from(fileInput.files ?? []);
    if (!files.length) return;
    try {
      let sampleId = filter.sampleId && ctx.data.samples.some((s) => s.id === filter.sampleId) ? filter.sampleId : ctx.data.samples[0]?.id;
      if (!sampleId) {
        sampleId = (await ensurePhotoSample(ctx)).id;
      }
      for (const file of files) {
        const id = uid('plate-photo');
        const plate: Plate = {
          id,
          sampleId,
          name: file.name.replace(/\.[^.]+$/, '').slice(0, 40) || `照片平板 ${Date.now()}`,
          source: 'photo',
          imageBlob: file,
          fileName: file.name,
          lightMode: 'bottom',
          createdAt: Date.now(),
        };
        await savePlate(plate);
      }
      toast(`已导入 ${files.length} 张照片`, 'ok');
      fileInput.value = '';
      await ctx.reload();
    } catch (err) {
      console.error(err);
      toast('导入失败：' + String(err), 'err');
    }
  });

  const head = h('div', { class: 'page-head' },
    h('div', {},
      h('h1', { class: 'page-title' }, '🧫 平板管理'),
      h('div', { class: 'page-sub' }, '50 块确定性仿真测试板（含粘连簇/多色/干扰物与真值）用于精度验证；也可导入真实平板照片或随时仿真生成。'),
    ),
    h('div', { class: 'page-actions' }, seedBtn, importBtn, simBtn, fileInput),
  );

  // 筛选栏
  const sampleSel = h('select', {
    style: { width: 'auto', minWidth: '180px' },
    onChange: () => {
      filter.sampleId = sampleSel.value;
      persist();
      renderList();
    },
  }, h('option', { value: '' }, '全部样品'), ...ctx.data.samples.map((s) => h('option', { value: s.id, selected: s.id === filter.sampleId ? true : undefined }, `${s.batchNo} · ${s.productName}`))) as HTMLSelectElement;
  sampleSel.value = filter.sampleId;

  const sourceSel = h('select', {
    style: { width: 'auto' },
    onChange: () => {
      filter.source = sourceSel.value;
      persist();
      renderList();
    },
  },
    h('option', { value: 'all', selected: filter.source === 'all' ? true : undefined }, '全部来源'),
    h('option', { value: 'sim', selected: filter.source === 'sim' ? true : undefined }, '仿真'),
    h('option', { value: 'photo', selected: filter.source === 'photo' ? true : undefined }, '照片导入'),
  ) as HTMLSelectElement;
  sourceSel.value = filter.source;

  const qInput = h('input', {
    type: 'search',
    placeholder: '搜索平板名称 / 批号',
    style: { width: '220px' },
    value: filter.q,
    onInput: () => {
      filter.q = qInput.value;
      persist();
      renderList();
    },
  }) as HTMLInputElement;

  const filterBar = h('div', { class: 'card flex flex-wrap', style: { marginBottom: '16px', gap: '10px' } },
    h('span', { class: 'small muted' }, '筛选：'), sampleSel, sourceSel, qInput,
    h('span', { class: 'grow' }),
    h('span', { class: 'badge badge-gray', id: 'plate-count-badge' }, ''),
  );

  const listCard = h('div', { class: 'card' });

  function persist(): void {
    sessionStorage.setItem(FILTER_KEY, JSON.stringify(filter));
  }

  function renderList(): void {
    const countMap = new Map(ctx.data.counts.map((c) => [c.plateId, c]));
    const sampleMap = new Map(ctx.data.samples.map((s) => [s.id, s]));
    let plates = [...ctx.data.plates].sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
    if (filter.sampleId) plates = plates.filter((p) => p.sampleId === filter.sampleId);
    if (filter.source !== 'all') plates = plates.filter((p) => p.source === filter.source);
    if (filter.q.trim()) {
      const q = filter.q.trim().toLowerCase();
      plates = plates.filter((p) => p.name.toLowerCase().includes(q) || (sampleMap.get(p.sampleId)?.batchNo.toLowerCase().includes(q) ?? false));
    }
    const badge = filterBar.querySelector('#plate-count-badge');
    if (badge) badge.textContent = `共 ${plates.length} 块`;

    listCard.replaceChildren();
    if (plates.length === 0) {
      listCard.append(h('div', { class: 'empty' },
        h('div', { class: 'big' }, '🔍'),
        h('h3', {}, '没有符合条件的平板'),
        h('p', { class: 'muted' }, ctx.data.plates.length === 0 ? '点击上方"一键生成 50 块测试平板"开始。' : '调整筛选条件，或导入/生成新平板。'),
      ));
      return;
    }

    const rows = plates.map((p) => {
      const sample = sampleMap.get(p.sampleId);
      const med = p.spec ? getMedium(p.spec.mediumId) : sample ? getMedium(sample.mediumId) : null;
      const rec = countMap.get(p.id);
      const countCell = rec
        ? h('span', { class: `badge ${rec.status === 'reviewed' ? 'badge-green' : 'badge-blue'}` },
            rec.status === 'reviewed' ? `复核 ${rec.colonies.length}` : `自动 ${rec.colonies.length}`)
        : h('span', { class: 'badge badge-gray' }, '未计数');
      const truthCell = p.isTestSet && p.spec
        ? h('span', { class: 'mono', style: { color: 'var(--brand-dark)', fontWeight: 700 } }, String(p.spec.trueCount))
        : h('span', { class: 'muted' }, '—');
      const sourceBadge = p.source === 'sim'
        ? h('span', { class: 'badge badge-cyan' }, p.isTestSet ? `测试 #${String(p.spec?.index ?? 0).padStart(3, '0')}` : '仿真')
        : h('span', { class: 'badge badge-amber' }, '照片');
      const go = (route: string): (() => void) => () => ctx.go(`${route}/${p.id}`);
      return h('tr', {},
        h('td', {}, h('div', { style: { fontWeight: 700 } }, p.name), h('div', { class: 'small muted mono' }, p.id.slice(0, 22))),
        h('td', {}, sample ? `${sample.batchNo}` : h('span', { class: 'badge badge-red' }, '样品缺失'), sample ? h('div', { class: 'small muted' }, sample.productName) : null),
        h('td', {}, med ? h('span', { class: 'flex' }, h('span', { class: 'dot', style: { background: `rgb(${med.agar.join(',')})`, border: '1px solid var(--line-strong)' } }), h('span', { class: 'small' }, med.id)) : '—'),
        h('td', { class: 'num' }, truthCell),
        h('td', {}, sourceBadge),
        h('td', {}, countCell, rec ? h('div', { class: 'small muted' }, `${rec.segmentMs.toFixed(0)}ms · ${rec.mode === 'bottom' ? '底光' : rec.mode === 'top' ? '顶光' : '暗场'}`) : null),
        h('td', { class: 'small muted' }, fmtTime(p.createdAt)),
        h('td', {}, h('div', { class: 'row-actions' },
          h('button', { class: 'btn btn-sm', title: '打光成像', onClick: go('imaging') }, '💡 打光'),
          h('button', { class: 'btn btn-sm btn-primary', title: '自动计数', onClick: go('count') }, '🔢 计数'),
          h('button', { class: 'btn btn-sm', title: '人工复核', onClick: go('review') }, '✅ 复核'),
          h('button', {
            class: 'btn btn-sm btn-danger',
            title: '删除平板',
            onClick: async () => {
              const ok = await confirmDialog(`删除平板「${p.name}」及其计数记录？`, '删除平板');
              if (!ok) return;
              await deletePlateCascade(p.id);
              toast('平板已删除', 'ok');
              await ctx.reload();
            },
          }, '🗑'),
        )),
      );
    });

    listCard.append(h('div', { class: 'table-wrap' },
      h('table', { class: 'data' },
        h('thead', {}, h('tr', {},
          h('th', {}, '平板'), h('th', {}, '所属样品'), h('th', {}, '培养基'), h('th', { class: 'num' }, '真值'),
          h('th', {}, '来源'), h('th', {}, '计数状态'), h('th', {}, '创建时间'), h('th', {}, '操作'),
        )),
        h('tbody', {}, ...rows),
      ),
    ));
  }

  root.append(head, filterBar, listCard);
  renderList();
  return { el: root };
}

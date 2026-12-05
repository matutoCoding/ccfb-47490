// 样品页面:录入批号、稀释度、培养基,查看样品列表

import { h, clear, fmtTime } from '../dom.ts';
import { store } from '../store.ts';

const MEDIA = [
  'PCA 平板计数琼脂',
  'VRBA 结晶紫中性红胆盐琼脂',
  'MRS 乳酸菌琼脂',
  'NA 营养琼脂',
  'Baird-Parker 琼脂',
];

export function renderSamples(container: HTMLElement): void {
  clear(container);
  container.append(
    h('h1', { class: 'page-title' }, '样品管理'),
    h('p', { class: 'page-sub' }, '录入检测样品的批号、稀释度与培养基信息'),
  );

  // 录入表单
  const batchNo = h('input', { placeholder: '如 LOT20261206-01', value: `LOT${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-01` }) as HTMLInputElement;
  const sampleName = h('input', { placeholder: '样品名称,如 巴氏杀菌乳', value: '待测样品' }) as HTMLInputElement;
  const dilution = h('select', {},
    ...[10, 100, 1000, 10000].map((d) => h('option', { value: String(d), text: `10^-${Math.log10(d)} (${d}倍)` })),
  ) as HTMLSelectElement;
  const medium = h('select', {}, ...MEDIA.map((m) => h('option', { text: m }))) as HTMLSelectElement;
  const inoculum = h('input', { type: 'number', value: '1', min: '0.1', step: '0.1' }) as HTMLInputElement;
  const note = h('textarea', { rows: '2', placeholder: '备注(可选)' }) as HTMLTextAreaElement;

  const form = h('div', { class: 'card' },
    h('h3', {}, '新增样品'),
    h('div', { class: 'form-grid' },
      h('div', { class: 'field' }, h('label', {}, '批号'), batchNo),
      h('div', { class: 'field' }, h('label', {}, '样品名称'), sampleName),
      h('div', { class: 'field' }, h('label', {}, '稀释度'), dilution),
      h('div', { class: 'field' }, h('label', {}, '培养基'), medium),
      h('div', { class: 'field' }, h('label', {}, '接种体积 (mL)'), inoculum),
      h('div', { class: 'field' }, h('label', {}, '备注'), note),
    ),
    h('div', { style: 'margin-top:14px' },
      h('button', {
        class: 'btn',
        onclick: async () => {
          if (!batchNo.value.trim()) { batchNo.focus(); return; }
          await store.addSample({
            batchNo: batchNo.value.trim(),
            sampleName: sampleName.value.trim() || '未命名样品',
            dilution: Number(dilution.value),
            medium: medium.value,
            inoculumMl: Number(inoculum.value) || 1,
            note: note.value || undefined,
          });
          note.value = '';
        },
      }, '保存样品'),
    ),
  );
  container.append(form);

  // 样品列表
  const listCard = h('div', { class: 'card' }, h('h3', {}, `样品列表 (${store.samples.length})`));
  if (store.samples.length === 0) {
    listCard.append(h('div', { class: 'empty' }, '暂无样品,请先录入'));
  } else {
    const table = h('table', {},
      h('thead', {}, h('tr', {},
        h('th', {}, '批号'), h('th', {}, '名称'), h('th', {}, '稀释度'),
        h('th', {}, '培养基'), h('th', {}, '接种量'), h('th', {}, '创建时间'), h('th', {}, '操作'),
      )),
      h('tbody', {}),
    );
    const tbody = table.querySelector('tbody')!;
    for (const s of store.samples) {
      const plateCount = store.plates.filter((p) => p.sampleId === s.id).length;
      tbody.append(h('tr', {},
        h('td', { class: 'mono' }, s.batchNo),
        h('td', {}, s.sampleName),
        h('td', {}, `10^-${Math.log10(s.dilution)}`),
        h('td', {}, s.medium),
        h('td', {}, `${s.inoculumMl} mL`),
        h('td', { class: 'muted' }, fmtTime(s.createdAt)),
        h('td', {},
          h('span', { class: 'tag blue', style: 'margin-right:8px' }, `${plateCount} 平板`),
          h('button', {
            class: 'btn danger small',
            onclick: () => {
              if (confirm(`删除样品 ${s.batchNo}?其下平板将一并删除`)) store.deleteSample(s.id);
            },
          }, '删除'),
        ),
      ));
    }
    listCard.append(table);
  }
  container.append(listCard);
}

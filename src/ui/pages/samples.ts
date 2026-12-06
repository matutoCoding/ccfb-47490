/** 样品页：样品批次录入（批号、样品名称、培养基、稀释度、接种量）与管理 */
import type { AppContext, PageResult } from '../app';
import { h, modal, confirmDialog, toast, fmtTime } from '../dom';
import { MEDIA, getMedium } from '../../core/media';
import { saveSample, deleteSampleCascade } from '../../db/repository';
import { dilutionText } from '../../core/report';
import type { Sample } from '../../core/types';

const DILUTION_PRESETS = [10, 100, 1000, 10000, 100000];

function nextBatchNo(existing: Sample[]): string {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const todays = existing.filter((s) => s.batchNo.includes(ymd)).length;
  return `BH-${ymd}-${String(todays + 1).padStart(2, '0')}`;
}

function sampleForm(ctx: AppContext, onSaved: () => void): HTMLElement {
  const batchInput = h('input', { type: 'text', value: nextBatchNo(ctx.data.samples), placeholder: '如 BH-20261207-01' }) as HTMLInputElement;
  const nameInput = h('input', { type: 'text', placeholder: '如 巴氏杀菌乳 / 熟卤牛肉' }) as HTMLInputElement;
  const mediumSelect = h(
    'select',
    {},
    ...MEDIA.map((m) => h('option', { value: m.id }, `${m.name}（琼脂 ${m.agarTone}）`)),
  ) as HTMLSelectElement;
  const dilSelect = h(
    'select',
    {},
    ...DILUTION_PRESETS.map((f) => h('option', { value: String(f) }, `${dilutionText(f)}（稀释倍数 ×${f}）`)),
    h('option', { value: 'custom' }, '自定义…'),
  ) as HTMLSelectElement;
  const dilCustom = h('input', { type: 'number', min: '1', step: '1', value: '50', style: { display: 'none' } }) as HTMLInputElement;
  const volInput = h('input', { type: 'number', min: '0.1', step: '0.1', value: '1' }) as HTMLInputElement;
  const noteInput = h('input', { type: 'text', placeholder: '可选备注' }) as HTMLInputElement;

  dilSelect.addEventListener('change', () => {
    dilCustom.style.display = dilSelect.value === 'custom' ? '' : 'none';
  });

  const form = h(
    'form',
    {
      onSubmit: async (e: Event) => {
        e.preventDefault();
        const batchNo = batchInput.value.trim();
        const productName = nameInput.value.trim();
        if (!batchNo) {
          toast('请填写样品批号', 'warn');
          return;
        }
        if (ctx.data.samples.some((s) => s.batchNo === batchNo)) {
          toast('该批号已存在', 'err');
          return;
        }
        const dilutionFactor = dilSelect.value === 'custom' ? Math.max(1, Number(dilCustom.value) || 1) : Number(dilSelect.value);
        const sample: Sample = {
          id: `sample-${crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(36).slice(2)}`,
          batchNo,
          productName: productName || '未命名样品',
          mediumId: mediumSelect.value,
          dilutionFactor,
          volumeMl: Math.max(0.1, Number(volInput.value) || 1),
          note: noteInput.value.trim() || undefined,
          createdAt: Date.now(),
        };
        await saveSample(sample);
        handle.close();
        toast(`样品 ${batchNo} 已创建`, 'ok');
        onSaved();
      },
    },
    h('div', { class: 'field' }, h('label', { for: 'f-batch' }, '样品批号 *'), batchInput),
    h('div', { class: 'field' }, h('label', {}, '样品名称'), nameInput),
    h('div', { class: 'field-row' },
      h('div', { class: 'field' }, h('label', {}, '培养基'), mediumSelect),
      h('div', { class: 'field' }, h('label', {}, '稀释度'), dilSelect),
    ),
    h('div', { class: 'field' }, h('label', {}, '自定义稀释倍数'), dilCustom),
    h('div', { class: 'field-row' },
      h('div', { class: 'field' }, h('label', {}, '平板接种量 (mL)'), volInput),
      h('div', { class: 'field' }, h('label', {}, '备注'), noteInput),
    ),
    h('div', { class: 'modal-foot' },
      h('button', { type: 'button', class: 'btn', onClick: () => handle.close() }, '取消'),
      h('button', { type: 'submit', class: 'btn btn-primary' }, '保存样品'),
    ),
  );

  const handle = modal(form, { wide: false });
  return form;
}

export function renderSamplesPage(ctx: AppContext): PageResult {
  const root = h('div', {});

  const testCount = ctx.data.samples.filter((s) => s.isTestSet).length;
  const totalPlates = ctx.data.plates.length;

  const head = h(
    'div',
    { class: 'page-head' },
    h(
      'div',
      {},
      h('h1', { class: 'page-title' }, '🧪 样品管理'),
      h('div', { class: 'page-sub' }, '录入检验样品的批号、稀释度与培养基；每个样品下可挂多块平板，报表按稀释倍数换算菌落总数。'),
    ),
    h('div', { class: 'page-actions' },
      h('button', {
        class: 'btn btn-primary',
        onClick: () => sampleForm(ctx, () => ctx.reload()),
      }, '＋ 新建样品'),
    ),
  );

  const stats = h('div', { class: 'grid grid-3', style: { marginBottom: '16px' } },
    statCard('样品批次', String(ctx.data.samples.length), `含测试集 ${testCount} 个`),
    statCard('关联平板', String(totalPlates), `测试平板 ${ctx.data.plates.filter((p) => p.isTestSet).length} 块`),
    statCard('培养基种类', String(new Set(ctx.data.samples.map((s) => s.mediumId)).size), MEDIA.map((m) => m.id).join(' / ')),
  );

  const tableCard = h('div', { class: 'card' },
    h('div', { class: 'card-title' }, '样品列表', h('span', { class: 'hint' }, '删除样品将同时删除其平板与计数记录')),
  );

  if (ctx.data.samples.length === 0) {
    tableCard.append(
      h('div', { class: 'empty' },
        h('div', { class: 'big' }, '🧫'),
        h('h3', {}, '还没有样品'),
        h('p', { class: 'muted' }, '点击右上角"新建样品"开始，或到"平板"页一键生成 50 块测试平板（会自动创建 5 个测试样品）。'),
        h('button', { class: 'btn btn-primary mt-12', onClick: () => ctx.go('plates') }, '前往平板页生成测试数据 →'),
      ),
    );
  } else {
    const sorted = [...ctx.data.samples].sort((a, b) => b.createdAt - a.createdAt);
    const rows = sorted.map((s) => {
      const med = getMedium(s.mediumId);
      const plateCount = ctx.data.plates.filter((p) => p.sampleId === s.id).length;
      const counted = ctx.data.counts.filter((c) => ctx.data.plates.some((p) => p.id === c.plateId && p.sampleId === s.id)).length;
      const agarDot = h('span', { class: 'dot', style: { background: `rgb(${med.agar.join(',')})`, border: '1px solid var(--line-strong)' } });
      const delBtn = h('button', {
        class: 'btn btn-sm btn-danger',
        onClick: async () => {
          const ok = await confirmDialog(
            `确定删除样品「${s.batchNo} ${s.productName}」？其下 ${plateCount} 块平板及全部计数/复核记录将被删除，此操作不可撤销。`,
            '删除样品',
          );
          if (!ok) return;
          await deleteSampleCascade(s.id, ctx.data.plates);
          toast('样品已删除', 'ok');
          await ctx.reload();
        },
      }, '删除');
      const viewBtn = h('button', {
        class: 'btn btn-sm',
        onClick: () => {
          sessionStorage.setItem('platesSampleFilter', s.id);
          ctx.go('plates');
        },
      }, `平板 ${plateCount}`);
      return h('tr', {},
        h('td', {}, h('div', { style: { fontWeight: 700 } }, s.batchNo), s.isTestSet ? h('span', { class: 'badge badge-cyan mt-8' }, '测试集') : null),
        h('td', {}, s.productName, s.note ? h('div', { class: 'small muted' }, s.note) : null),
        h('td', {}, h('span', { class: 'flex' }, agarDot, h('span', {}, med.name))),
        h('td', { class: 'num' }, dilutionText(s.dilutionFactor), h('div', { class: 'small muted' }, `×${s.dilutionFactor}`)),
        h('td', { class: 'num' }, `${s.volumeMl} mL`),
        h('td', { class: 'num' }, `${plateCount} / ${counted} 已计数`),
        h('td', { class: 'small muted' }, fmtTime(s.createdAt)),
        h('td', {}, h('div', { class: 'row-actions' }, viewBtn, delBtn)),
      );
    });
    const table = h('div', { class: 'table-wrap' },
      h('table', { class: 'data' },
        h('thead', {}, h('tr', {},
          h('th', {}, '批号'), h('th', {}, '样品名称'), h('th', {}, '培养基'), h('th', { class: 'num' }, '稀释度'),
          h('th', { class: 'num' }, '接种量'), h('th', { class: 'num' }, '平板/计数'), h('th', {}, '创建时间'), h('th', {}, '操作'),
        )),
        h('tbody', {}, ...rows),
      ),
    );
    tableCard.append(table);
  }

  root.append(head, stats, tableCard);
  return { el: root };
}

function statCard(label: string, value: string, sub: string): HTMLElement {
  return h('div', { class: 'stat' }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), h('div', { class: 'sub' }, sub));
}

// 页面 1：样品管理（录入批号、稀释度、培养基）

import type { AppCtx, PageMount } from './context';
import { esc, fmtTime, modal, toast } from './components';
import { dilutionFactor } from '../core/report';
import type { Sample } from '../core/types';

const MEDIA_OPTIONS = [
  '平板计数琼脂(PCA)',
  '营养琼脂(NA)',
  '孟加拉红琼脂(RBA)',
  '马铃薯葡萄糖琼脂(PDA)',
  '月桂基硫酸盐胰蛋白胨肉汤(LST)',
  '结晶紫中性红胆盐琼脂(VRBA)',
  '伊红美蓝琼脂(EMB)',
];

function blankSample(): Sample {
  return {
    id: `sample-${Date.now().toString(36)}`,
    name: '',
    batchNo: '',
    dilutionExponent: 2,
    medium: MEDIA_OPTIONS[0],
    volumeMl: 1,
    matrix: '',
    createdAt: Date.now(),
  };
}

function sampleFormHTML(s: Sample): string {
  const expOptions = [0, 1, 2, 3, 4]
    .map((d) => `<option value="${d}" ${s.dilutionExponent === d ? 'selected' : ''}>10^-${d}（1:${dilutionFactor(d)}）${d === 0 ? ' 原液' : ''}</option>`)
    .join('');
  const mediaOptions = MEDIA_OPTIONS.map((m) => `<option value="${esc(m)}" ${s.medium === m ? 'selected' : ''}>`).join('');
  return `
  <form id="sample-form" class="form-grid">
    <label class="field"><span>样品名称 *</span>
      <input name="name" required maxlength="40" value="${esc(s.name)}" placeholder="如：熟卤牛肉" />
    </label>
    <label class="field"><span>批号 *</span>
      <input name="batchNo" required maxlength="40" value="${esc(s.batchNo)}" placeholder="如：LT20261201-01" />
    </label>
    <label class="field"><span>稀释度</span>
      <select name="dilutionExponent">${expOptions}</select>
    </label>
    <label class="field"><span>培养基</span>
      <input name="medium" list="media-list" required maxlength="40" value="${esc(s.medium)}" />
      <datalist id="media-list">${mediaOptions}</datalist>
    </label>
    <label class="field"><span>接种量 (mL/板)</span>
      <input name="volumeMl" type="number" min="0.1" max="10" step="0.1" value="${s.volumeMl}" />
    </label>
    <label class="field"><span>样品基质/备注</span>
      <input name="matrix" maxlength="60" value="${esc(s.matrix ?? '')}" placeholder="如：熟肉制品" />
    </label>
  </form>`;
}

function openSampleModal(ctx: AppCtx, existing: Sample | null, onSaved: () => void): void {
  const s = existing ? { ...existing } : blankSample();
  modal({
    title: existing ? '编辑样品' : '新增样品',
    bodyHTML: sampleFormHTML(s),
    okText: '保存样品',
    width: 640,
    onOk: () => {
      const form = document.getElementById('sample-form') as HTMLFormElement;
      if (!form) return;
      const fd = new FormData(form);
      const name = String(fd.get('name') ?? '').trim();
      const batchNo = String(fd.get('batchNo') ?? '').trim();
      const medium = String(fd.get('medium') ?? '').trim();
      if (!name || !batchNo || !medium) {
        toast('请填写样品名称、批号和培养基', 'err');
        return false;
      }
      s.name = name;
      s.batchNo = batchNo;
      s.medium = medium;
      s.dilutionExponent = Number(fd.get('dilutionExponent') ?? 2);
      s.volumeMl = Number(fd.get('volumeMl') ?? 1) || 1;
      s.matrix = String(fd.get('matrix') ?? '').trim();
      ctx.repo.saveSample(s).then(() => {
        toast(`样品「${name}」已保存`, 'ok');
        ctx.bumpData();
        onSaved();
      });
    },
  });
}

export const mountSamples: PageMount = (container, ctx, param) => {
  let alive = true;
  container.innerHTML = `
    <div class="page-head">
      <div>
        <h2>样品管理</h2>
        <p class="page-desc">登记样品批号、稀释度与培养基；每个样品下的平板用于计数与报表换算。</p>
      </div>
      <button class="btn btn-primary" id="btn-add-sample">＋ 新增样品</button>
    </div>
    <div class="stat-grid" id="sample-stats"><div class="loading-card">加载中…</div></div>
    <div class="card">
      <div class="card-h"><h3>样品列表</h3><span class="muted" id="sample-count"></span></div>
      <div class="table-wrap">
        <table class="tbl">
          <thead><tr>
            <th>样品名称</th><th>批号</th><th>稀释度</th><th>培养基</th><th>接种量</th>
            <th>平板数</th><th>计数状态</th><th>登记时间</th><th class="col-actions">操作</th>
          </tr></thead>
          <tbody id="sample-tbody"></tbody>
        </table>
      </div>
    </div>`;

  const addBtn = container.querySelector('#btn-add-sample')!;
  addBtn.addEventListener('click', () => openSampleModal(ctx, null, () => render()));

  async function render(): Promise<void> {
    const [samples, plates, results] = await Promise.all([
      ctx.repo.listSamples(),
      ctx.repo.listPlates(),
      ctx.repo.listResults(),
    ]);
    if (!alive || !container.isConnected) return;
    const resultMap = new Map(results.map((r) => [r.plateId, r]));
    const statsEl = container.querySelector('#sample-stats')!;
    const countedPlates = plates.filter((p) => resultMap.has(p.id)).length;
    const reviewedPlates = results.filter((r) => r.status === 'reviewed').length;
    statsEl.innerHTML = `
      <div class="stat-card"><div class="stat-num">${samples.length}</div><div class="stat-label">样品</div></div>
      <div class="stat-card"><div class="stat-num">${plates.length}</div><div class="stat-label">平板</div></div>
      <div class="stat-card stat-ok"><div class="stat-num">${countedPlates}</div><div class="stat-label">已计数</div></div>
      <div class="stat-card stat-warn"><div class="stat-num">${reviewedPlates}</div><div class="stat-label">已复核</div></div>`;
    container.querySelector('#sample-count')!.textContent = `共 ${samples.length} 个样品`;

    const tbody = container.querySelector('#sample-tbody')!;
    if (samples.length === 0) {
      tbody.innerHTML = `<tr><td colspan="9" class="empty-row">还没有样品，点击右上角「新增样品」开始；系统已预置 10 个测试样品与 50 张仿真平板。</td></tr>`;
      return;
    }
    tbody.innerHTML = samples
      .map((s) => {
        const sp = plates.filter((p) => p.sampleId === s.id);
        const done = sp.filter((p) => resultMap.has(p.id)).length;
        const rev = sp.filter((p) => resultMap.get(p.id)?.status === 'reviewed').length;
        const status = done === 0 ? '<span class="badge badge-gray">未计数</span>'
          : rev === sp.length && sp.length > 0 ? '<span class="badge badge-green">已复核</span>'
          : `<span class="badge badge-blue">${done}/${sp.length} 已计数</span>`;
        return `<tr data-id="${esc(s.id)}">
          <td class="strong">${esc(s.name)}<div class="sub">${esc(s.matrix ?? '')}</div></td>
          <td><code>${esc(s.batchNo)}</code></td>
          <td>10^-${s.dilutionExponent}<div class="sub">1:${dilutionFactor(s.dilutionExponent)}</div></td>
          <td>${esc(s.medium)}</td>
          <td>${s.volumeMl} mL</td>
          <td>${sp.length}</td>
          <td>${status}</td>
          <td class="nowrap">${fmtTime(s.createdAt)}</td>
          <td class="col-actions">
            <button class="btn btn-sm btn-ghost act-plates" data-id="${esc(s.id)}">平板</button>
            <button class="btn btn-sm btn-ghost act-edit" data-id="${esc(s.id)}">编辑</button>
            <button class="btn btn-sm btn-danger-ghost act-del" data-id="${esc(s.id)}">删除</button>
          </td>
        </tr>`;
      })
      .join('');

    tbody.querySelectorAll('.act-edit').forEach((b) =>
      b.addEventListener('click', () => {
        const s = samples.find((x) => x.id === (b as HTMLElement).dataset.id)!;
        openSampleModal(ctx, s, () => render());
      }),
    );
    tbody.querySelectorAll('.act-plates').forEach((b) =>
      b.addEventListener('click', () => ctx.navigate(`#/plates/${(b as HTMLElement).dataset.id}`)),
    );
    tbody.querySelectorAll('.act-del').forEach((b) =>
      b.addEventListener('click', async () => {
        const id = (b as HTMLElement).dataset.id!;
        const s = samples.find((x) => x.id === id)!;
        const sp = plates.filter((p) => p.sampleId === id);
        const ok = await new Promise<boolean>((resolve) => {
          modal({
            title: '删除样品',
            bodyHTML: `<p>确定删除样品 <b>${esc(s.name)}</b>（批号 ${esc(s.batchNo)}）？</p>
              <p class="muted">将同时删除其下 ${sp.length} 张平板的记录、计数结果与复核事件，此操作不可撤销。</p>`,
            okText: '确认删除',
            onOk: () => resolve(true),
          });
          const obs = new MutationObserver(() => {
            if (!document.querySelector('.modal-overlay')) { obs.disconnect(); resolve(false); }
          });
          obs.observe(document.body, { childList: true, subtree: true });
        });
        if (!ok) return;
        for (const p of sp) await ctx.repo.purgePlateData(p.id);
        for (const p of sp) await ctx.repo.deletePlate(p.id);
        await ctx.repo.deleteSample(id);
        ctx.bumpData();
        toast(`样品「${s.name}」已删除`, 'ok');
        render();
      }),
    );
  }

  void render();
  void param;
  return () => { alive = false; };
};

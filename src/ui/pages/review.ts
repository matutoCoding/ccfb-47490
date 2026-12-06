/** 人工复核页：在自动分割结果上点选增删菌落、撤销/重置，改动即时写入 IndexedDB */
import type { AppContext, PageResult } from '../app';
import { h } from '../dom';
import { PlateViewer, type ViewerMark, type ViewerTool } from '../PlateViewer';
import { segmentPlate, toAppColonies } from '../../vision/segment';
import { saveCount } from '../../db/repository';
import { classifyColorRobust } from '../../core/color';
import { COLOR_CLASS_META, SIZE_CLASS_META, type Colony, type CountRecord, type LightMode, type Plate } from '../../core/types';
import { ALGORITHM_VERSION } from '../../core/constants';

const CLASS_STROKE: Record<string, string> = {
  cream: '#b08d57', white: '#64748b', yellow: '#ca8a04', amber: '#b45309',
  pink: '#db2777', red: '#dc2626', green: '#15803d',
};

export function renderReviewPage(ctx: AppContext, param: string | null): PageResult {
  const root = h('div', {});
  const plates = [...ctx.data.plates].sort((a, b) => a.id.localeCompare(b.id));
  if (plates.length === 0) {
    root.append(h('div', { class: 'card' }, h('div', { class: 'empty' },
      h('div', { class: 'big' }, '✅'), h('h3', {}, '还没有平板'),
      h('p', { class: 'muted' }, '请先在"平板"页生成测试数据。'),
      h('button', { class: 'btn btn-primary mt-12', onClick: () => ctx.go('plates') }, '前往平板页 →'),
    )));
    return { el: root };
  }

  let currentId = param && plates.some((p) => p.id === param) ? param : plates.find((p) => p.isTestSet)?.id ?? plates[0].id;
  const plate = (): Plate => plates.find((p) => p.id === currentId)!;

  const viewer = new PlateViewer();
  let record: CountRecord | null = null;
  let colonies: Colony[] = [];
  let selectedId: number | null = null;
  let tool: ViewerTool = 'view';
  const undoStack: Colony[][] = [];
  let saveTimer = 0;

  // ---- 顶部工具条 ----
  const plateSelect = h('select', {
    style: { width: '100%', marginBottom: '12px' },
    onChange: () => {
      currentId = plateSelect.value;
      void init();
    },
  }, ...plates.map((p) => {
    const sample = ctx.data.samples.find((s) => s.id === p.sampleId);
    return h('option', { value: p.id, selected: p.id === currentId ? true : undefined }, `${p.name}${sample ? ` · ${sample.batchNo}` : ''}`);
  })) as HTMLSelectElement;

  const toolSeg = h('div', { class: 'tool-seg' });
  const toolDefs: { id: ViewerTool; label: string; hint: string }[] = [
    { id: 'view', label: '🔍 选择', hint: '点击菌落选中，可在右侧删除' },
    { id: 'add', label: '＋ 添加', hint: '在图上点击空白处新增菌落（自动估色/尺寸）' },
    { id: 'delete', label: '－ 删除', hint: '点击菌落将其删除' },
  ];
  for (const t of toolDefs) {
    const btn = h('button', {
      type: 'button',
      class: t.id === tool ? 'active' : '',
      title: t.hint,
      onClick: () => setTool(t.id),
    }, t.label);
    toolSeg.append(btn);
  }

  const undoBtn = h('button', { class: 'btn btn-sm', title: '撤销上一步 (Ctrl+Z)', onClick: () => undo() }, '↩ 撤销');
  const resetBtn = h('button', {
    class: 'btn btn-sm btn-danger',
    title: '放弃人工修改，恢复自动结果',
    onClick: async () => {
      if (!record) return;
      pushUndo();
      colonies = record.autoColonies.map((c) => ({ ...c }));
      record.colonies = colonies.map((c) => ({ ...c }));
      record.status = 'auto';
      record.reviewedAt = undefined;
      selectedId = null;
      await persist();
      refresh();
      ctx.toast('已恢复为自动分割结果', 'info');
    },
  }, '♻ 重置为自动');

  const saveState = h('span', { class: 'badge badge-gray' }, '已保存');
  const countBadge = h('span', { class: 'badge badge-cyan', style: { fontSize: '13px', padding: '4px 12px' } }, '当前 0 个');
  const diffBadge = h('span', { class: 'badge badge-gray' }, '自动 0');

  const toolbarCard = h('div', { class: 'card' },
    plateSelect,
    h('div', { class: 'toolbar', style: { justifyContent: 'space-between' } },
      h('div', { class: 'flex flex-wrap', style: { gap: '8px' } }, toolSeg, undoBtn, resetBtn),
      h('div', { class: 'flex', style: { gap: '8px' } }, diffBadge, countBadge, saveState),
    ),
    h('div', { class: 'small muted mt-8', id: 'tool-hint' }, toolDefs[0].hint),
  );

  // ---- 右侧：选中详情 + 清单 ----
  const detailBox = h('div', { class: 'card' });
  const listCard = h('div', { class: 'card' }, h('div', { class: 'card-title' }, '菌落清单', h('span', { class: 'hint' }, '点击联动高亮')));
  const listEl = h('div', { class: 'colony-list' });
  listCard.append(listEl);

  const right = h('div', {}, toolbarCard, detailBox, listCard,
    h('div', { class: 'card' }, h('div', { class: 'flex', style: { justifyContent: 'space-between' } },
      h('button', { class: 'btn btn-primary', style: { flex: 1 }, onClick: () => ctx.go(`reports`) }, '📊 查看报表'),
      h('button', { class: 'btn', style: { flex: 1 }, onClick: () => ctx.go(`count/${currentId}`) }, '🔢 重新计数'),
    )),
  );

  const workspace = h('div', { class: 'workspace' }, viewer.root, right);
  const head = h('div', { class: 'page-head' },
    h('div', {},
      h('h1', { class: 'page-title' }, '✅ 人工复核'),
      h('div', { class: 'page-sub' }, '自动分割难免有粘连误拆/漏检：用添加、删除工具点选校正，所有修改即时持久化到 IndexedDB，并作为报表采用值。'),
    ),
  );
  root.append(head, workspace);

  // ---------- 状态操作 ----------
  function setTool(t: ViewerTool): void {
    tool = t;
    viewer.setTool(t);
    toolSeg.querySelectorAll('button').forEach((b, i) => b.classList.toggle('active', toolDefs[i].id === t));
    const hint = root.querySelector('#tool-hint');
    if (hint) hint.textContent = toolDefs.find((x) => x.id === t)!.hint;
  }

  function marks(): ViewerMark[] {
    return colonies.map((c) => ({
      x: c.x, y: c.y, r: c.r,
      stroke: CLASS_STROKE[c.colorClass] ?? '#22d3ee',
      fill: hexA(COLOR_CLASS_META[c.colorClass].swatch, 0.16),
      id: c.id,
      selected: c.id === selectedId,
    }));
  }

  function hexA(hex: string, a: number): string {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }

  function pushUndo(): void {
    undoStack.push(colonies.map((c) => ({ ...c })));
    if (undoStack.length > 40) undoStack.shift();
  }

  function undo(): void {
    const prev = undoStack.pop();
    if (!prev) {
      ctx.toast('没有可撤销的操作', 'info');
      return;
    }
    colonies = prev;
    selectedId = null;
    if (record) {
      record.colonies = colonies.map((c) => ({ ...c }));
      record.status = 'reviewed';
      record.reviewedAt = Date.now();
    }
    void persist();
    refresh();
    ctx.toast('已撤销', 'info', 1400);
  }

  async function persist(): Promise<void> {
    if (!record) return;
    saveState.textContent = '保存中…';
    saveState.className = 'badge badge-amber';
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(async () => {
      try {
        await saveCount(record!);
        const idx = ctx.data.counts.findIndex((c) => c.plateId === record!.plateId);
        if (idx >= 0) ctx.data.counts[idx] = record!;
        else ctx.data.counts.push(record!);
        saveState.textContent = '已保存到 IndexedDB';
        saveState.className = 'badge badge-green';
      } catch (err) {
        console.error(err);
        saveState.textContent = '保存失败';
        saveState.className = 'badge badge-red';
        ctx.toast('记录保存失败：' + String(err), 'err');
      }
    }, 250);
  }

  function refresh(): void {
    viewer.setMarks(marks());
    const autoN = record?.autoColonies.length ?? colonies.length;
    countBadge.textContent = `当前 ${colonies.length} 个`;
    const diff = colonies.length - autoN;
    diffBadge.textContent = `自动 ${autoN} · 人工 ${diff >= 0 ? '+' : ''}${diff}`;
    diffBadge.className = `badge ${diff === 0 ? 'badge-gray' : Math.abs(diff) <= 3 ? 'badge-amber' : 'badge-red'}`;

    // 详情
    detailBox.replaceChildren();
    const sel = colonies.find((c) => c.id === selectedId);
    detailBox.append(h('div', { class: 'card-title' }, '选中菌落'));
    if (!sel) {
      detailBox.append(h('p', { class: 'small muted', style: { margin: 0 } }, '在"选择"工具下点击图中菌落查看详情；或切换"添加/删除"工具进行复核。'));
    } else {
      detailBox.append(
        h('div', { class: 'flex', style: { gap: '10px', marginBottom: '10px' } },
          h('span', { class: 'dot', style: { width: '16px', height: '16px', background: COLOR_CLASS_META[sel.colorClass].swatch, border: '1px solid var(--line-strong)' } }),
          h('strong', {}, `#${sel.id} · ${COLOR_CLASS_META[sel.colorClass].name} / ${SIZE_CLASS_META[sel.sizeClass].name}`),
        ),
        h('div', { class: 'small mono muted', style: { marginBottom: '12px' } },
          `中心 (${sel.x.toFixed(0)}, ${sel.y.toFixed(0)}) · 半径 ${sel.r.toFixed(1)}px ≈ ${(sel.r / 10).toFixed(2)}mm · 面积 ${sel.area}px²${sel.edited ? ' · 人工新增/修改' : ''}`),
        h('div', { class: 'row-actions' },
          h('button', { class: 'btn btn-sm btn-danger', onClick: () => deleteColony(sel.id) }, '删除该菌落'),
          h('button', { class: 'btn btn-sm', onClick: () => { selectedId = null; refresh(); } }, '取消选中'),
        ),
      );
    }

    // 清单
    listEl.replaceChildren(...colonies.map((c) =>
      h('div', {
        class: `colony-item${c.id === selectedId ? ' selected' : ''}`,
        dataset: { id: String(c.id) },
        onClick: () => {
          selectedId = c.id === selectedId ? null : c.id;
          refresh();
        },
      },
        h('span', { class: 'dot', style: { background: COLOR_CLASS_META[c.colorClass].swatch, border: '1px solid var(--line-strong)' } }),
        h('span', { class: 'cid' }, `#${c.id}`),
        h('span', {}, COLOR_CLASS_META[c.colorClass].name),
        h('span', { class: 'meta' }, SIZE_CLASS_META[c.sizeClass].name),
      ),
    ));
  }

  function deleteColony(id: number): void {
    pushUndo();
    colonies = colonies.filter((c) => c.id !== id);
    if (selectedId === id) selectedId = null;
    if (record) {
      record.colonies = colonies.map((c) => ({ ...c }));
      record.status = 'reviewed';
      record.reviewedAt = Date.now();
    }
    void persist();
    refresh();
  }

  function addColonyAt(x: number, y: number): void {
    // 从图像局部估计颜色与尺度
    const image = viewer.lastImage;
    let colorClass: Colony['colorClass'] = 'cream';
    let r = 9;
    if (image) {
      const rs = 9;
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let n = 0;
      for (let dy = -rs; dy <= rs; dy += 2) {
        for (let dx = -rs; dx <= rs; dx += 2) {
          if (dx * dx + dy * dy > rs * rs) continue;
          const px = Math.round(x + dx);
          const py = Math.round(y + dy);
          if (px < 0 || py < 0 || px >= image.width || py >= image.height) continue;
          const i = (py * image.width + px) * 4;
          sr += image.data[i];
          sg += image.data[i + 1];
          sb += image.data[i + 2];
          n++;
        }
      }
      if (n > 0) {
        const rgb: [number, number, number] = [sr / n, sg / n, sb / n];
        colorClass = classifyColorRobust(rgb).cls;
      }
    }
    const maxId = colonies.reduce((m, c) => Math.max(m, c.id), 0);
    const nc: Colony = {
      id: maxId + 1,
      x: Math.round(x * 10) / 10,
      y: Math.round(y * 10) / 10,
      r,
      area: Math.round(Math.PI * r * r),
      meanRgb: [220, 210, 190],
      colorClass,
      sizeClass: r / 10 < 1.15 ? 'small' : r / 10 < 2 ? 'medium' : 'large',
      edited: true,
    };
    pushUndo();
    colonies = [...colonies, nc];
    selectedId = nc.id;
    if (record) {
      record.colonies = colonies.map((c) => ({ ...c }));
      record.status = 'reviewed';
      record.reviewedAt = Date.now();
    }
    void persist();
    refresh();
    ctx.toast(`已新增菌落 #${nc.id}（${COLOR_CLASS_META[colorClass].name}）`, 'ok', 1600);
  }

  // 画布指针交互
  viewer.opts.onPointer = (x, y) => {
    if (tool === 'add') {
      addColonyAt(x, y);
      return;
    }
    const hit = viewer.hitMark(x, y, 7);
    if (tool === 'delete') {
      if (hit && hit.id !== undefined) deleteColony(hit.id);
      return;
    }
    // 选择工具
    if (hit && hit.id !== undefined) {
      selectedId = hit.id;
    } else {
      selectedId = null;
    }
    refresh();
  };

  // 键盘快捷键
  const onKey = (e: KeyboardEvent): void => {
    const target = e.target as HTMLElement;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      undo();
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId !== null) {
      e.preventDefault();
      deleteColony(selectedId);
    } else if (e.key === 'a' || e.key === 'A') setTool('add');
    else if (e.key === 'd' || e.key === 'D') setTool('delete');
    else if (e.key === 'v' || e.key === 'V') setTool('view');
  };
  window.addEventListener('keydown', onKey);

  async function init(): Promise<void> {
    const p = plate();
    setTool(tool);
    viewer.setHudBadges([{ text: p.name, cls: 'badge-cyan' }, { text: '复核模式', cls: 'badge-amber' }]);

    // 载入已有记录；没有则先跑一次自动计数
    record = ctx.data.counts.find((c) => c.plateId === p.id) ?? null;
    if (!record) {
      const mode0: LightMode = p.lightMode ?? 'bottom';
      const image = await viewer.load(p, mode0);
      const seg = segmentPlate(image, mode0);
      const auto = toAppColonies(seg.colonies);
      record = {
        plateId: p.id,
        autoColonies: auto.map((c) => ({ ...c })),
        colonies: auto.map((c) => ({ ...c })),
        status: 'auto',
        segmentMs: Math.round(seg.segmentMs * 10) / 10,
        totalMs: 0,
        mode: mode0,
        algorithmVersion: ALGORITHM_VERSION,
        ranAt: Date.now(),
      };
      await saveCount(record);
      const idx = ctx.data.counts.findIndex((c) => c.plateId === p.id);
      if (idx >= 0) ctx.data.counts[idx] = record;
      else ctx.data.counts.push(record);
    } else {
      await viewer.load(p, record.mode);
    }
    colonies = record.colonies.map((c) => ({ ...c }));
    undoStack.length = 0;
    selectedId = null;
    refresh();
  }

  void init();

  return {
    el: root,
    destroy: () => {
      window.removeEventListener('keydown', onKey);
      window.clearTimeout(saveTimer);
      viewer.destroy();
    },
  };
}

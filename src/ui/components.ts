// 轻量 DOM/UI 辅助

export function $(sel: string, root: ParentNode = document): HTMLElement | null {
  return root.querySelector(sel) as HTMLElement | null;
}
export function $$<T extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = document): T[] {
  return Array.from(root.querySelectorAll(sel)) as T[];
}

export function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function fmtTime(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function fmtMs(ms: number): string {
  return `${Math.round(ms)} ms`;
}

let toastContainer: HTMLDivElement | null = null;
export function toast(message: string, type: 'ok' | 'err' | 'info' = 'info', timeout = 3200): void {
  if (!toastContainer) {
    toastContainer = document.createElement('div');
    toastContainer.className = 'toast-container';
    document.body.appendChild(toastContainer);
  }
  const t = document.createElement('div');
  t.className = `toast toast-${type}`;
  t.textContent = message;
  toastContainer.appendChild(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => {
    t.classList.remove('show');
    setTimeout(() => t.remove(), 260);
  }, timeout);
}

/** 模态对话框；返回关闭函数 */
export function modal(opts: {
  title: string;
  bodyHTML: string;
  okText?: string;
  cancelText?: string;
  onOk?: (close: () => void) => boolean | void | Promise<boolean | void>;
  width?: number;
}): () => void {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <div class="modal" style="max-width:${opts.width ?? 520}px" role="dialog" aria-modal="true">
      <div class="modal-h">
        <h3>${esc(opts.title)}</h3>
        <button class="icon-btn modal-x" aria-label="关闭">✕</button>
      </div>
      <div class="modal-b">${opts.bodyHTML}</div>
      <div class="modal-f">
        <button class="btn btn-ghost modal-cancel">${esc(opts.cancelText ?? '取消')}</button>
        <button class="btn btn-primary modal-ok">${esc(opts.okText ?? '确定')}</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  const close = () => {
    overlay.classList.add('closing');
    setTimeout(() => overlay.remove(), 160);
  };
  overlay.querySelector('.modal-x')!.addEventListener('click', close);
  overlay.querySelector('.modal-cancel')!.addEventListener('click', close);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });
  overlay.querySelector('.modal-ok')!.addEventListener('click', async () => {
    const r = opts.onOk?.(close);
    if (r instanceof Promise) {
      const keep = await r;
      if (keep === false) return;
    }
    close();
  });
  return close;
}

export function confirmDialog(message: string, title = '请确认', okText = '确认删除'): Promise<boolean> {
  return new Promise((resolve) => {
    modal({
      title,
      bodyHTML: `<p class="confirm-text">${esc(message)}</p>`,
      okText,
      cancelText: '取消',
      onOk: () => resolve(true),
    });
    // 取消路径：监听遮罩/取消按钮无法直接回调；用 MutationObserver 兜底
    const obs = new MutationObserver(() => {
      if (!document.body.contains(document.querySelector('.modal-overlay.closing')) && !document.querySelector('.modal-overlay')) {
        obs.disconnect();
        resolve(false);
      }
    });
    obs.observe(document.body, { childList: true, subtree: true });
  });
}

/** 简单进度条 HTML */
export function progressBar(pct: number): string {
  const p = Math.max(0, Math.min(100, pct));
  return `<div class="progress"><div class="progress-bar" style="width:${p}%"></div></div>`;
}

/** 颜色类别徽标 */
export function classBadge(_cls: string, label: string, swatch: string): string {
  return `<span class="class-badge"><i class="swatch" style="background:${swatch}"></i>${esc(label)}</span>`;
}

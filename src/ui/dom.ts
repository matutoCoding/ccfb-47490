/** 极简 DOM 构建与 UI 原语（toast / modal / confirm） */

export type Kid = Node | string | number | null | undefined | false;

type Props = Record<string, unknown>;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Props | null, ...kids: Kid[]): HTMLElementTagNameMap[K];
export function h(tag: string, props?: Props | null, ...kids: Kid[]): HTMLElement;
export function h(tag: string, props: Props | null = null, ...kids: Kid[]): HTMLElement {
  const node = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class' || k === 'className') {
        node.className = String(v);
      } else if (k === 'text') {
        node.textContent = String(v);
      } else if (k === 'html') {
        node.innerHTML = String(v);
      } else if (k.startsWith('on') && typeof v === 'function') {
        node.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
      } else if (k === 'dataset' && typeof v === 'object') {
        Object.assign(node.dataset, v as Record<string, string>);
      } else if (k === 'style' && (typeof v === 'object' || typeof v === 'string')) {
        if (typeof v === 'string') node.setAttribute('style', v);
        else Object.assign(node.style, v as CSSStyleDeclaration);
      } else if (k === 'value') {
        (node as HTMLInputElement).value = String(v);
      } else if (k === 'checked') {
        (node as HTMLInputElement).checked = !!v;
      } else if (k === 'disabled') {
        (node as HTMLButtonElement).disabled = !!v;
      } else if (k === 'type' || k === 'name' || k === 'href' || k === 'src' || k === 'placeholder' || k === 'title' || k === 'min' || k === 'max' || k === 'step' || k === 'accept' || k === 'for' || k === 'role' || k === 'aria-label') {
        node.setAttribute(k, String(v));
      } else {
        node.setAttribute(k, String(v));
      }
    }
  }
  for (const kid of kids) {
    if (kid === null || kid === undefined || kid === false) continue;
    node.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return node;
}

export function clear(node: HTMLElement): void {
  node.replaceChildren();
}

/* ---------- Toast ---------- */

let toastStack: HTMLElement | null = null;

function ensureToastStack(): HTMLElement {
  if (!toastStack) {
    toastStack = h('div', { class: 'toast-stack' });
    document.body.append(toastStack);
  }
  return toastStack;
}

export function toast(message: string, kind: 'info' | 'ok' | 'err' | 'warn' = 'info', timeout = 3600): void {
  const icon = kind === 'ok' ? '✓' : kind === 'err' ? '✕' : kind === 'warn' ? '!' : '•';
  const el = h('div', { class: `toast ${kind}` }, h('span', { style: { fontWeight: 800 } }, icon), h('span', {}, message));
  ensureToastStack().append(el);
  window.setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity .25s';
    window.setTimeout(() => el.remove(), 260);
  }, timeout);
}

/* ---------- Modal ---------- */

export interface ModalHandle {
  root: HTMLElement;
  close: () => void;
}

export function modal(content: HTMLElement, opts: { wide?: boolean; onClose?: () => void } = {}): ModalHandle {
  const mask = h('div', { class: 'modal-mask' });
  const box = h('div', { class: `modal${opts.wide ? ' wide' : ''}`, role: 'dialog', 'aria-modal': 'true' }, content);
  mask.append(box);
  const close = (): void => {
    mask.remove();
    document.removeEventListener('keydown', onKey);
    opts.onClose?.();
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') close();
  };
  mask.addEventListener('click', (e) => {
    if (e.target === mask) close();
  });
  document.addEventListener('keydown', onKey);
  document.body.append(mask);
  return { root: box, close };
}

/** 确认对话框（Promise） */
export function confirmDialog(message: string, title = '请确认', danger = true): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (ok: boolean): void => {
      handle.close();
      resolve(ok);
    };
    const content = h(
      'div',
      {},
      h('div', { class: 'modal-head' }, h('h3', {}, title)),
      h('p', { style: { color: 'var(--ink-2)', margin: '0 0 8px' } }, message),
      h(
        'div',
        { class: 'modal-foot' },
        h('button', { class: 'btn', onClick: () => done(false) }, '取消'),
        h('button', { class: `btn ${danger ? 'btn-danger' : 'btn-primary'}`, onClick: () => done(true) }, '确认'),
      ),
    );
    const handle = modal(content);
  });
}

/** 下载文本文件 */
export function downloadText(filename: string, text: string, mime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** 格式化时间 */
export function fmtTime(ts: number): string {
  const d = new Date(ts);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function fmtPct(v: number, digits = 1): string {
  return `${(v * 100).toFixed(digits)}%`;
}

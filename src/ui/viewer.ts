// 可交互培养皿画布查看器：2D 画布绘制成像 + 菌落叠加层 + 点选/添加交互。
// 坐标体系统一为分析图像素坐标（仿真板 768×768）。

import { COLOR_CLASS_MAP, type DetectedColony, type RGBAImage } from '../core/types';

export type ViewerTool = 'view' | 'select' | 'add';

export interface ViewerPick {
  colony: DetectedColony | null;
  imageX: number;
  imageY: number;
}

export interface ViewerOptions {
  onPick?: (p: ViewerPick) => void;
  onAdd?: (x: number, y: number) => void;
  showLabels?: boolean;
}

export class PlateViewer {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private wrap: HTMLElement;
  private img: RGBAImage | null = null;
  private srcCanvas: HTMLCanvasElement | null = null;
  private colonies: DetectedColony[] = [];
  private tool: ViewerTool = 'view';
  private selectedId: string | null = null;
  private showLabels = false;
  private opts: ViewerOptions;
  private ro: ResizeObserver;
  private cssSize = 0;
  private dpr = 1;

  constructor(wrap: HTMLElement, opts: ViewerOptions = {}) {
    this.wrap = wrap;
    this.opts = opts;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'viewer-canvas';
    wrap.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d')!;
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(wrap);
    this.canvas.addEventListener('pointerdown', (e) => this.onPointer(e));
    this.canvas.addEventListener('pointermove', (e) => this.onHover(e));
    this.resize();
  }

  setImage(img: RGBAImage | null): void {
    this.img = img;
    if (img) {
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const cctx = c.getContext('2d', { willReadFrequently: true })!;
      const imageData = new ImageData(new Uint8ClampedArray(img.data), img.width, img.height);
      cctx.putImageData(imageData, 0, 0);
      this.srcCanvas = c;
    } else {
      this.srcCanvas = null;
    }
    this.redraw();
  }

  setColonies(cols: DetectedColony[]): void {
    this.colonies = cols;
    this.redraw();
  }

  setTool(tool: ViewerTool): void {
    this.tool = tool;
    this.canvas.style.cursor = tool === 'add' ? 'crosshair' : tool === 'select' ? 'pointer' : 'default';
  }

  setSelected(id: string | null): void {
    this.selectedId = id;
    this.redraw();
  }

  setShowLabels(v: boolean): void {
    this.showLabels = v;
    this.redraw();
  }

  /** 图像坐标 → 画布 CSS 坐标映射参数 */
  private mapping(): { scale: number; ox: number; oy: number } {
    if (!this.img) return { scale: 1, ox: 0, oy: 0 };
    const pad = 0;
    const scale = Math.min((this.cssSize - pad * 2) / this.img.width, (this.cssSize - pad * 2) / this.img.height);
    const dw = this.img.width * scale;
    const dh = this.img.height * scale;
    return { scale, ox: (this.cssSize - dw) / 2, oy: (this.cssSize - dh) / 2 };
  }

  private resize(): void {
    const rect = this.wrap.getBoundingClientRect();
    const size = Math.max(200, Math.floor(Math.min(rect.width, rect.height || rect.width)));
    this.cssSize = size;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.style.width = `${size}px`;
    this.canvas.style.height = `${size}px`;
    this.canvas.width = Math.round(size * this.dpr);
    this.canvas.height = Math.round(size * this.dpr);
    this.redraw();
  }

  private toImage(e: PointerEvent | MouseEvent): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    const cssX = e.clientX - rect.left;
    const cssY = e.clientY - rect.top;
    const m = this.mapping();
    return { x: (cssX - m.ox) / m.scale, y: (cssY - m.oy) / m.scale };
  }

  private hitTest(x: number, y: number): DetectedColony | null {
    // 后画的在上层：倒序
    for (let i = this.colonies.length - 1; i >= 0; i--) {
      const c = this.colonies[i];
      const tol = Math.max(c.r, 9);
      if (Math.hypot(x - c.x, y - c.y) <= tol) return c;
    }
    return null;
  }

  private onHover(e: PointerEvent): void {
    if (this.tool === 'add') { this.canvas.style.cursor = 'crosshair'; return; }
    const p = this.toImage(e);
    const hit = this.hitTest(p.x, p.y);
    this.canvas.style.cursor = hit ? 'pointer' : this.tool === 'select' ? 'default' : 'default';
  }

  private onPointer(e: PointerEvent): void {
    if (!this.img) return;
    const p = this.toImage(e);
    if (this.tool === 'add') {
      this.opts.onAdd?.(p.x, p.y);
      return;
    }
    const hit = this.hitTest(p.x, p.y);
    if (this.tool === 'select' || this.tool === 'view') {
      this.selectedId = hit?.id ?? null;
      this.redraw();
      this.opts.onPick?.({ colony: hit, imageX: p.x, imageY: p.y });
    }
  }

  redraw(): void {
    const ctx = this.ctx;
    const S = this.cssSize;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, S, S);
    // 背景
    ctx.fillStyle = '#0e1420';
    ctx.fillRect(0, 0, S, S);
    if (!this.img || !this.srcCanvas) {
      ctx.fillStyle = '#8a97a8';
      ctx.font = '14px system-ui';
      ctx.textAlign = 'center';
      ctx.fillText('暂无图像', S / 2, S / 2);
      return;
    }
    const m = this.mapping();
    const dw = this.img.width * m.scale;
    const dh = this.img.height * m.scale;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.srcCanvas, m.ox, m.oy, dw, dh);

    // 菌落叠加
    for (const c of this.colonies) {
      const cx = m.ox + c.x * m.scale;
      const cy = m.oy + c.y * m.scale;
      const r = Math.max(2.5, c.r * m.scale);
      const meta = COLOR_CLASS_MAP[c.colorClass];
      const isSel = c.id === this.selectedId;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = hexWithAlpha(meta.swatch, c.origin === 'manual-add' ? 0.32 : 0.16);
      ctx.fill();
      // 深色光晕描边，保证在浅琼脂/深菌落上都清晰
      ctx.lineWidth = isSel ? 4.2 : 3.0;
      ctx.strokeStyle = 'rgba(8,14,26,0.55)';
      ctx.stroke();
      ctx.lineWidth = isSel ? 2.4 : 1.5;
      ctx.strokeStyle = isSel ? '#ffd34d' : meta.swatch;
      ctx.stroke();
      if (c.origin === 'manual-add') {
        // 人工添加：菱形标记
        ctx.beginPath();
        ctx.moveTo(cx, cy - r - 3);
        ctx.lineTo(cx + 4, cy - r - 7);
        ctx.lineTo(cx, cy - r - 11);
        ctx.lineTo(cx - 4, cy - r - 7);
        ctx.closePath();
        ctx.fillStyle = '#ff5d5d';
        ctx.fill();
      }
      // 中心点
      ctx.beginPath();
      ctx.arc(cx, cy, 1.6, 0, Math.PI * 2);
      ctx.fillStyle = isSel ? '#ffd34d' : 'rgba(255,255,255,0.85)';
      ctx.fill();
      if (this.showLabels) {
        ctx.font = '10px system-ui';
        ctx.textAlign = 'center';
        const label = `${c.colorClass[0]}${this.colonies.indexOf(c) + 1}`;
        const ly = cy - r - 5;
        ctx.fillStyle = 'rgba(10,16,28,0.72)';
        const tw = ctx.measureText(label).width + 6;
        ctx.fillRect(cx - tw / 2, ly - 9, tw, 13);
        ctx.fillStyle = '#fff';
        ctx.fillText(label, cx, ly + 1);
      }
    }
  }

  destroy(): void {
    this.ro.disconnect();
    this.canvas.remove();
  }
}

function hexWithAlpha(hex: string, alpha: number): string {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

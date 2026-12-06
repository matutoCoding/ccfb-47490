/**
 * 平板图像查看器：WebGL2 画布 + 2D 叠加画布（菌落标记/交互）。
 * WebGL2 不可用或渲染异常时自动回退 CPU 渲染 + 2D putImageData。
 * 所有叠加坐标与 960×960 图像坐标系一致。
 */
import { DishGLRenderer } from '../imaging/glRenderer';
import { renderPlateCpu, type RenderAdjust } from '../core/renderCpu';
import { photoBlobToPixel } from '../services/plateService';
import { toImageData, type PixelImage } from '../core/pixel';
import { IMAGE_SIZE } from '../core/constants';
import type { LightMode, Plate } from '../core/types';
import { h } from './dom';

export interface ViewerMark {
  x: number;
  y: number;
  r: number;
  stroke?: string;
  fill?: string;
  id?: number;
  selected?: boolean;
  faint?: boolean;
}

export type ViewerTool = 'view' | 'add' | 'delete';

export interface PlateViewerOptions {
  onPointer?: (x: number, y: number, e: PointerEvent) => void;
  onHover?: (x: number | null, y: number | null) => void;
}

export class PlateViewer {
  readonly root: HTMLElement;
  readonly hud: HTMLElement;
  private glCanvas: HTMLCanvasElement;
  private overlay: HTMLCanvasElement;
  private octx: CanvasRenderingContext2D;
  private loadingEl: HTMLElement;
  private renderer: DishGLRenderer | null = null;
  private ctx2d: CanvasRenderingContext2D | null = null;
  mode: LightMode = 'bottom';
  adjust: RenderAdjust = { brightness: 1, contrast: 1 };
  lastImage: PixelImage | null = null;
  backend: 'webgl2' | 'cpu' | null = null;
  marks: ViewerMark[] = [];
  tool: ViewerTool = 'view';
  private hover: { x: number; y: number } | null = null;
  readonly opts: PlateViewerOptions;
  private destroyed = false;

  constructor(opts: PlateViewerOptions = {}) {
    this.opts = opts;
    this.root = h('div', { class: 'viewer-shell' });
    this.glCanvas = h('canvas', { class: 'gl-canvas', width: IMAGE_SIZE, height: IMAGE_SIZE }) as HTMLCanvasElement;
    this.overlay = h('canvas', { class: 'overlay-canvas', width: IMAGE_SIZE, height: IMAGE_SIZE }) as HTMLCanvasElement;
    this.octx = this.overlay.getContext('2d')!;
    this.hud = h('div', { class: 'viewer-hud' });
    this.loadingEl = h('div', { class: 'viewer-loading hidden' }, h('span', { class: 'spinner' }), h('span', {}, '成像渲染中…'));
    this.root.append(this.glCanvas, this.overlay, this.hud, this.loadingEl);

    try {
      this.renderer = new DishGLRenderer(this.glCanvas);
    } catch (err) {
      console.warn('PlateViewer: WebGL2 初始化失败，使用 CPU 回退', err);
      this.renderer = null;
      this.ctx2d = this.acquire2dContext();
    }

    this.overlay.addEventListener('pointermove', (e) => {
      const p = this.toImageCoords(e);
      this.hover = p;
      this.drawOverlay();
      this.opts.onHover?.(p.x, p.y);
    });
    this.overlay.addEventListener('pointerleave', () => {
      this.hover = null;
      this.drawOverlay();
      this.opts.onHover?.(null, null);
    });
    this.overlay.addEventListener('pointerdown', (e) => {
      const p = this.toImageCoords(e);
      this.opts.onPointer?.(p.x, p.y, e);
    });
  }

  setLoading(on: boolean, text = '成像渲染中…'): void {
    this.loadingEl.classList.toggle('hidden', !on);
    const span = this.loadingEl.lastElementChild;
    if (span) span.textContent = text;
  }

  setTool(tool: ViewerTool): void {
    this.tool = tool;
    this.root.classList.toggle('tool-add', tool === 'add');
    this.root.classList.toggle('tool-delete', tool === 'delete');
    this.drawOverlay();
  }

  setHudBadges(badges: { text: string; cls?: string }[]): void {
    this.hud.replaceChildren(...badges.map((b) => h('span', { class: `badge ${b.cls ?? ''}` }, b.text)));
  }

  /** 获取 2D 上下文；若原画布已绑定 WebGL，则替换为新的 2D 画布 */
  private acquire2dContext(): CanvasRenderingContext2D | null {
    const existing = this.glCanvas.getContext('2d');
    if (existing) return existing;
    const fresh = h('canvas', { class: 'gl-canvas', width: IMAGE_SIZE, height: IMAGE_SIZE }) as HTMLCanvasElement;
    this.glCanvas.replaceWith(fresh);
    this.glCanvas = fresh;
    return fresh.getContext('2d');
  }

  private toImageCoords(e: PointerEvent): { x: number; y: number } {
    const rect = this.overlay.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * IMAGE_SIZE,
      y: ((e.clientY - rect.top) / rect.height) * IMAGE_SIZE,
    };
  }

  /** 渲染平板并返回像素图像（供分割） */
  async load(plate: Plate, mode?: LightMode, adjust?: RenderAdjust): Promise<PixelImage> {
    if (mode) this.mode = mode;
    if (adjust) this.adjust = adjust;
    this.setLoading(true);
    try {
      let image: PixelImage;
      if (this.renderer) {
        try {
          if (plate.source === 'sim' && plate.spec) {
            image = this.renderer.renderSpecAndRead(plate.spec, this.mode, this.adjust);
          } else if (plate.imageBlob) {
            const bmp = await createImageBitmap(plate.imageBlob);
            try {
              image = this.renderer.renderPhotoAndRead(bmp, bmp.width, bmp.height, this.mode, this.adjust, plate.id.length % 100000);
            } finally {
              bmp.close?.();
            }
          } else {
            throw new Error('平板无图像数据');
          }
          this.backend = 'webgl2';
        } catch (err) {
          console.warn('WebGL 渲染失败，回退 CPU', err);
          this.renderer = null;
          this.ctx2d = this.acquire2dContext();
          image = await this.renderCpuFallback(plate);
          this.backend = 'cpu';
        }
      } else {
        image = await this.renderCpuFallback(plate);
        this.backend = 'cpu';
      }
      this.lastImage = image;
      if (this.ctx2d) {
        this.glCanvas.width = IMAGE_SIZE;
        this.glCanvas.height = IMAGE_SIZE;
        this.ctx2d.putImageData(toImageData(image), 0, 0);
      }
      this.drawOverlay();
      return image;
    } finally {
      this.setLoading(false);
    }
  }

  private async renderCpuFallback(plate: Plate): Promise<PixelImage> {
    if (plate.source === 'sim' && plate.spec) {
      return renderPlateCpu(plate.spec, this.mode, this.adjust);
    }
    if (plate.imageBlob) return photoBlobToPixel(plate.imageBlob);
    throw new Error('平板无图像数据');
  }

  setMarks(marks: ViewerMark[]): void {
    this.marks = marks;
    this.drawOverlay();
  }

  drawOverlay(): void {
    if (this.destroyed) return;
    const ctx = this.octx;
    ctx.clearRect(0, 0, IMAGE_SIZE, IMAGE_SIZE);

    for (const m of this.marks) {
      const stroke = m.stroke ?? '#22d3ee';
      ctx.beginPath();
      ctx.arc(m.x, m.y, Math.max(2, m.r), 0, Math.PI * 2);
      if (m.fill) {
        ctx.fillStyle = m.fill;
        ctx.fill();
      }
      ctx.lineWidth = m.selected ? 4.5 : 2.2;
      ctx.strokeStyle = m.selected ? '#f59e0b' : stroke;
      ctx.globalAlpha = m.faint ? 0.45 : 1;
      ctx.stroke();
      ctx.globalAlpha = 1;
      if (m.selected && m.id !== undefined) {
        const label = String(m.id);
        ctx.font = 'bold 22px var(--mono), monospace';
        const w = ctx.measureText(label).width + 12;
        const lx = m.x + m.r + 6;
        const ly = m.y - m.r - 6;
        ctx.fillStyle = 'rgba(15,23,42,0.82)';
        ctx.beginPath();
        ctx.roundRect(lx, ly - 20, w, 28, 6);
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, lx + 6, ly - 6);
      }
    }

    // 工具悬停反馈
    if (this.hover && this.tool !== 'view') {
      const { x, y } = this.hover;
      ctx.beginPath();
      ctx.arc(x, y, this.tool === 'add' ? 9 : 12, 0, Math.PI * 2);
      ctx.lineWidth = 2;
      ctx.strokeStyle = this.tool === 'add' ? 'rgba(74,222,128,0.95)' : 'rgba(248,113,113,0.95)';
      ctx.setLineDash([6, 5]);
      ctx.stroke();
      ctx.setLineDash([]);
      if (this.tool === 'add') {
        ctx.beginPath();
        ctx.moveTo(x - 14, y);
        ctx.lineTo(x + 14, y);
        ctx.moveTo(x, y - 14);
        ctx.lineTo(x, y + 14);
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = 'rgba(74,222,128,0.8)';
        ctx.stroke();
      }
    }
  }

  /** 命中测试：返回距点最近的标记索引（用于删除/选择） */
  hitMark(x: number, y: number, pad = 6): ViewerMark | null {
    let best: ViewerMark | null = null;
    let bestD = Infinity;
    for (const m of this.marks) {
      const d = Math.hypot(m.x - x, m.y - y);
      if (d <= m.r + pad && d < bestD) {
        best = m;
        bestD = d;
      }
    }
    return best;
  }

  destroy(): void {
    this.destroyed = true;
    try {
      this.renderer?.dispose();
    } catch {
      /* ignore */
    }
    this.root.remove();
  }
}

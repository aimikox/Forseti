import { randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { uploadName, type WelcomeCardConfig } from '@forseti/shared';
import { hexColor, loadCanvas, MAX_IMAGE_PIXELS, probeImage } from '../core/canvas.js';
import { createLogger } from '../logger.js';

const log = createLogger('welcomecard');

export const CARD_W = 1100;
export const CARD_H = 500;

// Hochgeladene Bilder

export class UploadStore {
  readonly dir: string;

  constructor(dataDir: string) {
    this.dir = join(dataDir, 'uploads');
    mkdirSync(this.dir, { recursive: true });
  }

  private pathOf(name: string): string | null {
    return uploadName.safeParse(name).success ? join(this.dir, name) : null;
  }

  async read(name: string | null | undefined): Promise<Buffer | null> {
    const p = name ? this.pathOf(name) : null;
    if (!p) return null;
    return readFile(p).catch(() => null);
  }

  // Prüft das Bild (Format per Magic Bytes, maximale Pixelzahl), schneidet es auf das Kartenformat zu
  // und speichert es neu kodiert als JPEG. Dabei gehen auch eingebettete Metadaten (EXIF/GPS) verloren.
  async saveBackground(data: Buffer): Promise<string> {
    const info = probeImage(data);
    if (!info || info.type === 'gif') throw new Error('Only PNG, JPEG or WebP are allowed.');
    if (info.width < 1 || info.height < 1 || info.width * info.height > MAX_IMAGE_PIXELS) {
      throw new Error('The image is too large (max. 4096 × 4096 pixels).');
    }
    const mod = await loadCanvas();
    if (!mod) throw new Error('Image processing is not available on this system.');
    let img: Awaited<ReturnType<typeof mod.loadImage>>;
    try {
      img = await mod.loadImage(data);
    } catch {
      throw new Error('The image could not be read.');
    }
    const canvas = mod.createCanvas(CARD_W, CARD_H);
    const ctx = canvas.getContext('2d');
    drawCover(ctx, img, img.width, img.height, CARD_W, CARD_H);
    const out = canvas.toBuffer('image/jpeg', 90);
    const name = `${randomBytes(16).toString('hex')}.jpg`;
    await writeFile(join(this.dir, name), out, { mode: 0o640 });
    return name;
  }

  cleanup(inUse: Set<string>): void {
    try {
      for (const f of readdirSync(this.dir)) {
        if (inUse.has(f) || !uploadName.safeParse(f).success) continue;
        const p = join(this.dir, f);
        if (Date.now() - statSync(p).mtimeMs > 3_600_000) unlinkSync(p);
      }
    } catch (err) {
      log.warn('Aufräumen der Uploads fehlgeschlagen:', (err as Error).message);
    }
  }
}

type DrawCtx = {
  drawImage(img: unknown, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number): void;
};

function drawCover(ctx: DrawCtx, img: unknown, iw: number, ih: number, w: number, h: number): void {
  const scale = Math.max(w / iw, h / ih);
  const sw = w / scale;
  const sh = h / scale;
  ctx.drawImage(img, (iw - sw) / 2, (ih - sh) / 2, sw, sh, 0, 0, w, h);
}

// Karte zeichnen

export interface WelcomeCardData {
  username: string;
  avatar: Buffer | null;
  title: string;
  subtitle: string;
}

export async function renderWelcomeCard(cfg: WelcomeCardConfig, data: WelcomeCardData, uploads: UploadStore): Promise<Buffer | null> {
  const mod = await loadCanvas();
  if (!mod) return null;
  const { createCanvas, loadImage } = mod;
  const canvas = createCanvas(CARD_W, CARD_H);
  const ctx = canvas.getContext('2d');
  const font = 'sans-serif';

  let drewImage = false;
  if (cfg.background === 'image' && cfg.backgroundImage) {
    const buf = await uploads.read(cfg.backgroundImage);
    if (buf) {
      try {
        const img = await loadImage(buf);
        drawCover(ctx, img, img.width, img.height, CARD_W, CARD_H);
        drewImage = true;
      } catch {
        /* Fallback unten */
      }
    }
  }
  if (!drewImage) {
    if (cfg.background === 'color') {
      ctx.fillStyle = hexColor(cfg.backgroundColor);
    } else {
      const g = ctx.createLinearGradient(0, 0, CARD_W, CARD_H);
      g.addColorStop(0, hexColor(cfg.backgroundColor));
      g.addColorStop(1, hexColor(cfg.gradientTo));
      ctx.fillStyle = g;
    }
    ctx.fillRect(0, 0, CARD_W, CARD_H);
  }

  if (cfg.overlayOpacity > 0) {
    ctx.fillStyle = `rgba(0, 0, 0, ${cfg.overlayOpacity / 100})`;
    ctx.fillRect(0, 0, CARD_W, CARD_H);
  }

  const cx = CARD_W / 2;
  const cy = 190;
  const r = 118;
  const accent = hexColor(cfg.accentColor);
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
  ctx.shadowBlur = 30;
  ctx.beginPath();
  ctx.arc(cx, cy, r + 9, 0, Math.PI * 2);
  ctx.fillStyle = accent;
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.closePath();
  ctx.clip();
  let drewAvatar = false;
  const avatarBuf = data.avatar;
  const info = avatarBuf ? probeImage(avatarBuf) : null;
  if (avatarBuf && info && info.width * info.height <= MAX_IMAGE_PIXELS) {
    try {
      ctx.drawImage(await loadImage(avatarBuf), cx - r, cy - r, r * 2, r * 2);
      drewAvatar = true;
    } catch {
      /* Avatar optional */
    }
  }
  if (!drewAvatar) {
    ctx.fillStyle = '#5b4bd6';
    ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
    ctx.fillStyle = '#ffffff';
    ctx.font = `bold 110px ${font}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText((data.username[0] ?? '?').toUpperCase(), cx, cy + 6);
  }
  ctx.restore();

  const text = hexColor(cfg.textColor);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.shadowColor = 'rgba(0, 0, 0, 0.6)';
  ctx.shadowBlur = 12;
  ctx.shadowOffsetY = 2;
  ctx.fillStyle = text;
  fitText(ctx, data.title, cx, 395, CARD_W - 120, 50, 26, `bold {size}px ${font}`);
  ctx.globalAlpha = 0.82;
  fitText(ctx, data.subtitle, cx, 448, CARD_W - 160, 32, 18, `{size}px ${font}`);
  ctx.globalAlpha = 1;

  return canvas.toBuffer('image/png');
}

type TextCtx = { font: string; measureText(t: string): { width: number }; fillText(t: string, x: number, y: number): void };

function fitText(
  ctx: TextCtx,
  value: string,
  x: number,
  y: number,
  maxWidth: number,
  maxSize: number,
  minSize: number,
  pattern: string,
): void {
  if (!value) return;
  let size = maxSize;
  ctx.font = pattern.replace('{size}', String(size));
  while (ctx.measureText(value).width > maxWidth && size > minSize) {
    size -= 2;
    ctx.font = pattern.replace('{size}', String(size));
  }
  let out = value;
  while (ctx.measureText(out).width > maxWidth && out.length > 4) out = out.slice(0, -2);
  if (out !== value) out = `${out.trimEnd()}…`;
  ctx.fillText(out, x, y);
}

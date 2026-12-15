import { hexColor as hex, loadCanvas, MAX_IMAGE_PIXELS, probeImage, roundRect } from '../core/canvas.js';

export interface RankCardData {
  username: string;
  avatar: Buffer | null;
  rank: number;
  level: number;
  levelXp: number;
  levelXpNeeded: number;
  totalXp: number;
  accentColor: number;
}

function compact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(n);
}

// Zeichnet eine Rank-Card als PNG. Gibt null zurück, wenn Canvas nicht verfügbar ist.
export async function renderRankCard(data: RankCardData): Promise<Buffer | null> {
  const mod = await loadCanvas();
  if (!mod) return null;
  const { createCanvas, loadImage } = mod;

  const W = 934;
  const H = 282;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  const accent = hex(data.accentColor);
  const font = 'sans-serif';

  ctx.fillStyle = '#16161d';
  roundRect(ctx, 0, 0, W, H, 28);
  ctx.fill();
  const grad = ctx.createLinearGradient(0, 0, W, H);
  grad.addColorStop(0, `${accent}33`);
  grad.addColorStop(1, '#00000000');
  ctx.fillStyle = grad;
  roundRect(ctx, 0, 0, W, H, 28);
  ctx.fill();

  ctx.fillStyle = '#1f1f29cc';
  roundRect(ctx, 22, 22, W - 44, H - 44, 22);
  ctx.fill();

  const ax = 60;
  const ay = 61;
  const size = 160;
  ctx.save();
  ctx.beginPath();
  ctx.arc(ax + size / 2, ay + size / 2, size / 2, 0, Math.PI * 2);
  ctx.closePath();
  ctx.clip();
  let drewAvatar = false;
  const avatarBuf = data.avatar;
  const info = avatarBuf ? probeImage(avatarBuf) : null;
  if (avatarBuf && info && info.width * info.height <= MAX_IMAGE_PIXELS) {
    try {
      ctx.drawImage(await loadImage(avatarBuf), ax, ay, size, size);
      drewAvatar = true;
    } catch {
      /* Avatar optional */
    }
  }
  if (!drewAvatar) {
    ctx.fillStyle = accent;
    ctx.fillRect(ax, ay, size, size);
    ctx.fillStyle = '#ffffff';
    ctx.font = `bold 72px ${font}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText((data.username[0] ?? '?').toUpperCase(), ax + size / 2, ay + size / 2 + 4);
  }
  ctx.restore();
  ctx.lineWidth = 6;
  ctx.strokeStyle = accent;
  ctx.beginPath();
  ctx.arc(ax + size / 2, ay + size / 2, size / 2 + 3, 0, Math.PI * 2);
  ctx.stroke();

  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'right';
  let x = W - 60;
  const topY = 92;
  const drawStat = (label: string, value: string, color: string) => {
    ctx.font = `bold 52px ${font}`;
    ctx.fillStyle = color;
    ctx.fillText(value, x, topY);
    x -= ctx.measureText(value).width + 10;
    ctx.font = `22px ${font}`;
    ctx.fillStyle = '#b9bbc6';
    ctx.fillText(label, x, topY);
    x -= ctx.measureText(label).width + 30;
  };
  drawStat('LEVEL', String(data.level), accent);
  drawStat('RANK', `#${data.rank}`, '#ffffff');

  const textX = 260;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#ffffff';
  ctx.font = `bold 38px ${font}`;
  let name = data.username;
  while (ctx.measureText(name).width > 360 && name.length > 3) name = name.slice(0, -2);
  if (name !== data.username) name += '…';
  ctx.fillText(name, textX, 168);

  ctx.textAlign = 'right';
  ctx.font = `24px ${font}`;
  ctx.fillStyle = '#b9bbc6';
  ctx.fillText(`${compact(data.levelXp)} / ${compact(data.levelXpNeeded)} XP`, W - 60, 168);

  const barX = textX;
  const barY = 188;
  const barW = W - 60 - textX;
  const barH = 36;
  ctx.fillStyle = '#2c2c3a';
  roundRect(ctx, barX, barY, barW, barH, barH / 2);
  ctx.fill();
  const ratio = data.levelXpNeeded > 0 ? Math.min(1, data.levelXp / data.levelXpNeeded) : 0;
  if (ratio > 0) {
    ctx.fillStyle = accent;
    roundRect(ctx, barX, barY, Math.max(barH, barW * ratio), barH, barH / 2);
    ctx.fill();
  }

  return canvas.toBuffer('image/png');
}

import { parseMatrixTo } from '../../matrix/markup.js';

// Error with a text that chat and dashboard can show as is
export class PolicyError extends Error {}

export interface RoomRef {
  idOrAlias: string;
  via: string[];
}

// Room ID, alias, <#…> or matrix.to link
export function parseRoomRef(input: string | undefined): RoomRef | null {
  if (!input) return null;
  const raw = input.trim().replace(/^<#(.+)>$/, '$1');
  const link = parseMatrixTo(raw);
  if (link) {
    if (!/^[!#]/.test(link.id)) return null;
    const via = [...raw.matchAll(/[?&]via=([^&]+)/g)].map((m) => decodeURIComponent(m[1]!));
    return { idOrAlias: link.id, via };
  }
  if (/^![^\s<>"]+$/.test(raw) || /^#[^\s:<>"]+:[^\s<>"]+$/.test(raw)) return { idOrAlias: raw, via: [] };
  return null;
}

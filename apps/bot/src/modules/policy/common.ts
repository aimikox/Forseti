import { parseMatrixTo } from '../../matrix/markup.js';

// Fehler mit einem Text, den Chat und Dashboard so anzeigen können
export class PolicyError extends Error {}

export interface RoomRef {
  idOrAlias: string;
  via: string[];
}

// Raum-ID, Alias, <#…> oder matrix.to-Link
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

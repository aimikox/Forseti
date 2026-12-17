const UNITS: Record<string, number> = {
  s: 1000,
  sek: 1000,
  m: 60_000,
  min: 60_000,
  h: 3_600_000,
  std: 3_600_000,
  d: 86_400_000,
  t: 86_400_000,
  w: 604_800_000,
};

// Wandelt "1h30m", "10m", "2d" oder "1w" in Millisekunden um. Gibt null zurück, wenn ungültig.
export function parseDuration(input: string | undefined): number | null {
  if (!input) return null;
  const re = /(\d+)\s*(sek|min|std|s|m|h|d|t|w)/gi;
  let total = 0;
  let consumed = 0;
  for (const match of input.matchAll(re)) {
    total += Number(match[1]) * (UNITS[match[2]!.toLowerCase()] ?? 0);
    // Leerzeichen zwischen Zahl und Einheit nicht mitzählen, sonst passt der Vergleich unten nie
    consumed += match[0].replace(/\s+/g, '').length;
  }
  if (consumed !== input.replace(/\s+/g, '').length || total <= 0) return null;
  return total;
}

export function formatDuration(ms: number): string {
  const parts: string[] = [];
  let rest = Math.max(0, Math.round(ms / 1000));
  const units: [number, string, string][] = [
    [604_800, 'week', 'weeks'],
    [86_400, 'day', 'days'],
    [3_600, 'hour', 'hours'],
    [60, 'minute', 'minutes'],
    [1, 'second', 'seconds'],
  ];
  for (const [secs, one, many] of units) {
    const n = Math.floor(rest / secs);
    if (n > 0) {
      parts.push(`${n} ${n === 1 ? one : many}`);
      rest -= n * secs;
    }
    if (parts.length === 2) break;
  }
  return parts.length ? parts.join(' ') : '0 seconds';
}

export function relativeTimestamp(ms: number): string {
  return `<t:${Math.floor(ms / 1000)}:R>`;
}

export function fullTimestamp(ms: number): string {
  return `<t:${Math.floor(ms / 1000)}:f>`;
}

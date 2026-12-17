export type Lang = 'de' | 'en';

export const LANGUAGES: { code: Lang; label: string }[] = [
  { code: 'de', label: 'Deutsch' },
  { code: 'en', label: 'English' },
];

const STORAGE_KEY = 'lang';
type Dict = Record<string, string>;

function detect(): Lang {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    const known = LANGUAGES.find((l) => l.code === stored);
    if (known) return known.code;
  } catch {
    /* localStorage gesperrt */
  }
  return navigator.language?.toLowerCase().startsWith('de') ? 'de' : 'en';
}

export const lang: Lang = detect();
export const locale = lang === 'de' ? 'de-DE' : 'en-GB';

if (typeof document !== 'undefined') document.documentElement.lang = lang;

const failed = (err: unknown) => {
  console.error('[i18n] Wörterbuch konnte nicht geladen werden:', err);
  return null;
};
// Die Oberfläche ist auf Deutsch geschrieben, der Server antwortet auf Englisch
const dict: Dict | null = lang === 'en' ? await import('./locales/en').then((m) => m.en, failed) : null;
const serverDict: Dict | null = lang === 'de' ? await import('./locales/de-server').then((m) => m.deServer, failed) : null;
const missing = new Set<string>();

// Nur eigene Einträge, sonst würde z. B. „constructor“ auf Object.prototype treffen.
const own = (d: Dict | null, key: string): string | undefined => (d && Object.hasOwn(d, key) ? d[key] : undefined);

export type Vars = Record<string, string | number | null | undefined>;

export function t(text: string, vars?: Vars): string {
  let out = text;
  if (dict) {
    const hit = own(dict, text);
    if (hit !== undefined) out = hit;
    else if (import.meta.env.DEV && !missing.has(text)) {
      missing.add(text);
      console.warn(`[i18n] Übersetzung fehlt (${lang}):`, JSON.stringify(text));
    }
  }
  if (vars) out = out.replace(/\{(\w+)\}/g, (m, k: string) => (Object.hasOwn(vars, k) ? String(vars[k] ?? '') : m));
  return out;
}

export function setLang(next: Lang): void {
  if (next === lang) return;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    /* ignorieren */
  }
  window.location.reload();
}

// Formatierung

export const fmtNumber = (n: number, opts?: Intl.NumberFormatOptions) => n.toLocaleString(locale, opts);
export const fmtDate = (d: number | Date, opts?: Intl.DateTimeFormatOptions) => new Date(d).toLocaleDateString(locale, opts);
export const fmtDateTime = (d: number | Date, opts?: Intl.DateTimeFormatOptions) =>
  new Date(d).toLocaleString(locale, opts ?? { dateStyle: 'short', timeStyle: 'short' });
export const fmtTime = (d: number | Date) => new Date(d).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });

// Fehlermeldungen vom Server

const SERVER_PATTERNS: [RegExp, string][] = [
  [/^Too many failed attempts\. Please wait (.+?) minute\(s\)\.$/, 'Too many failed attempts. Please wait {1} minute(s).'],
  [/^The password must be at least (.+) characters long\.$/, 'The password must be at least {1} characters long.'],
  [/^The history of (.+) is not fully readable$/s, 'The history of {1} is not fully readable'],
  [/^“(.+)” is already a built-in command\.$/s, '“{1}” is already a built-in command.'],
  [/^“(.+?)” is already used by “(.+)”\.$/s, '“{1}” is already used by “{2}”.'],
  [/^A template “(.+)” already exists\.$/s, 'A template “{1}” already exists.'],
  [/^Matrix server: (.+?) \(missing bot permission\?\) – (.+)$/s, 'Matrix server: {1} (missing bot permission?) – {2}'],
  [/^The bot lacks admin rights \(power level 100\) in: (.+)$/s, 'The bot lacks admin rights (power level 100) in: {1}'],
  [/^Not in the alert room and therefore unreachable: (.+)$/s, 'Not in the alert room and therefore unreachable: {1}'],
  [
    /^The bot can't get into the room (.+?)\. Please invite it there\. \((.+)\)$/s,
    "The bot can't get into the room {1}. Please invite it there. ({2})",
  ],
  [/^At most (.+) templates per space\.$/, 'At most {1} templates per space.'],
  [
    /^The bot doesn't have enough rights in this room for that \((.+)\)\.$/s,
    "The bot doesn't have enough rights in this room for that ({1}).",
  ],
  [
    /^Room version (.+?) doesn't support “Space members” yet \(8 or newer is required\)\.$/,
    "Room version {1} doesn't support “Space members” yet (8 or newer is required).",
  ],
  [
    /^Room version (.+?) doesn't support asking to join yet \(7 or newer is required\)\.$/,
    "Room version {1} doesn't support asking to join yet (7 or newer is required).",
  ],
  [
    /^Synapse couldn't give the bot any rights: (.+) This only works if someone from this homeserver is an admin there\.$/s,
    "Synapse couldn't give the bot any rights: {1} This only works if someone from this homeserver is an admin there.",
  ],
  [
    /^Deletes the latest messages in the room \(max\. (.+)\), optionally only from one user\.$/,
    'Deletes the latest messages in the room (max. {1}), optionally only from one user.',
  ],
  [
    /^The image could not be loaded \(unreachable, not an image or larger than 10 MB\): (.+)$/s,
    'The image could not be loaded (unreachable, not an image or larger than 10 MB): {1}',
  ],
  [/^Analysis thread exited \(code (.+)\)\.$/, 'Analysis thread exited (code {1}).'],
  [
    /^Download of (.+?) failed \(HTTP (.+?)\)\. Is the model “(.+)” correct\?$/s,
    'Download of {1} failed (HTTP {2}). Is the model “{3}” correct?',
  ],
  [/^The alias (.+) could not be resolved\.$/s, 'The alias {1} could not be resolved.'],
  [/^The bot could not join the list \((.+)\)\.$/s, 'The bot could not join the list ({1}).'],
  [/^(.+): missing permission for m\.room\.server_acl$/s, '{1}: missing permission for m.room.server_acl'],
  [/^(.+) not found\.$/s, '{1} not found.'],
];

export function tServer(message: string): string {
  if (!serverDict) return message;
  const look = (s: string) => own(serverDict, s) ?? s;
  const direct = own(serverDict, message);
  if (direct !== undefined) return direct;
  const invalid = /^Invalid input: (.*)$/s.exec(message);
  if (invalid) {
    const parts = invalid[1]!.split('; ').map((p) => {
      const [path, ...msg] = p.split(' – ');
      return msg.length ? `${path === 'Value' ? look('Value') : path} – ${look(msg.join(' – '))}` : look(p);
    });
    return `${look('Invalid input:')} ${parts.join('; ')}`;
  }
  for (const [re, key] of SERVER_PATTERNS) {
    const m = re.exec(message);
    if (!m) continue;
    return look(key).replace(/\{(\d)\}/g, (_x, n: string) => look(m[Number(n)] ?? ''));
  }
  return message;
}

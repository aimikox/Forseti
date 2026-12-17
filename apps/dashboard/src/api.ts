import { t, tServer } from './i18n';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export const enc = encodeURIComponent;

type Listener = () => void;
const unauthorizedListeners = new Set<Listener>();

export function onUnauthorized(fn: Listener): () => void {
  unauthorizedListeners.add(fn);
  return () => unauthorizedListeners.delete(fn);
}

async function send(method: string, path: string, body?: BodyInit, contentType?: string): Promise<Response> {
  const headers: Record<string, string> = { 'X-Requested-With': 'matrix-dashboard' };
  if (contentType) headers['Content-Type'] = contentType;
  const res = await fetch(`/api${path}`, { method, headers, body, credentials: 'same-origin' });
  if (res.status === 401 && !path.startsWith('/auth/')) {
    for (const fn of unauthorizedListeners) fn();
  }
  return res;
}

async function parse<T>(res: Response): Promise<T> {
  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = undefined;
  }
  if (!res.ok) {
    const msg = (data as { error?: string } | undefined)?.error;
    throw new ApiError(res.status, msg ? tServer(msg) : t('Fehler {status}', { status: res.status }));
  }
  return data as T;
}

const json = <T>(method: string, path: string, body?: unknown) =>
  send(method, path, body !== undefined ? JSON.stringify(body) : undefined, body !== undefined ? 'application/json' : undefined).then((r) =>
    parse<T>(r),
  );

export const api = {
  get: <T>(path: string) => json<T>('GET', path),
  post: <T>(path: string, body?: unknown) => json<T>('POST', path, body ?? {}),
  put: <T>(path: string, body: unknown) => json<T>('PUT', path, body),
  del: <T>(path: string) => json<T>('DELETE', path),
  // Datei als rohe Bytes hochladen.
  upload: async <T>(path: string, file: File) => parse<T>(await send('POST', path, file, file.type)),
  postForBlob: async (path: string, body: unknown): Promise<Blob> => {
    const res = await send('POST', path, JSON.stringify(body), 'application/json');
    if (!res.ok) await parse(res);
    return res.blob();
  },
};

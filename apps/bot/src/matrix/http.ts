import { createLogger } from '../logger.js';

const log = createLogger('http');

export class MatrixApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    public readonly detail: string,
    public readonly method: string,
    public readonly path: string,
    public readonly body?: unknown,
  ) {
    super(`${method} ${path} → ${status} ${code}: ${detail}`);
    this.name = 'MatrixApiError';
  }
}

export interface RequestOptions {
  body?: unknown;
  // Rohe Bytes statt JSON (Upload)
  raw?: { data: Uint8Array; contentType: string };
  query?: Record<string, string | number | boolean | undefined>;
  timeoutMs?: number;
  // false = ohne Access-Token (Login, Discovery)
  auth?: boolean;
  signal?: AbortSignal;
  // Netzwerkfehler und 5xx wiederholen. Standard: bei GET und PUT (idempotent), bei POST nicht.
  retry?: boolean;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MAX_RATE_WAIT = 60_000;
const enc = encodeURIComponent;

export function path(strings: TemplateStringsArray, ...values: (string | number)[]): string {
  return strings.reduce((out, s, i) => out + s + (i < values.length ? enc(String(values[i])) : ''), '');
}

// Liest einen Antwort-Body mit Größenlimit. null = zu groß.
export async function readLimited(res: Response, maxBytes: number): Promise<Buffer | null> {
  if (Number(res.headers.get('content-length') ?? 0) > maxBytes) {
    await res.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!res.body) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    total += chunk.byteLength;
    if (total > maxBytes) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// Dünner HTTP-Client für die Client-Server- und die Synapse-Admin-API mit Rate-Limit-Behandlung.
export class MatrixHttp {
  token: string | null = null;
  // Schreibende Anfragen warten gemeinsam, wenn der Server ein Limit gemeldet hat.
  private writeUntil = 0;

  constructor(private base: string) {}

  get baseUrl(): string {
    return this.base;
  }

  setBaseUrl(url: string): void {
    this.base = url.replace(/\/+$/, '');
  }

  get<T>(p: string, opts: RequestOptions = {}): Promise<T> {
    return this.request<T>('GET', p, opts);
  }
  put<T>(p: string, body: unknown, opts: RequestOptions = {}): Promise<T> {
    return this.request<T>('PUT', p, { ...opts, body });
  }
  post<T>(p: string, body: unknown, opts: RequestOptions = {}): Promise<T> {
    return this.request<T>('POST', p, { ...opts, body });
  }

  async request<T>(method: string, p: string, opts: RequestOptions = {}): Promise<T> {
    const res = await this.fetch(method, p, opts);
    const text = await res.text();
    return (text ? safeJson(text) : undefined) as T;
  }

  async fetch(method: string, p: string, opts: RequestOptions = {}): Promise<Response> {
    const url = new URL(this.base + p);
    for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
    const headers: Record<string, string> = { 'User-Agent': 'forseti (self-hosted)' };
    if (opts.auth !== false && this.token) headers.Authorization = `Bearer ${this.token}`;
    let body: string | Uint8Array<ArrayBuffer> | undefined;
    if (opts.raw) {
      headers['Content-Type'] = opts.raw.contentType;
      body = new Uint8Array(opts.raw.data);
    } else if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }
    const write = method !== 'GET';
    const mayRetry = opts.retry ?? (method === 'GET' || method === 'PUT');

    let rateHits = 0;
    for (let attempt = 0; ; attempt++) {
      if (write && this.writeUntil > Date.now()) await sleep(this.writeUntil - Date.now());
      let res: Response;
      try {
        const timeout = AbortSignal.timeout(opts.timeoutMs ?? 30_000);
        res = await fetch(url, { method, headers, body, signal: opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout });
      } catch (err) {
        if (mayRetry && attempt < 3 && !opts.signal?.aborted) {
          await sleep(1000 * 2 ** attempt);
          continue;
        }
        throw networkError(err, method, p);
      }
      if (res.ok) return res;

      const text = await res.text().catch(() => '');
      const data = (safeJson(text) ?? {}) as { errcode?: string; error?: string; retry_after_ms?: number };
      if (res.status === 429 && rateHits < 8) {
        rateHits++;
        const header = Number(res.headers.get('retry-after'));
        const wait = Math.min(MAX_RATE_WAIT, Math.max(250, data.retry_after_ms ?? (header ? header * 1000 : 1000 * 2 ** rateHits)));
        if (write) this.writeUntil = Math.max(this.writeUntil, Date.now() + wait);
        log.debug(`Rate-Limit bei ${method} ${p}, warte ${wait} ms`);
        await sleep(wait + 50);
        attempt--;
        continue;
      }
      if (res.status >= 500 && mayRetry && attempt < 2) {
        await sleep(1000 * 2 ** attempt);
        continue;
      }
      throw new MatrixApiError(
        res.status,
        data.errcode ?? 'M_UNKNOWN',
        data.error ?? (text.slice(0, 200) || res.statusText),
        method,
        p,
        data,
      );
    }
  }
}

function networkError(err: unknown, method: string, p: string): Error {
  const e = err as Error & { cause?: { code?: string; message?: string } };
  return new Error(`${method} ${p}: ${e.cause?.code ?? e.cause?.message ?? e.message}`, { cause: err });
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

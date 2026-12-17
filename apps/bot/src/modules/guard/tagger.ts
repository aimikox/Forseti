import { randomUUID } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Worker } from 'node:worker_threads';
import type { GuardModelState } from '@forseti/shared';
import { createLogger } from '../../logger.js';

const log = createLogger('guard');
const require = createRequire(import.meta.url);

// Schutz vor Decompression-Bombs (sehr kleine Datei, riesige Pixelzahl).
const MAX_PIXELS = 80_000_000;
const MODEL_FILES = ['model.onnx', 'selected_tags.csv'] as const;

// Inferenz im Worker-Thread: `session.run` von onnxruntime-node arbeitet synchron und würde sonst
// Gateway und Dashboard für die Dauer jeder Analyse blockieren. Der Code liegt als Text vor,
// damit der Bot weiterhin als eine einzige Datei gebündelt werden kann.
// biome-ignore lint/complexity/noUselessStringRaw: Backslashes im Worker-Code sollen auch später unverändert ankommen
const WORKER_SOURCE = String.raw`
const { parentPort, workerData } = require('node:worker_threads');
const ort = require(workerData.ortPath);
let session, inputName, outputName, size = 448, fixedBatch = null;

function errText(e) { return String((e && e.message) || e).slice(0, 500); }

(async () => {
  try {
    session = await ort.InferenceSession.create(workerData.modelPath, {
      executionProviders: ['cpu'],
      intraOpNumThreads: workerData.threads,
      graphOptimizationLevel: 'all',
    });
    inputName = session.inputNames[0];
    outputName = session.outputNames[0];
    const meta = (session.inputMetadata || [])[0];
    const shape = (meta && meta.shape) || [];
    if (typeof shape[1] === 'number' && shape[1] > 0) size = shape[1];
    if (typeof shape[0] === 'number' && shape[0] > 0) fixedBatch = shape[0];
    parentPort.postMessage({ type: 'ready', size });
  } catch (e) {
    parentPort.postMessage({ type: 'fatal', error: errText(e) });
  }
})();

async function runBatch(pixels, count) {
  const res = await session.run({ [inputName]: new ort.Tensor('float32', pixels, [count, size, size, 3]) });
  return res[outputName].data;
}

parentPort.on('message', async (m) => {
  try {
    const per = size * size * 3;
    let out = null;
    const merge = (probs, count) => {
      const n = probs.length / count;
      if (!out) out = new Float32Array(n).fill(0);
      for (let f = 0; f < count; f++) for (let i = 0; i < n; i++) { const v = probs[f * n + i]; if (v > out[i]) out[i] = v; }
    };
    if (fixedBatch === 1 && m.count > 1) {
      for (let f = 0; f < m.count; f++) merge(await runBatch(m.pixels.subarray(f * per, (f + 1) * per), 1), 1);
    } else {
      merge(await runBatch(m.pixels, m.count), m.count);
    }
    parentPort.postMessage({ type: 'result', id: m.id, probs: out }, [out.buffer]);
  } catch (e) {
    parentPort.postMessage({ type: 'result', id: m.id, error: errText(e) });
  }
});
`;

type SharpFn = typeof import('sharp').default;

interface Pending {
  resolve(probs: Float32Array): void;
  reject(err: Error): void;
}

class InferenceWorker {
  private worker: Worker;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private dead: Error | null = null;
  busy = 0;
  ready: Promise<number>;

  constructor(modelPath: string, threads: number, onDeath: (err: Error) => void) {
    // onnxruntime sendet unter Linux sonst Nutzungsdaten an Microsoft. Muss gesetzt sein, bevor die Bibliothek lädt.
    process.env.ORT_DISABLE_TELEMETRY ??= '1';
    this.worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: { ortPath: require.resolve('onnxruntime-node'), modelPath, threads },
    });
    this.ready = new Promise((resolve, reject) => {
      this.worker.on('message', (m: { type: string; id?: number; size?: number; probs?: Float32Array; error?: string }) => {
        if (m.type === 'ready') resolve(m.size!);
        else if (m.type === 'fatal') reject(new Error(m.error));
        else if (m.type === 'result') {
          const p = this.pending.get(m.id!);
          this.pending.delete(m.id!);
          if (!p) return;
          if (m.error) p.reject(new Error(m.error));
          else p.resolve(m.probs!);
        }
      });
      const die = (err: Error) => {
        if (this.dead) return;
        this.dead = err;
        reject(err);
        this.failAll(err);
        onDeath(err);
      };
      this.worker.on('error', die);
      this.worker.on('exit', (code) => die(new Error(`Analysis thread exited (code ${code}).`)));
    });
    this.ready.catch(() => undefined);
  }

  private failAll(err: Error): void {
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  run(pixels: Float32Array, count: number): Promise<Float32Array> {
    if (this.dead) return Promise.reject(this.dead);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, pixels, count }, [pixels.buffer as ArrayBuffer]);
    });
  }

  terminate(): void {
    this.dead ??= new Error('Tagger was stopped.');
    void this.worker.terminate();
  }
}

function parseTagsCsv(text: string): { names: string[]; categories: number[] } {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  const header = rows.shift() ?? [];
  const nameIdx = header.indexOf('name');
  const catIdx = header.indexOf('category');
  if (nameIdx < 0 || catIdx < 0) throw new Error('selected_tags.csv lacks the expected columns name/category.');
  const names: string[] = [];
  const categories: number[] = [];
  for (const r of rows) {
    if (r.length <= Math.max(nameIdx, catIdx)) continue;
    names.push(r[nameIdx]!);
    categories.push(Number(r[catIdx]));
  }
  return { names, categories };
}

export interface TaggerProgress {
  state: GuardModelState;
  downloaded: number;
  total: number | null;
  error: string | null;
}

// WD-Tagger (SmilingWolf) über onnxruntime-node auf der CPU.
// Vorverarbeitung wie im Original: Transparenz auf Weiß, quadratisch mit weißem Rand auffüllen,
// bikubisch auf die Eingabegröße skalieren, Kanäle als BGR mit Werten 0–255.
export class Tagger {
  private workers: InferenceWorker[] = [];
  private names: string[] = [];
  private index = new Map<string, number>();
  private ratingIdx: number[] = [];
  private size = 448;
  private sharp: SharpFn | null = null;
  private waiting: (() => void)[] = [];
  private stopped = false;
  private readonly abort = new AbortController();
  readonly progress: TaggerProgress = { state: 'off', downloaded: 0, total: null, error: null };

  constructor(
    readonly repo: string,
    readonly workerCount: number,
    private readonly modelDir: string,
  ) {}

  get ready(): boolean {
    return this.progress.state === 'ready';
  }

  get tagCount(): number | null {
    return this.names.length || null;
  }

  async start(redownload = false): Promise<void> {
    try {
      const dir = join(this.modelDir, this.repo.replace('/', '__'));
      if (redownload) await rm(dir, { recursive: true, force: true });
      await this.ensureModel(dir);
      if (this.stopped) return;
      this.progress.state = 'loading';
      const sharp = (await import('sharp')).default;
      sharp.cache(false);
      this.sharp = sharp;

      const csv = parseTagsCsv(await readFile(join(dir, 'selected_tags.csv'), 'utf8'));
      this.names = csv.names;
      this.index = new Map(csv.names.map((n, i) => [n, i]));
      this.ratingIdx = csv.categories.flatMap((c, i) => (c === 9 ? [i] : []));

      const threads = Math.max(1, Math.floor(availableParallelism() / 2));
      const onDeath = (err: Error) => {
        if (this.stopped || this.progress.state !== 'ready') return;
        this.progress.state = 'error';
        this.progress.error = err.message;
        log.error('Analyse-Thread ausgefallen:', err.message);
        this.stopWorkers();
      };
      const workers = Array.from({ length: this.workerCount }, () => new InferenceWorker(join(dir, 'model.onnx'), threads, onDeath));
      this.workers = workers;
      const sizes = await Promise.all(workers.map((w) => w.ready));
      if (this.stopped) return;
      this.size = sizes[0] ?? 448;
      this.progress.state = 'ready';
      log.info(`Tagger geladen: ${this.repo} (${this.names.length} Tags, Eingabe ${this.size}px, ${workers.length} Analyse-Thread(s))`);
    } catch (err) {
      if (this.stopped) return;
      this.progress.state = 'error';
      this.progress.error = (err as Error).message.slice(0, 300);
      log.error(`Tagger konnte nicht geladen werden (${this.repo}):`, (err as Error).message);
      this.stopWorkers();
    }
  }

  stop(): void {
    this.stopped = true;
    this.abort.abort();
    this.stopWorkers();
  }

  private stopWorkers(): void {
    const workers = this.workers;
    this.workers = [];
    for (const w of workers) w.terminate();
    // Wartende Analysen aufwecken, damit sie mit „nicht bereit“ abbrechen
    for (const wake of this.waiting.splice(0)) wake();
  }

  private async ensureModel(dir: string): Promise<void> {
    const missing = MODEL_FILES.filter((f) => !existsSync(join(dir, f)));
    if (!missing.length) return;
    this.progress.state = 'downloading';
    log.info(`Lade Modell ${this.repo} herunter (einmalig, ~470 MB) …`);
    await mkdir(dir, { recursive: true });
    // Reste abgebrochener Downloads (z. B. nach einem Absturz) wegräumen. Ein zweiter Download läuft nie parallel,
    // weil stop() den ersten abbricht, der eigene Dateiname schützt trotzdem vor Überschneidungen.
    for (const f of await readdir(dir)) if (f.endsWith('.part')) await rm(join(dir, f), { force: true }).catch(() => undefined);
    for (const file of missing) {
      if (this.stopped) return;
      const url = `https://huggingface.co/${this.repo}/resolve/main/${file}`;
      const res = await fetch(url, { redirect: 'follow', signal: this.abort.signal, headers: { 'User-Agent': 'forseti-guard' } });
      if (!res.ok || !res.body) throw new Error(`Download of ${file} failed (HTTP ${res.status}). Is the model “${this.repo}” correct?`);
      const size = Number(res.headers.get('content-length')) || 0;
      if (file === 'model.onnx') this.progress.total = size || null;
      const part = join(dir, `${file}.${randomUUID().slice(0, 8)}.part`);
      const counter = new TransformCounter((n) => {
        if (file === 'model.onnx') this.progress.downloaded += n;
      });
      try {
        await pipeline(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream), counter, createWriteStream(part), {
          signal: this.abort.signal,
        });
      } catch (err) {
        await rm(part, { force: true });
        throw err;
      }
      if (this.stopped) {
        await rm(part, { force: true });
        return;
      }
      await rename(part, join(dir, file));
    }
    log.info(`Modell ${this.repo} gespeichert unter ${dir}`);
  }

  private static frameIndices(n: number, max: number): number[] {
    const k = Math.min(n, max);
    if (k <= 1) return [0];
    const step = (n - 1) / (k - 1);
    const out = new Set<number>();
    for (let i = 0; i < k; i++) out.add(i === k - 1 ? n - 1 : Math.floor(i * step));
    return [...out];
  }

  private async prepare(data: Buffer, maxFrames: number): Promise<{ pixels: Float32Array; count: number }> {
    const sharp = this.sharp!;
    const meta = await sharp(data, { limitInputPixels: MAX_PIXELS }).metadata();
    const pages = meta.pages && meta.pages > 1 ? meta.pages : 1;
    const frames = Tagger.frameIndices(pages, maxFrames);
    const per = this.size * this.size * 3;
    const pixels = new Float32Array(per * frames.length);
    let count = 0;
    for (const page of frames) {
      let raw: Buffer;
      try {
        const out = await sharp(data, { page, pages: 1, limitInputPixels: MAX_PIXELS })
          .flatten({ background: '#ffffff' })
          .resize(this.size, this.size, { fit: 'contain', background: '#ffffff', kernel: 'cubic' })
          .toColourspace('srgb')
          .removeAlpha()
          .raw()
          .toBuffer({ resolveWithObject: true });
        if (out.info.channels !== 3 || out.data.length !== per) continue;
        raw = out.data;
      } catch (err) {
        if (count === 0 && page === frames[frames.length - 1]) throw err;
        continue;
      }
      const base = count * per;
      for (let i = 0; i < per; i += 3) {
        pixels[base + i] = raw[i + 2]!; // B
        pixels[base + i + 1] = raw[i + 1]!; // G
        pixels[base + i + 2] = raw[i]!; // R
      }
      count++;
    }
    if (!count) throw new Error('The image could not be decoded.');
    return { pixels: count === frames.length ? pixels : pixels.slice(0, count * per), count };
  }

  async analyze(data: Buffer, maxFrames: number): Promise<Float32Array> {
    if (!this.ready || !this.workers.length) throw new Error('Tagger is not ready.');
    const { pixels, count } = await this.prepare(data, maxFrames);
    const worker = await this.acquire();
    try {
      return await worker.run(pixels, count);
    } finally {
      worker.busy--;
      this.waiting.shift()?.();
    }
  }

  private async acquire(): Promise<InferenceWorker> {
    for (;;) {
      const free = this.workers.find((w) => w.busy === 0);
      if (free) {
        free.busy++;
        return free;
      }
      if (!this.workers.length) throw new Error('Tagger is not ready.');
      await new Promise<void>((r) => this.waiting.push(r));
    }
  }

  scoresFor(probs: Float32Array, tags: string[]): Record<string, number> {
    const out: Record<string, number> = {};
    for (const t of tags) {
      const i = this.index.get(t);
      if (i !== undefined) out[t] = probs[i]!;
    }
    return out;
  }

  rating(probs: Float32Array): Record<string, number> {
    const out: Record<string, number> = {};
    for (const i of this.ratingIdx) out[this.names[i]!] = probs[i]!;
    return out;
  }

  knowsTag(tag: string): boolean {
    return this.index.has(tag);
  }
}

// Zählt die durchlaufenden Bytes eines Streams (für den Download-Fortschritt).
class TransformCounter extends Transform {
  constructor(private readonly onBytes: (n: number) => void) {
    super();
  }
  override _transform(chunk: Buffer, _enc: BufferEncoding, cb: (err?: Error | null, data?: Buffer) => void): void {
    this.onBytes(chunk.length);
    cb(null, chunk);
  }
}

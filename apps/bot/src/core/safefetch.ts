import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from 'node:dns';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';

// Lädt fremde Bild-Links (z. B. aus Nachrichten des Dashboards). Weil Platzhalter wie {args} Nutzereingaben enthalten können,
// sind private und lokale Adressen gesperrt, sonst könnte der Bot als Sprungbrett ins interne Netz dienen.
// Geprüft wird die Adresse, mit der wirklich verbunden wird (kein zweites DNS-Nachschlagen dazwischen).
const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const)
  blocked.addSubnet(net, prefix, 'ipv4');
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const)
  blocked.addSubnet(net, prefix, 'ipv6');

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (!family) return false;
  if (family === 4) return !blocked.check(address, 'ipv4');
  const mapped = /^::ffff:(?:(\d+\.\d+\.\d+\.\d+)|([\da-f]{1,4}):([\da-f]{1,4}))$/i.exec(address);
  if (mapped) {
    const v4 = mapped[1] ?? [parseInt(mapped[2]!, 16), parseInt(mapped[3]!, 16)].flatMap((n) => [n >> 8, n & 255]).join('.');
    return isPublicAddress(v4);
  }
  return !blocked.check(address, 'ipv6');
}

function safeLookup(
  hostname: string,
  options: LookupOptions,
  cb: (err: Error | null, address: string | LookupAddress[], family?: number) => void,
): void {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return cb(err, '');
    const ok = addresses.filter((a) => isPublicAddress(a.address));
    if (!ok.length) return cb(new Error('Target is in a private network'), '');
    if (options.all) cb(null, ok);
    else cb(null, ok[0]!.address, ok[0]!.family);
  });
}

function open(url: URL, timeoutMs: number): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (isIP(host) && !isPublicAddress(host)) return reject(new Error('Target is in a private network'));
    const req = (url.protocol === 'https:' ? httpsRequest : httpRequest)(
      url,
      {
        lookup: safeLookup as never,
        headers: { 'User-Agent': 'forseti (self-hosted)', Accept: 'image/*' },
        signal: AbortSignal.timeout(timeoutMs),
      },
      resolve,
    );
    req.on('error', reject);
    req.end();
  });
}

// Lädt eine öffentliche http(s)-Adresse. null bei Fehler, zu großer Datei oder gesperrtem Ziel.
export async function fetchPublic(
  link: string,
  maxBytes: number,
  timeoutMs = 15_000,
): Promise<{ data: Buffer; contentType: string } | null> {
  try {
    let url = new URL(link);
    for (let hop = 0; hop < 4; hop++) {
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
      const res = await open(url, timeoutMs);
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.destroy();
        url = new URL(res.headers.location, url);
        continue;
      }
      if (status !== 200 || Number(res.headers['content-length'] ?? 0) > maxBytes) {
        res.destroy();
        return null;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of res as AsyncIterable<Buffer>) {
        total += chunk.length;
        if (total > maxBytes) {
          res.destroy();
          return null;
        }
        chunks.push(chunk);
      }
      return { data: Buffer.concat(chunks), contentType: (res.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase() };
    }
    return null;
  } catch {
    return null;
  }
}

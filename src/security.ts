import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
export const secret = () => randomBytes(32).toString('hex');
export const digest = (value: string) => createHash('sha256').update(value).digest('hex');
export function equal(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
export function localOrigin(host: string | undefined, port: number): string | undefined {
  if (host === `127.0.0.1:${port}` || host === `localhost:${port}`) return `http://${host}`;
}

export function parsePublicOrigin(value: string | undefined): URL | undefined {
  if (!value) return;
  const url = URL.parse(value);
  if (!url || url.protocol !== 'https:' || url.username || url.password ||
      !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(url.hostname) ||
      ![url.origin, `${url.origin}/`].includes(value) ||
      ['localhost', '127.0.0.1'].includes(url.hostname)) {
    throw new Error('LINE_ARCHIVE_PUBLIC_ORIGIN must be an HTTPS origin such as https://line.example.com.');
  }
  return url;
}

export function allowedOrigin(origin: string | undefined, host: string | undefined, port = 8787, publicUrl?: URL): boolean {
  const expected = publicUrl && host === publicUrl.host ? publicUrl.origin : localOrigin(host, port);
  return expected !== undefined && origin === expected;
}

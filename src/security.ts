import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
export const secret = () => randomBytes(32).toString('hex');
export const digest = (value: string) => createHash('sha256').update(value).digest('hex');
export function equal(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
export function allowedOrigin(origin: string | undefined, host: string | undefined, port = 8787): boolean {
  return !!host && [`127.0.0.1:${port}`, `localhost:${port}`].includes(host) && origin === `http://${host}`;
}

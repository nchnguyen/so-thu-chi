import { randomBytes, scrypt, timingSafeEqual, createHash, createHmac, createCipheriv, createDecipheriv } from 'node:crypto';
import { promisify } from 'node:util';

const kdf = promisify(scrypt);
const N = 2 ** 17, r = 8, p = 1, maxmem = 256 * 1024 * 1024;

export const token = (n = 32) => randomBytes(n).toString('base64url');
export const sha = s => createHash('sha256').update(s).digest('base64url');
export const same = (a, b) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

export async function hashPassword(pw) {
  const salt = randomBytes(16);
  const key = await kdf(pw.normalize('NFKC'), salt, 32, { N, r, p, maxmem });
  return `scrypt$${N}$${r}$${p}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}
export async function checkPassword(pw, stored) {
  const [, n, rr, pp, salt, key] = stored.split('$');
  const want = Buffer.from(key, 'base64url');
  const got = await kdf(pw.normalize('NFKC'), Buffer.from(salt, 'base64url'), want.length, { N: +n, r: +rr, p: +pp, maxmem });
  return timingSafeEqual(got, want);
}

// Mã hóa khóa TOTP trước khi lưu; aad gắn bản mã với đúng một người dùng
export function seal(text, key, aad) {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(aad));
  return Buffer.concat([iv, c.update(text, 'utf8'), c.final(), c.getAuthTag()]).toString('base64url');
}
export function open(sealed, key, aad) {
  const b = Buffer.from(sealed, 'base64url');
  const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12)).setAAD(Buffer.from(aad)).setAuthTag(b.subarray(-16));
  return d.update(b.subarray(12, -16), undefined, 'utf8') + d.final('utf8');
}

// TOTP theo RFC 6238: SHA-1, 6 số, 30 giây
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32(buf) {
  let bits = '', out = '';
  for (const b of buf) bits += b.toString(2).padStart(8, '0');
  for (let i = 0; i < bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)];
  return out;
}
function unbase32(s) {
  const bits = [...s].map(c => B32.indexOf(c).toString(2).padStart(5, '0')).join('');
  return Buffer.from(bits.match(/.{8}/g).map(b => parseInt(b, 2)));
}
export const newTotp = () => base32(randomBytes(20));
export const totpStep = () => Math.floor(Date.now() / 30000);
export function totpAt(secret, step) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', unbase32(secret)).update(msg).digest(), o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}
// Trả về bước thời gian khớp, hoặc null. Cho lệch đồng hồ 30 giây mỗi phía.
export function matchTotp(secret, code) {
  const now = totpStep();
  let hit = null;
  for (const s of [now - 1, now, now + 1]) if (same(totpAt(secret, s), code)) hit = s;
  return hit;
}

export const newRecovery = () => Array.from({ length: 10 }, () => base32(randomBytes(10)).toLowerCase().match(/.{4}/g).join('-'));
export const cleanRecovery = s => s.toLowerCase().replace(/[^a-z2-7]/g, '').match(/.{1,4}/g)?.join('-') ?? '';

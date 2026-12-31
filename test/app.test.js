import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { createApp } from '../server/app.js';
import { totpAt, totpStep } from '../server/crypto.js';
import { calc } from '../public/calc.js';
import { dueMonth, cardState, cashBalance } from '../public/ledger.js';

const origin = 'http://localhost:3000', signupCode = 'ma-moi-thu-nghiem', PW = 'mat khau rat dai 1';
let db, server, base;
before(async () => {
  db = new PGlite();
  await db.exec(await readFile(new URL('../server/schema.sql', import.meta.url), 'utf8'));
  await new Promise(r => server = createApp(db, { origin, appKey: randomBytes(32), signupCode }).listen(0, r));
  base = `http://localhost:${server.address().port}/api`;
});
after(async () => { server.close(); server.closeAllConnections(); await db.close(); });

function client() {
  let jar = '';
  const c = async (method, url, body, headers = {}) => {
    const r = await fetch(base + url, { method, headers: { origin, cookie: jar, 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
    const set = r.headers.getSetCookie().find(x => x.startsWith('sid='));
    if (set) { c.raw = set; jar = set.split(';')[0]; }
    return { status: r.status, body: await r.json() };
  };
  c.jar = v => v === undefined ? jar : (jar = v);
  return c;
}
async function signUp(email) {
  await db.query("DELETE FROM attempts WHERE key LIKE 'reg:%'"); // giới hạn đăng ký theo IP được thử riêng
  const c = client();
  assert.equal((await c('POST', '/register', { email, password: PW, code: signupCode })).status, 200);
  const { secret } = (await c('POST', '/totp/start', {})).body;
  const r = await c('POST', '/totp/confirm', { code: totpAt(secret, totpStep()) });
  assert.equal(r.status, 200);
  return { c, secret, recovery: r.body.recovery };
}
const resetTotp = email => db.query('UPDATE users SET totp_last = 0 WHERE email = $1', [email]);
const item = { month: '2027-01', type: 'chi', name: 'MB', amount: '1.948.753 + 579.000', note: '', fixed: false, paid: null, pos: 1, wallet: null, card: null };

test('TOTP khớp vector RFC 6238', () => {
  const s = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  assert.equal(totpAt(s, 1), '287082'); assert.equal(totpAt(s, Math.floor(1111111109 / 30)), '081804');
});
test('tính số tiền', () => {
  assert.equal(calc('1.948.753 + 579.000'), 2527753); assert.equal(calc('7,5tr'), 7500000); assert.equal(calc('abc'), null);
});
test('đăng ký cần đúng mã mời và mật khẩu đủ dài', async () => {
  const c = client();
  assert.equal((await c('POST', '/register', { email: 'x@a.vn', password: PW, code: 'sai' })).status, 403);
  assert.equal((await c('POST', '/register', { email: 'x@a.vn', password: 'ngan', code: signupCode })).status, 400);
});
test('chưa qua lớp 2 thì không đọc được dữ liệu', async () => {
  const { secret, recovery } = await signUp('a@a.vn'), c = client();
  assert.equal((await c('GET', '/items')).status, 401);
  assert.equal((await c('POST', '/login', { email: 'a@a.vn', password: PW })).body.stage, 'mfa');
  for (const [m, u] of [['GET', '/items'], ['POST', '/totp/start'], ['POST', '/totp/confirm'], ['GET', '/passkeys'], ['POST', '/recovery']])
    assert.equal((await c(m, u, m === 'POST' ? { password: PW, code: '000000' } : undefined)).status, 401, u);
  assert.equal((await c('POST', '/mfa', { code: totpAt(secret, totpStep()) })).status, 403, 'mã đã dùng lúc cài đặt không dùng lại được');
  const before = c.jar();
  assert.equal((await c('POST', '/mfa', { code: recovery[0].toUpperCase() })).status, 200);
  assert.notEqual(c.jar(), before, 'mã phiên phải đổi khi lên quyền');
  assert.match(c.raw, /HttpOnly/i); assert.match(c.raw, /SameSite=Strict/i);
  assert.equal((await c('GET', '/items')).status, 200);
  const d = client(); await d('POST', '/login', { email: 'a@a.vn', password: PW });
  assert.equal((await d('POST', '/mfa', { code: recovery[0] })).status, 403, 'mã dự phòng chỉ dùng một lần');
  await resetTotp('a@a.vn');
  assert.equal((await d('POST', '/mfa', { code: totpAt(secret, totpStep()) })).status, 200);
});
test('phiên cài đặt cũ không chiếm được tài khoản đã bật 2 lớp', async () => {
  const c = client(); await c('POST', '/register', { email: 's@a.vn', password: PW, code: signupCode });
  const evil = client(); assert.equal((await evil('POST', '/login', { email: 's@a.vn', password: PW })).body.stage, 'setup');
  const { secret } = (await c('POST', '/totp/start', {})).body;
  assert.equal((await c('POST', '/totp/confirm', { code: totpAt(secret, totpStep()) })).status, 200);
  assert.equal((await evil('POST', '/totp/start', {})).status, 401);
});
test('mỗi người chỉ thấy và sửa dữ liệu của mình', async () => {
  const { c: a } = await signUp('m1@a.vn'), { c: b } = await signUp('m2@a.vn');
  assert.equal((await a('PUT', '/items/k1', item)).status, 200);
  assert.deepEqual((await b('GET', '/items')).body, []);
  assert.equal((await b('PATCH', '/items/k1', { name: 'hack' })).status, 404);
  await b('DELETE', '/items/k1'); await b('PUT', '/items/k1', { ...item, name: 'của B' });
  assert.deepEqual((await a('GET', '/items')).body, [{ id: 'k1', ...item }]);
  assert.equal((await a('PATCH', '/items/k1', { paid: '2027-01-02' })).status, 200);
  assert.equal((await a('PATCH', '/items/k1', { paid: null })).status, 200);
  const { rows } = await db.query("SELECT value, paid FROM items WHERE name = 'MB'");
  assert.equal(Number(rows[0].value), 2527753); assert.equal(rows[0].paid, null);
  assert.equal((await a('PATCH', '/items/k1', { type: 'x' })).status, 400);
  assert.equal((await a('PATCH', '/items/k1', { user_id: 'x' })).status, 400);
});
test('chặn yêu cầu từ trang khác', async () => {
  const { c } = await signUp('o@a.vn');
  assert.equal((await c('PUT', '/items/k', item, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await fetch(base + '/logout', { method: 'POST' })).status, 403);
});
test('đổi mật khẩu cần mật khẩu cũ và đăng xuất nơi khác', async () => {
  const { c, recovery } = await signUp('p@a.vn'), d = client();
  await d('POST', '/login', { email: 'p@a.vn', password: PW }); await d('POST', '/mfa', { code: recovery[1] });
  assert.equal((await c('POST', '/password', { password: 'sai', next: PW + PW })).status, 403);
  assert.equal((await c('POST', '/password', { password: PW, next: PW + PW })).status, 200);
  assert.equal((await d('GET', '/items')).status, 401); assert.equal((await c('GET', '/items')).status, 200);
  assert.equal((await c('POST', '/passkeys/start', { password: 'sai' })).status, 403);
});
test('đăng xuất hủy phiên ở máy chủ', async () => {
  const { c } = await signUp('l@a.vn'), old = c.jar();
  await c('POST', '/logout'); c.jar(old);
  assert.equal((await c('GET', '/items')).status, 401);
});
test('khóa sau nhiều lần thử sai', async () => {
  await signUp('r@a.vn'); const c = client();
  for (let i = 0; i < 10; i++) assert.equal((await c('POST', '/login', { email: 'r@a.vn', password: 'sai' })).status, 401);
  assert.equal((await c('POST', '/login', { email: 'r@a.vn', password: PW })).status, 429);
});
test('khóa 2 lớp không lưu dạng đọc được', async () => {
  const { secret } = await signUp('e@a.vn');
  assert.ok(!JSON.stringify((await db.query('SELECT * FROM users')).rows).includes(secret));
});

test('tháng phải trả theo ngày sao kê và ngày đến hạn', () => {
  const due = (d, close_day, due_day) => dueMonth(d, { close_day, due_day });
  assert.equal(due('2027-01-31', null, null), '2027-01');
  assert.equal(due('2027-01-20', 20, 5), '2027-02'); assert.equal(due('2027-01-21', 20, 5), '2027-03');
  assert.equal(due('2027-01-10', 10, 25), '2027-01'); assert.equal(due('2027-01-11', 10, 25), '2027-02');
  assert.equal(due('2027-12-25', 20, 5), '2028-02'); assert.equal(due('2027-02-28', 31, 15), '2027-03');
});
test('100 lần quẹt là một khoản dự chi, trả một lần, trả thiếu thì còn nợ', () => {
  const card = { id: 'm', kind: 'credit', close_day: null, due_day: null };
  const moves = Array.from({ length: 100 }, (_, i) => ({ id: 'a' + i, kind: 'mua', wallet: 'm', date: '2027-01-15', amount: '30k', due: null }));
  const pay = amount => ({ type: 'chi', card: 'm', wallet: 'v', amount });
  let s = cardState(card, moves, [], '2027-01');
  assert.equal(s.debt, 3e6); assert.deepEqual(s.months, { '2027-01': { sum: 3e6, n: 100 } });
  s = cardState(card, moves, [pay('2tr')], '2027-01');
  assert.equal(s.debt, 1e6); assert.equal(s.months['2027-01'].sum, 1e6);
  assert.deepEqual(cardState(card, moves, [pay('2tr')], '2027-02').months, { '2027-02': { sum: 1e6, n: 34 } }, 'nợ quá hạn dồn sang tháng này');
  s = cardState(card, moves, [pay('3tr')], '2027-01');
  assert.equal(s.debt, 0); assert.deepEqual(s.months, {});
  s = cardState(card, [...moves, { id: 'z', kind: 'lech', wallet: 'm', date: '2027-01-31', amount: '-500000', due: null }], [], '2027-01');
  assert.equal(s.debt, 2.5e6); assert.equal(s.months['2027-01'].sum, 2.5e6);
});
test('số dư ví: thu, chi, chuyển tiền; dự chi chưa trừ', () => {
  const w = id => ({ id, kind: 'cash', amount: '1000000' });
  const its = [{ type: 'thu', wallet: 'v', amount: '5tr' }, { type: 'chi', wallet: 'v', amount: '2tr', card: 'm' }, { type: 'duchi', wallet: 'v', amount: '9tr' }, { type: 'chi', wallet: null, amount: '7tr' }];
  const mv = [{ kind: 'chuyen', wallet: 'v', to_wallet: 'p', amount: '500k' }, { kind: 'mua', wallet: 'v', amount: '1tr' }];
  assert.equal(cashBalance(w('v'), mv, its), 3.5e6); assert.equal(cashBalance(w('p'), mv, its), 1.5e6);
});
test('ví và giao dịch: chỉ của mình, dữ liệu sai bị từ chối', async () => {
  const { c: a } = await signUp('v1@a.vn'), { c: b } = await signUp('v2@a.vn');
  assert.equal((await client()('GET', '/all')).status, 401);
  assert.equal((await a('PUT', '/wallets/h', { kind: 'credit', name: 'HSBC', close_day: 20, due_day: 5 })).status, 200);
  assert.equal((await a('PUT', '/moves/x', { kind: 'mua', date: '2027-01-02', wallet: 'h', amount: '500k', note: 'ăn tối' })).status, 200);
  assert.deepEqual((await b('GET', '/all')).body, { items: [], wallets: [], moves: [] });
  assert.equal((await b('PATCH', '/moves/x', { amount: '1' })).status, 404);
  await b('DELETE', '/wallets/h');
  const all = (await a('GET', '/all')).body;
  assert.equal(all.wallets[0].close_day, 20); assert.equal(all.moves[0].amount, '500k'); assert.equal(all.moves[0].note, 'ăn tối');
  for (const [u, d] of [['/wallets/k', { kind: 'x' }], ['/wallets/k', { kind: 'credit', close_day: 32 }], ['/moves/k', { kind: 'mua', wallet: 'h' }], ['/moves/k', { kind: 'mua', wallet: 'h', date: '2027-01-02', due: 'x' }], ['/users/k', {}]])
    assert.ok((await a('PUT', u, d)).status >= 400, u);
});
test('nâng cấp bảng cũ giữ nguyên dữ liệu và chạy lại được', async () => {
  const old = new PGlite(), sql = await readFile(new URL('../server/schema.sql', import.meta.url), 'utf8');
  await old.exec(sql.slice(0, sql.indexOf('-- Ví (tiền có sẵn)')));
  await old.exec("INSERT INTO users (email, password) VALUES ('a', 'b'); INSERT INTO items (user_id, id, month, type, name, value) SELECT id, 'k', '2027-01', 'chi', 'HSBC', 6628676 FROM users");
  await old.exec(sql); await old.exec(sql);
  assert.deepEqual((await old.query('SELECT name, value::int AS value, wallet, card FROM items')).rows, [{ name: 'HSBC', value: 6628676, wallet: null, card: null }]);
  await old.close();
});

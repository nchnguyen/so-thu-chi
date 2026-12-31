import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { createApp } from '../server/app.js';
import { totpAt, totpStep } from '../server/crypto.js';
import { createIntake } from '../server/intake.js';
import { createDeepseek } from '../server/deepseek.js';
import { createReader, imageType, trouble, withBackup } from '../server/reader.js';
import { createBot, readDate } from '../server/telegram.js';
import { calc } from '../public/calc.js';
import { dueMonth, cardState, cashBalance, viaAI } from '../public/ledger.js';

const origin = 'http://localhost:3000', signupCode = 'ma-moi-thu-nghiem', PW = 'mat khau rat dai 1';
let db, server, base, reading; // reading: AI giả đọc ảnh
before(async () => {
  db = new PGlite();
  await db.exec(await readFile(new URL('../server/schema.sql', import.meta.url), 'utf8'));
  await new Promise(r => server = createApp(db, { origin, appKey: randomBytes(32), signupCode, read: (...a) => reading(...a) }).listen(0, r));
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
  c.photo = async (body = Buffer.from([0xff, 0xd8, 1]), type = 'image/jpeg', from = origin) => { const r = await fetch(base + '/photo', { method: 'POST', headers: { origin: from, cookie: jar, 'content-type': type }, body }); return { status: r.status, body: await r.json() }; };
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
  const used = Number((await db.query("SELECT totp_last FROM users WHERE email = 'a@a.vn'")).rows[0].totp_last); // đúng mã đã dùng, kể cả khi vừa sang 30 giây mới
  assert.equal((await c('POST', '/mfa', { code: totpAt(secret, used) })).status, 403, 'mã đã dùng lúc cài đặt không dùng lại được');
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
  assert.deepEqual((await b('GET', '/all')).body, { items: [], wallets: [], moves: [], photo: true });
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

/* ---------- Cổng ghi sổ từ ảnh ---------- */
async function book(email) {
  const { c } = await signUp(email), user = (await c('GET', '/me')).body.id;
  for (const [id, kind, name] of [['vcb', 'cash', 'VCB'], ['truoc', 'cash', 'Momo trả trước'], ['sau', 'credit', 'Momo trả sau'], ['hsbc', 'credit', 'HSBC']])
    assert.equal((await c('PUT', '/wallets/' + id, { kind, name })).status, 200);
  const box = createIntake(db, { today: () => '2027-01-20' });
  const shot = (x, opt, source = 'telegram') => box.record(user, { status: 'success', kind: 'chi', amount: 85000, date: '2027-01-15', time: null, account: 'vcb', to_account: null, name: 'Highlands', note: '', ref: null, ...x }, source, opt);
  const all = async () => (await c('GET', '/all')).body;
  const money = async () => { const d = await all(), w = id => d.wallets.find(x => x.id === id);
    return { vcb: cashBalance(w('vcb'), d.moves, d.items), truoc: cashBalance(w('truoc'), d.moves, d.items), sau: cardState(w('sau'), d.moves, d.items, '2027-01').debt, hsbc: cardState(w('hsbc'), d.moves, d.items, '2027-01').debt }; };
  return { c, user, box, shot, all, money };
}
test('ảnh: thu, chi, quẹt thẻ, hoàn tiền, chuyển tiền, trả thẻ vào đúng chỗ', async () => {
  const { shot, all, money } = await book('ai1@a.vn');
  const ok = async x => { const r = await shot(x); assert.equal(r.status, 'saved', r.text); return r; };
  const first = await ok({ ref: 'FT 2701.5001' });
  assert.equal(first.text, 'Đã ghi Chi 85.000, Highlands, VCB, ngày 15/01/2027.');
  await ok({ kind: 'thu', amount: 5000000, name: 'Lương' });
  await ok({ account: 'sau', amount: 300000 });
  await ok({ account: 'sau', amount: 100000, kind: 'thu', name: 'Hoàn tiền' });
  await ok({ kind: 'chuyen', to_account: 'truoc', amount: 500000 });
  await ok({ kind: 'chuyen', to_account: 'sau', amount: 50000 }); // chuyển vào thẻ trả sau là trả nợ
  assert.deepEqual(await money(), { vcb: 5000000 - 85000 - 500000 - 50000, truoc: 500000, sau: 150000, hsbc: 0 });
  const d = await all(), x = d.items.find(i => i.id === first.id), pay = d.items.find(i => i.card);
  assert.deepEqual([x.month, x.type, x.amount, x.paid, x.wallet, x.fixed, x.pos], ['2027-01', 'chi', '85.000', '2027-01-15', 'vcb', false, 1]);
  assert.deepEqual([pay.name, pay.card, pay.type], ['Trả Momo trả sau', 'sau', 'chi']);
  assert.ok(x.id.startsWith('q-') && x.id.length <= 40); assert.equal(viaAI(x.id), 'Ghi từ ảnh qua Telegram');
  assert.ok(d.moves.every(m => viaAI(m.id) === 'Ghi từ ảnh qua Telegram')); assert.equal(viaAI('q-mabc123'), ''); assert.equal(viaAI('w-vcb'), '');
});
test('ảnh: gửi trùng không ghi hai lần, kể cả cùng lúc và từ hai nơi', async () => {
  const { c, user, box, shot, all } = await book('ai2@a.vn');
  const r = await Promise.all([shot({ ref: 'MOMO-123456' }), shot({ ref: 'momo 123456' }, {}, 'claude')]);
  assert.deepEqual(r.map(x => x.status), ['saved', 'duplicate']);
  assert.equal((await shot({ ref: 'MOMO123456' }, { confirm: true })).status, 'duplicate', 'bấm vẫn ghi cũng không ghi trùng mã');
  assert.equal((await shot({ ref: 'MOMO123456', amount: 90000 })).status, 'ask');
  assert.equal((await shot({ ref: 'MOMO999999' })).status, 'saved', 'hai mã khác nhau trên cùng tài khoản là hai giao dịch');
  assert.equal((await shot({})).status, 'ask', 'không có mã, cùng ngày cùng tiền thì hỏi');
  assert.equal((await shot({}, { confirm: true })).status, 'saved');
  assert.equal((await all()).items.length, 3);
  // Hoàn tác rồi gửi lại thì ghi được; người khác không hoàn tác được
  const { user: other } = await book('ai3@a.vn');
  assert.equal(await box.undo(other, r[0].id), false); assert.equal(await box.undo(user, r[0].id), true); assert.equal(await box.undo(user, r[0].id), false);
  assert.equal((await all()).items.length, 2);
  assert.equal((await shot({ ref: 'MOMO123456' }, { confirm: true })).status, 'saved');
  await c('PUT', '/items/tay', { ...item, id: undefined });
  assert.equal(await box.undo(user, 'tay'), false); assert.ok((await all()).items.some(x => x.id === 'tay'), 'không xóa được khoản nhập tay');
});
test('ảnh: hai đầu của một lần nạp Momo và khoản đã nhập tay thì hỏi lại', async () => {
  const { c, shot } = await book('ai4@a.vn');
  assert.equal((await shot({ kind: 'chuyen', to_account: 'truoc', amount: 500000, ref: 'VCB000001', time: '09:00' })).status, 'saved');
  assert.equal((await shot({ kind: 'chuyen', to_account: 'truoc', amount: 500000, ref: 'MM0000002', time: '09:01' })).status, 'ask');
  assert.equal((await shot({ kind: 'thu', account: 'truoc', amount: 500000, ref: 'MM0000002', time: '09:01' })).status, 'ask');
  assert.equal((await shot({ kind: 'chuyen', to_account: 'truoc', amount: 500000, ref: 'VCB000003', time: '15:00' })).status, 'saved', 'cách nhau nhiều giờ');
  await c('PUT', '/items/tay', { ...item, name: 'Ăn trưa', amount: '70k', paid: '2027-01-15' });
  const r = await shot({ amount: 70000, ref: 'VCB000004' });
  assert.equal(r.status, 'ask'); assert.match(r.text, /Ăn trưa/);
});
test('ảnh: thiếu hoặc lạ thì hỏi, không thành công thì bỏ qua, không ghi gì', async () => {
  const { c, shot, all, user, box } = await book('ai5@a.vn');
  await c('PATCH', '/wallets/hsbc', { hidden: true });
  for (const [x, miss] of [[{ amount: null }, 'amount'], [{ amount: -5 }, 'amount'], [{ amount: 1.5 }, 'amount'], [{ amount: '85000' }, 'amount'], [{ date: '2027-02-30' }, 'date'], [{ date: null }, 'date'], [{ kind: 'x' }, 'kind'],
    [{ account: null }, 'account'], [{ account: 'w-la' }, 'account'], [{ account: 'hsbc' }, 'account'], [{ kind: 'chuyen' }, 'to_account'], [{ kind: 'chuyen', to_account: 'vcb' }, 'to_account'],
    [{ kind: 'chuyen', account: 'sau', to_account: 'vcb' }, 'account'], [{ kind: 'tra_the', to_account: 'truoc' }, 'to_account'], [{ date: '2027-01-21' }, 'confirm'], [{ date: '2026-01-15' }, 'confirm'], [{ status: undefined }, 'confirm']]) {
    const r = await shot(x); assert.equal(r.status, 'ask', JSON.stringify(x)); assert.deepEqual(r.missing, [miss], JSON.stringify(x));
  }
  for (const status of ['failed', 'pending']) assert.equal((await shot({ status }, { confirm: true })).status, 'skipped');
  assert.throws(() => box.record(user, {}, 'web'));
  const d = await all(); assert.deepEqual([d.items, d.moves], [[], []]);
  assert.equal((await shot({ name: "x'); DROP TABLE items;--\n" + 'a'.repeat(500) })).status, 'saved');
  assert.equal((await all()).items[0].name.length, 200);
});
test('ảnh: một lần chuyển chụp ở cả hai ngân hàng chỉ ghi một lần', async () => {
  const { shot, all } = await book('ai6@a.vn'), x = { kind: 'chuyen', to_account: 'truoc', amount: 50000 };
  assert.equal((await shot({ ...x, ref: '17800000001' })).status, 'saved');
  assert.equal((await shot({ ...x, ref: 'MBVCB.17800000001.303311' })).status, 'duplicate');
  assert.notEqual((await shot({ ...x, amount: 60000, ref: 'MBVCB.17800000001.303311' })).status, 'duplicate', 'khác số tiền thì không phải trùng');
  assert.equal((await shot({ ref: 'MBVCB.17800000002.1', time: '08:00' })).status, 'saved');
  assert.equal((await shot({ ref: '17800000002', time: '08:00' }, {}, 'claude')).status, 'duplicate', 'gửi ngược thứ tự cũng nhận ra');
  assert.equal((await all()).moves.length, 2);
});
test('đọc ảnh: gửi đúng yêu cầu, thử lại một lần, không nhận file lạ', async () => {
  const jpg = Buffer.from([0xff, 0xd8, 1]), sent = [], replies = [];
  const client = { beta: { messages: { create: async p => { sent.push(p); return replies.shift(); } } } };
  const reply = (stop_reason, list) => ({ stop_reason, usage: {}, content: [{ type: 'thinking', thinking: '' }, ...(list ? [{ type: 'text', text: JSON.stringify({ transactions: list }) }] : [])] });
  const ctx = { accounts: [{ id: 'vcb', name: 'VCB', kind: 'cash' }], today: '2027-01-20', caption: 'ăn trưa' };
  const read = createReader(client, { model: 'claude-opus-5-6', owner: 'NGUYEN VAN A' });
  replies.push(reply('schema_enforcement_failed'), reply('end_turn', [{ amount: 5 }]));
  assert.deepEqual((await read(jpg, ctx)).transactions, [{ amount: 5 }]); assert.equal(sent.length, 2);
  const [p] = sent, [img, msg] = p.messages[0].content;
  assert.equal(img.source.media_type, 'image/jpeg'); assert.match(msg.text, /ăn trưa/); assert.match(p.system, /vcb: VCB, tiền có sẵn[\s\S]*NGUYEN VAN A[\s\S]*2027-01-20/);
  assert.equal(p.fallbacks, 'default');
  for (const stop of ['refusal', 'max_tokens']) { replies.push(reply(stop, [])); await assert.rejects(read(jpg, ctx), e => e.say === true); }
  await assert.rejects(read(Buffer.from('<svg>'), ctx), e => e.say === true); assert.equal(sent.length, 4);
  replies.push(reply('end_turn', [])); await createReader(client)(jpg, ctx);
  assert.equal(sent[4].fallbacks, undefined); assert.equal(imageType(Buffer.from('\x89PNG', 'latin1')), 'image/png');
});
test('ảnh: chuyển sang ngân hàng có cả tài khoản và thẻ thì luôn hỏi lại', async () => {
  const { c, user, shot, all, money } = await book('ai7@a.vn');
  await c('PUT', '/wallets/mb', { kind: 'credit', name: 'MB' }); await c('PUT', '/wallets/mbtk', { kind: 'cash', name: 'MB tài khoản' });
  await db.query("UPDATE wallets SET pair = CASE id WHEN 'mb' THEN 'mbtk' ELSE 'mb' END WHERE user_id = $1 AND id IN ('mb', 'mbtk')", [user]);
  await c('PATCH', '/wallets/mb', { name: 'MB' }); // sửa ví trong app không làm mất cặp
  for (const [kind, to_account] of [['chuyen', 'mb'], ['chuyen', 'mbtk'], ['tra_the', 'mb']]) {
    const r = await shot({ kind, to_account, amount: 50000 }, { confirm: true });
    assert.deepEqual([r.status, r.missing, r.choices.toSorted()], ['ask', ['to_account'], ['mb', 'mbtk']]);
  }
  assert.match((await shot({ kind: 'chuyen', to_account: 'mb', amount: 50000 })).text, /MB \(trả nợ thẻ\) hay MB tài khoản/);
  assert.equal((await shot({ kind: 'chuyen', to_account: 'mbtk', amount: 50000, ref: 'AAA0000001' }, { picked: true })).status, 'saved');
  assert.equal((await shot({ kind: 'tra_the', to_account: 'mbtk', amount: 30000, ref: 'AAA0000009' }, { picked: true })).status, 'saved', 'AI đọc là trả thẻ nhưng người dùng chọn ví');
  assert.equal((await shot({ kind: 'chuyen', to_account: 'mb', amount: 70000, ref: 'AAA0000002' }, { picked: true })).status, 'saved');
  assert.equal((await shot({ kind: 'chuyen', account: 'mbtk', to_account: 'mb', amount: 20000 })).status, 'saved', 'từ MB tài khoản trả thẻ MB thì đã rõ');
  assert.equal((await shot({ kind: 'chi', account: 'mbtk', amount: 10000 })).status, 'saved');
  const d = await all(); assert.equal(d.moves.length, 2); assert.equal(d.items.filter(x => x.card === 'mb').length, 2);
  assert.equal((await money()).vcb, -150000);
});

/* ---------- Bot Telegram, với máy chủ Telegram giả ---------- */
const TOKEN = '123:bi-mat', JPG = Buffer.from([0xff, 0xd8, 1]);
async function telegram(mail, extra = {}) {
  const b = await book(mail), msgs = new Map(), logs = [], calls = []; let mid = 100, uid = 1;
  const api = {
    sendMessage: p => { const m = { ...p, message_id: ++mid }; msgs.set(mid, m); return m; },
    editMessageText: p => Object.assign(msgs.get(p.message_id), p), deleteMessage: p => msgs.delete(p.message_id),
    getFile: () => ({ file_path: 'photos/1.jpg' }), answerCallbackQuery: () => true, sendChatAction: () => true
  };
  const http = async (url, o) => {
    if (url.includes('/file/bot')) return new Response(JPG);
    const method = url.split('/').pop(), p = JSON.parse(o.body); calls.push([method, p]);
    return Response.json({ ok: true, result: api[method](p) });
  };
  const next = [], captions = [];
  const read = async (img, ctx) => { captions.push(ctx.caption); const r = next.shift(); if (r instanceof Error) throw r; if (!Array.isArray(r)) return r; return { transactions: r.map(x => ({ status: 'success', kind: 'chi', amount: 85000, date: '2027-01-15', time: null, account: 'vcb', to_account: null, name: 'Highlands', note: null, ref: null, ...x })) }; };
  const bot = createBot({ db, token: TOKEN, chat: '-100', users: ['7'], email: mail.toUpperCase(), intake: b.box, read, today: () => '2027-01-20', http, log: { log: x => logs.push(x), error: (...x) => logs.push(x.join(' ')) }, ...extra });
  const who = { from: { id: 7 }, chat: { id: -100 } }, last = () => [...msgs.values()].at(-1);
  const keys = (m = last()) => m.reply_markup.inline_keyboard.flat();
  return { ...b, bot, msgs, logs, calls, captions, last, keys, next,
    photo: (list, more = {}) => { next.push(list); return bot.handle({ update_id: uid++, message: { message_id: ++mid, ...who, photo: [{ file_id: 'nho' }, { file_id: 'to' }], ...more } }); },
    tap: (text, m = last(), more = {}) => { const k = keys(m).find(x => x.text === text); assert.ok(k, `có nút ${text}: ${keys(m).map(x => x.text)}`); assert.ok(Buffer.byteLength(k.callback_data) <= 64); return bot.handle({ callback_query: { id: 'c', from: { id: 7 }, message: { message_id: m.message_id, chat: { id: -100 } }, data: k.callback_data, ...more } }); },
    reply: text => bot.handle({ message: { message_id: ++mid, ...who, text, reply_to_message: { message_id: last().message_id } } }) };
}
test('bot: ghi, sửa từng phần, hoàn tác', async () => {
  const t = await telegram('tg1@a.vn');
  await t.photo([{ ref: 'FT0000001' }], { caption: 'cà phê' });
  const m = t.last(); assert.equal(m.text, 'Đã ghi Chi 85.000, Highlands, VCB, ngày 15/01/2027.'); assert.deepEqual(t.captions, ['cà phê']);
  await t.tap('Sửa', m); await t.tap('Số tiền', m); assert.ok(t.last().reply_markup.force_reply);
  await t.reply('chưa biết'); assert.ok(t.last().reply_markup.force_reply, 'không hiểu thì hỏi lại');
  await t.reply('90k'); assert.match(m.text, /90\.000/); assert.equal(t.last(), m, 'tin hỏi phụ được dọn');
  await t.tap('Sửa', m); await t.tap('Tài khoản', m); await t.tap('Momo trả sau', m); assert.match(m.text, /cộng vào nợ Momo trả sau/);
  assert.deepEqual(await t.money(), { vcb: 0, truoc: 0, sau: 90000, hsbc: 0 });
  await t.tap('Sửa', m); await t.tap('Ngày', m); await t.tap('Hôm qua', m); assert.match(m.text, /19\/01\/2027/);
  await t.tap('Sửa', m); await t.tap('Tên khoản', m); await t.reply('Cà phê sáng'); assert.match(m.text, /Cà phê sáng/);
  let d = await t.all(); assert.equal(d.items.length + d.moves.length, 1, 'sửa không tạo thêm khoản');
  await t.photo([{ ref: 'FT0000001', amount: 90000 }]); assert.match(t.last().text, /đã ghi rồi/, 'sửa xong vẫn nhận ra ảnh trùng');
  await t.tap('Hoàn tác', m); assert.match(m.text, /^Đã hoàn tác/); assert.equal(t.keys(m).length, 0);
  d = await t.all(); assert.equal(d.items.length + d.moves.length, 0);
});
test('bot: hỏi khi thiếu, bấm hai lần chỉ ghi một lần, bỏ qua', async () => {
  const t = await telegram('tg2@a.vn');
  await t.photo([{ account: null }]); const m = t.last(); assert.match(m.text, /Trả bằng tài khoản nào/);
  assert.equal((await t.all()).items.length, 0);
  const go = t.keys(m).find(k => k.text === 'VCB').callback_data, hit = () => t.bot.handle({ callback_query: { id: 'c', from: { id: 7 }, message: { message_id: m.message_id, chat: { id: -100 } }, data: go } });
  await Promise.all([hit(), hit()]); assert.equal((await t.all()).items.length, 1);
  await t.photo([{ amount: null, name: null }]); const n = t.last(); await t.tap('Nhập số tiền', n); await t.reply('1,2tr'); assert.match(n.text, /1\.200\.000/);
  await t.photo([{}]); assert.match(t.last().text, /đã có khoản Highlands/); await t.tap('Bỏ qua'); assert.match(t.last().text, /Đã bỏ qua/); assert.equal((await t.all()).items.length, 2);
  await t.photo([{}]); await t.tap('Vẫn ghi'); assert.equal((await t.all()).items.length, 3);
  await t.photo([{ status: 'failed' }]); assert.match(t.last().text, /không thành công/); await t.photo([]); assert.match(t.last().text, /Không thấy giao dịch/);
  await t.photo([{ amount: 1000, name: 'A' }, { amount: 2000, name: 'B' }]); assert.equal((await t.all()).items.length, 5);
});
test('bot: đổi thu thành nạp Momo; chuyển sang MB luôn hỏi; bỏ dở thì giữ khoản cũ', async () => {
  const t = await telegram('tg3@a.vn');
  await t.c('PUT', '/wallets/mb', { kind: 'credit', name: 'MB' }); await t.c('PUT', '/wallets/mbtk', { kind: 'cash', name: 'MB tài khoản' });
  await db.query("UPDATE wallets SET pair = CASE id WHEN 'mb' THEN 'mbtk' ELSE 'mb' END WHERE user_id = $1 AND id IN ('mb', 'mbtk')", [t.user]);
  await t.photo([{ kind: 'thu', account: 'truoc', amount: 1000000, name: null }]); const m = t.last();
  await t.tap('Sửa', m); await t.tap('Loại', m); await t.tap('Chuyển tiền', m); assert.match(m.text, /Tiền đi từ tài khoản nào/);
  assert.equal((await t.money()).truoc, 1000000, 'chưa trả lời thì khoản cũ còn nguyên');
  await t.tap('Giữ như cũ', m); assert.match(m.text, /^Đã ghi Thu 1\.000\.000/);
  await t.tap('Sửa', m); await t.tap('Loại', m); await t.tap('Chuyển tiền', m); await t.tap('VCB', m);
  let s = await t.money(); assert.deepEqual([s.vcb, s.truoc], [-1000000, 1000000]); assert.equal((await t.all()).items.length, 0);
  await t.photo([{ kind: 'chuyen', to_account: 'mb', amount: 50000 }]); const n = t.last();
  assert.deepEqual(t.keys(n).map(k => k.text).sort(), ['Bỏ qua', 'MB', 'MB tài khoản']);
  await t.tap('MB tài khoản', n); assert.match(n.text, /VCB sang MB tài khoản/);
  await t.tap('Sửa', n); await t.tap('Sang tài khoản', n); await t.tap('MB', n); assert.match(n.text, /trả MB từ VCB/);
  s = await t.all(); assert.equal(s.moves.length, 1); assert.equal(s.items.length, 1);
});
test('bot: khoản đã sửa hoặc xóa trong app thì không ghi đè', async () => {
  const t = await telegram('tg4@a.vn');
  await t.photo([{}]); const m = t.last(), id = (await t.all()).items[0].id; await t.c('PATCH', '/items/' + id, { note: 'của tôi' });
  await t.tap('Sửa', m); await t.tap('Tài khoản', m); await t.tap('Momo trả trước', m); assert.match(m.text, /đã được sửa trong app/);
  const x = (await t.all()).items; assert.deepEqual([x.length, x[0].note, x[0].wallet], [1, 'của tôi', 'vcb']);
  await t.photo([{ amount: 5000 }]); const n = t.last(); await t.c('DELETE', '/items/' + (await t.all()).items.find(i => i.amount === '5.000').id);
  await t.tap('Sửa', n); await t.tap('Loại', n); await t.tap('Thu', n); assert.match(n.text, /không còn trong sổ/); assert.equal((await t.all()).items.length, 1);
});
test('bot: người lạ, nhóm lạ bị bỏ qua; lỗi báo rõ và không lộ mã bot', async () => {
  const t = await telegram('tg5@a.vn'), before = t.calls.length;
  await t.photo([{}], { from: { id: 8 } }); await t.photo([{}], { chat: { id: -200 } }); t.next.length = 0;
  assert.equal(t.calls.length, before); assert.equal(t.captions.length, 0);
  await t.photo([{}]); await t.tap('Hoàn tác', t.last(), { from: { id: 8 } }); assert.equal((await t.all()).items.length, 1);
  await t.photo(Object.assign(new Error('x ' + TOKEN), { status: 500 })); assert.match(t.last().text, /chưa ghi gì/);
  assert.ok(t.logs.length && !t.logs.join().includes(TOKEN));
  await t.photo(Object.assign(new Error('Ảnh quá lớn.'), { say: true })); assert.equal(t.last().text, 'Ảnh quá lớn.');
  const s = await telegram('tg6@a.vn', { chat: '' }); await s.photo([{}]); assert.equal(s.msgs.size, 0);
  await s.bot.handle({ message: { from: { id: 7 }, chat: { id: -100 }, text: '/id@bot' } }); assert.match(s.last().text, /-100[\s\S]*7/);
});
test('bot: vòng nhận tin đi tiếp sau lỗi, dừng khi mã sai', async () => {
  const seen = [], replies = [{ ok: true, result: [{ update_id: 5 }, { update_id: 6 }] }, null, { ok: false, error_code: 429, parameters: { retry_after: 1 }, description: 'x' }, { ok: true, result: [] }, { ok: false, error_code: 401, description: 'Unauthorized' }];
  const bot = createBot({ db, token: TOKEN, log: { log() {}, error() {} }, wait: async () => {}, http: async (u, o) => { seen.push(JSON.parse(o.body).offset); const r = replies.shift(); if (!r) throw new Error('mất mạng'); return Response.json(r); } });
  await bot.start(); assert.deepEqual(seen, [0, 7, 7, 7, 7]);
});
test('đọc ngày người dùng gõ', () => {
  const d = t => readDate(t, '2027-01-20');
  assert.deepEqual(['hôm nay', 'Hôm qua', '15/1', '31/12', '31/12/2026', '30-02', 'abc'].map(d), ['2027-01-20', '2027-01-19', '2027-01-15', '2026-12-31', '2026-12-31', null, null]);
});

/* ---------- DeepSeek dự phòng ---------- */
const DRAFT = { status: 'success', kind: 'chi', amount: 85000, date: '2027-01-15', time: null, account: 'vcb', to_account: null, name: 'Highlands', note: null, ref: null };
test('dự phòng: Claude đọc trước, chỉ gọi DeepSeek khi Claude hỏng', async () => {
  const ctx = { accounts: [{ id: 'vcb', name: 'VCB', kind: 'cash' }], today: '2027-01-20' }, quiet = { error() {} };
  const err = (status, m = 'x') => Object.assign(new Error(m), { status }); let fail = null, spare = 0;
  const read = withBackup(async () => { if (fail) throw fail; return { transactions: [1] }; }, async () => { spare++; return { transactions: [2] }; }, quiet);
  assert.deepEqual(await read(JPG, ctx), { transactions: [1] }); assert.equal(spare, 0);
  for (const [e, why] of [[err(400, 'Your credit balance is too low to access the API'), /hết tiền/], [err(402), /hết tiền/], [err(400, 'You have reached your specified API usage limits.'), /hết tiền/], [err(401), /khóa/], [err(429), /quá tải/], [err(529), /quá tải/], [err(500), /đang lỗi/], [new Error('Connection error.'), /đang lỗi/], [Object.assign(new Error('a'), { say: true }), /chưa đọc được/]]) {
    fail = e; const r = await read(JPG, ctx); assert.deepEqual(r.transactions, [2]); assert.match(r.instead, why); assert.equal(r.instead, trouble(e));
  }
  const n = spare; await assert.rejects(withBackup(createReader({}), read, quiet)(Buffer.from('<svg>'), ctx), /không phải ảnh/); assert.equal(spare, n, 'file hỏng thì không gửi đi đâu');
  await assert.rejects(withBackup(async () => { throw err(402, 'gốc'); }, async () => { throw err(500); }, quiet)(JPG, ctx), /gốc/);
});
test('dự phòng: đọc câu trả lời của DeepSeek', async () => {
  const sent = [], replies = [], http = async (u, o) => { sent.push([u, JSON.parse(o.body), o.headers.authorization]); return replies.shift(); };
  const ok = (content, finish_reason = 'stop') => Response.json({ choices: [{ finish_reason, message: { content } }], usage: { prompt_tokens: 9, completion_tokens: 3 } });
  const read = createReader(createDeepseek('k', { http }), { model: 'deepseek-flash' }), go = () => read(JPG, { accounts: [{ id: 'vcb', name: 'VCB', kind: 'cash' }], today: '2027-01-20' });
  replies.push(ok('   '), ok(JSON.stringify({ transactions: [DRAFT] })));
  assert.deepEqual(await go(), { transactions: [DRAFT], usage: { input_tokens: 9, output_tokens: 3 } }, 'trả trống thì gửi lại một lần');
  const [u, b, auth] = sent[0]; assert.equal(auth, 'Bearer k'); assert.match(u, /^https:\/\/api\.deepseek\.com\//); assert.deepEqual(b.thinking, { type: 'disabled' }); assert.match(b.messages[1].content[0].image_url.url, /^data:image\/jpeg;base64,/); assert.match(b.messages[0].content, /"to_account"/);
  for (const bad of ['{"transactions":[null]}', '{"transactions":[{"name":{}}]}', '{"transactions":{}}']) { replies.push(ok(bad), ok(bad)); await assert.rejects(go(), e => e.say); }
  replies.push(ok('{', 'length')); await assert.rejects(go(), e => e.say);
  replies.push(Response.json({ error: { message: 'Insufficient Balance' } }, { status: 402 })); await assert.rejects(go(), e => e.status === 402);
});
test('dự phòng: bot cho xem lại, sửa được, bấm Ghi mới ghi', async () => {
  const t = await telegram('tg7@a.vn'), by = (x = {}) => t.photo({ transactions: [{ ...DRAFT, ...x }], instead: 'đã hết tiền hoặc chạm hạn mức' });
  const count = async () => { const d = await t.all(); return d.items.length + d.moves.length; };
  await t.c('PUT', '/wallets/vcb2', { kind: 'cash', name: 'VCB2' });
  await by({ kind: 'chuyen', account: 'vcb2', to_account: 'vcb', name: null }); const m = t.last();
  assert.match(m.text, /Claude đã hết tiền[\s\S]*DeepSeek đọc thay[\s\S]*chuyển tiền 85\.000, VCB2 sang VCB, ngày 15\/01\/2027/); assert.deepEqual(t.keys(m).map(k => k.text), ['Ghi', 'Sửa', 'Bỏ qua']); assert.equal(await count(), 0);
  await t.tap('Sửa', m); await t.tap('Quay lại', m); await t.tap('Sửa', m); await t.tap('Từ tài khoản', m); await t.tap('VCB', m); await t.tap('VCB2', m);
  assert.match(m.text, /VCB sang VCB2/); assert.equal(await count(), 0, 'sửa xong vẫn chờ bấm Ghi');
  await t.tap('Ghi', m); assert.match(m.text, /^Đã ghi chuyển tiền/); assert.equal(await count(), 1);
  await t.tap('Sửa', m); await t.tap('Ngày', m); await t.tap('Hôm nay', m); assert.match(m.text, /^Đã ghi[\s\S]*20\/01/, 'đã xem lại rồi thì sửa không hỏi nữa');
  await by(); await t.tap('Sửa'); const n = [...t.msgs.values()].at(-1); await t.tap('Số tiền', n); await t.reply('90k'); assert.match(n.text, /90\.000/); await t.tap('Ghi', n); assert.equal(await count(), 2);
  await by({ amount: 90000, name: 'Khác' }); await t.tap('Vẫn ghi'); assert.match(t.last().text, /Kiểm tra trước khi ghi/, 'trả lời câu trùng rồi vẫn phải xem lại'); await t.tap('Bỏ qua'); assert.equal(await count(), 2);
  await t.photo(Object.assign(new Error('credit balance is too low'), { status: 400 })); assert.match(t.last().text, /chưa ghi gì: Claude đã hết tiền/);
});

/* ---------- Ghi từ ảnh trong app ---------- */
test('trong app: đọc rõ thì ghi, chưa rõ thì trả bản nháp để điền form, sửa và hoàn tác', async () => {
  const { c, all, user } = await book('app1@a.vn'), day = new Date(Date.now() - 864e5).toISOString().slice(0, 10), D = { ...DRAFT, date: day };
  let next, ctx; reading = async (img, x) => { ctx = x; assert.ok(Buffer.isBuffer(img) && img[0] === 0xff); if (next instanceof Error) throw next; return next; };
  const count = async () => { const d = await all(); return d.items.length + d.moves.length; };
  assert.equal((await all()).photo, true);
  next = { transactions: [{ ...D, ref: 'APP0000001' }, { ...D, account: null, amount: 7000 }] };
  let r = await c.photo(); assert.equal(r.status, 200); assert.deepEqual(r.body.list.map(x => x.result.status), ['saved', 'ask']); assert.equal(ctx.accounts.length, 4);
  const [a, b] = r.body.list; assert.equal(viaAI(a.result.id), 'Ghi từ ảnh trong app'); assert.ok(a.result.id.length <= 40); assert.equal(await count(), 1);
  const save = x => c('POST', '/photo/save', x);
  r = await save({ draft: { ...b.draft, account: 'sau' }, confirm: false, picked: false }); assert.equal(r.body.status, 'saved'); assert.equal(await count(), 2);
  r = await save({ old: r.body.id, draft: { ...b.draft, account: 'vcb', amount: 8000 } }); assert.equal(r.body.status, 'saved'); assert.equal(await count(), 2, 'sửa không thêm khoản');
  assert.equal((await c.photo()).body.list[0].result.status, 'duplicate');
  next = { transactions: [{ ...D, amount: 61000 }], instead: 'đã hết tiền hoặc chạm hạn mức' }; r = await c.photo();
  assert.equal(r.body.list[0].result.check, true); assert.match(r.body.list[0].result.text, /DeepSeek/); assert.equal(await count(), 2, 'DeepSeek đọc thì chưa ghi');
  assert.equal((await save({ draft: { ...r.body.list[0].draft, amount: 9000 } })).body.status, 'saved');
  assert.equal((await c('POST', '/photo/undo', { id: a.result.id })).body.done, true); assert.equal(await count(), 2);
  await c('PUT', '/items/tay', { ...item, month: day.slice(0, 7) }); assert.equal((await c('POST', '/photo/undo', { id: 'tay' })).body.done, false, 'không xóa khoản nhập tay');
  for (const bad of [{}, { draft: 'x' }, { draft: D, old: '../x' }]) assert.equal((await save(bad)).status, 400);
  assert.equal((await save({ draft: { ...D, amount: '1; DROP', name: {} } })).body.status, 'ask');
  next = Object.assign(new Error('bí mật'), { status: 401 }); r = await c.photo(); assert.equal(r.status, 422, 'lỗi khóa API không được hiểu là hết phiên'); assert.match(r.body.error, /từ chối khóa/); assert.doesNotMatch(r.body.error, /bí mật/);
});
test('trong app: chỉ người đăng nhập đủ 2 lớp gửi được, có giới hạn, không đụng sổ người khác', async () => {
  let n = 0; reading = async () => { n++; return { transactions: [{ ...DRAFT, date: new Date().toISOString().slice(0, 10) }] }; };
  assert.equal((await client().photo()).status, 401);
  const half = client(); await half('POST', '/login', { email: 'app1@a.vn', password: PW }); assert.equal((await half.photo()).status, 401);
  for (const u of ['/photo/save', '/photo/undo']) assert.equal((await half('POST', u, { id: 'x' })).status, 401);
  const { c } = await signUp('app2@a.vn'); assert.equal((await c.photo()).status, 400, 'chưa có ví thì không gọi AI');
  await c('PUT', '/wallets/vcb', { kind: 'cash', name: 'VCB' });
  assert.equal((await c.photo(undefined, 'image/jpeg', 'https://xau.vn')).status, 403); assert.equal((await c.photo('x', 'text/plain')).status, 400);
  assert.equal((await c.photo(Buffer.alloc(9e6))).status, 413); assert.equal(n, 0);
  const id = (await c.photo()).body.list[0].result.id; assert.ok(id); assert.equal(n, 1);
  const { c: d } = await signUp('app3@a.vn'); assert.equal((await d('POST', '/photo/undo', { id })).body.done, false); assert.equal((await d('POST', '/photo/save', { old: id, draft: DRAFT })).body.status, 'gone');
  assert.equal((await c('GET', '/items')).body.length, 1);
  await db.query("UPDATE attempts SET count = 100 WHERE key LIKE 'photo:%'"); assert.equal((await c.photo()).status, 429); assert.equal(n, 1);
});
test('trong app: cột nguồn cũ được mở rộng, chạy schema lại nhiều lần không hỏng', async () => {
  const sql = await readFile(new URL('../server/schema.sql', import.meta.url), 'utf8');
  await db.exec("DELETE FROM intake WHERE source = 'app'; ALTER TABLE intake DROP CONSTRAINT intake_source_check; ALTER TABLE intake ADD CONSTRAINT intake_source_check CHECK (source = ANY (ARRAY['telegram', 'claude']))");
  await db.exec(sql); await db.exec(sql);
  assert.match((await db.query("SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'intake_source_check'")).rows[0].d, /app/);
});

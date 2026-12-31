import express from 'express';
import QRCode from 'qrcode';
import { fileURLToPath } from 'node:url';
import { generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse } from '@simplewebauthn/server';
import * as C from './crypto.js';
import { calc } from '../public/calc.js';
import { createIntake, todayVN } from './intake.js';
import { trouble } from './reader.js';

const path = p => fileURLToPath(new URL(p, import.meta.url));
class Fail extends Error { constructor(status, message) { super(message); this.status = status; } }
const bad = m => new Fail(400, m);

/** db: đối tượng có query(sql, params) -> {rows}. cfg: {origin, appKey, signupCode, trustProxy, read, intake}; read đọc ảnh, không có thì app ẩn nút ảnh */
export function createApp(db, cfg) {
  const q = async (sql, ...params) => (await db.query(sql, params)).rows;
  const one = async (...a) => (await q(...a))[0];
  const secure = cfg.origin.startsWith('https:'), rpID = new URL(cfg.origin).hostname;
  const SID = secure ? '__Host-sid' : 'sid', CID = secure ? '__Host-cid' : 'cid';
  const cookie = { httpOnly: true, secure, sameSite: 'strict', path: '/' };
  const dummy = C.hashPassword(C.token()); // để email không tồn tại cũng tốn thời gian như thật

  const intake = cfg.intake ?? createIntake(db);
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', cfg.trustProxy ?? 0);
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
      ...(secure && { 'Strict-Transport-Security': 'max-age=31536000' })
    });
    next();
  });
  app.get('/healthz', async (req, res) => { await q('SELECT 1'); res.send('ok'); });

  const api = express.Router();
  app.use('/api', api);
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    // Chống CSRF: mọi yêu cầu ghi phải đến từ chính trang này
    if (req.method !== 'GET' && req.headers.origin !== cfg.origin) throw new Fail(403, 'Yêu cầu không đến từ trang này.');
    next();
  });
  api.use(express.json({ limit: '64kb' }));
  api.use((req, res, next) => { req.body ??= {}; next(); });

  const readCookie = (req, name) => (req.headers.cookie ?? '').split(/;\s*/).find(c => c.startsWith(name + '='))?.slice(name.length + 1);
  api.use(async (req, res, next) => {
    const t = readCookie(req, SID);
    if (t) {
      req.sid = C.sha(t);
      req.user = await one(`SELECT u.*, s.stage FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = $1 AND s.expires_at > now()`, req.sid);
    }
    next();
  });
  const need = (...stages) => (req, res, next) => {
    if (!stages.includes(req.user?.stage)) throw new Fail(401, 'Phiên đăng nhập đã hết. Hãy đăng nhập lại.');
    next();
  };

  async function login(req, res, userId, stage) {
    if (req.sid) await q('DELETE FROM sessions WHERE token_hash = $1', req.sid); // luôn đổi mã phiên khi đổi quyền
    const t = C.token(), mins = stage === 'full' ? 14 * 24 * 60 : 10;
    await q(`INSERT INTO sessions (token_hash, user_id, stage, expires_at) VALUES ($1, $2, $3, now() + $4 * interval '1 minute')`, C.sha(t), userId, stage, mins);
    res.cookie(SID, t, { ...cookie, maxAge: mins * 60000 });
    return C.sha(t);
  }
  // Đếm cả lần này; quá số lần trong khoảng thời gian thì chặn
  async function limit(key, max, mins = 15, message = 'Thử sai quá nhiều lần. Hãy đợi 15 phút rồi thử lại.') {
    const { count } = await one(`INSERT INTO attempts VALUES ($1, 1, now() + $2 * interval '1 minute')
      ON CONFLICT (key) DO UPDATE SET
        count = CASE WHEN attempts.reset_at < now() THEN 1 ELSE attempts.count + 1 END,
        reset_at = CASE WHEN attempts.reset_at < now() THEN excluded.reset_at ELSE attempts.reset_at END
      RETURNING count`, key, mins);
    if (count > max) throw new Fail(429, message);
  }
  const unlimit = key => q('DELETE FROM attempts WHERE key = $1', key);
  const text = (v, max = 200) => { if (typeof v !== 'string' || !v || v.length > max) throw bad('Thiếu thông tin hoặc thông tin quá dài.'); return v; };
  const email = v => { const e = text(v).trim().toLowerCase(); if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw bad('Email chưa đúng.'); return e; };
  const newPassword = v => { if (text(v).length < 12) throw bad('Mật khẩu cần ít nhất 12 ký tự.'); return v; };
  async function reauth(req) {
    await limit('pw:' + req.user.email, 10);
    if (!await C.checkPassword(text(req.body.password), req.user.password)) throw new Fail(403, 'Mật khẩu hiện tại chưa đúng.');
    await unlimit('pw:' + req.user.email);
  }
  const me = u => ({ id: u.id, email: u.email, stage: u.stage });

  /* ---------- Tài khoản và mật khẩu ---------- */
  api.get('/me', (req, res) => res.json(req.user ? me(req.user) : { stage: null }));

  api.post('/register', async (req, res) => {
    await limit('reg:' + req.ip, 10);
    if (!C.same(text(req.body.code), cfg.signupCode)) throw new Fail(403, 'Mã mời chưa đúng.');
    const mail = email(req.body.email), hash = await C.hashPassword(newPassword(req.body.password));
    const u = await one('INSERT INTO users (email, password) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING id', mail, hash);
    if (!u) throw new Fail(409, 'Email này đã có tài khoản.');
    await login(req, res, u.id, 'setup');
    res.json({ stage: 'setup' });
  });

  api.post('/login', async (req, res) => {
    const mail = email(req.body.email), pw = text(req.body.password);
    await limit('ip:' + req.ip, 50);
    await limit('pw:' + mail, 10);
    const u = await one('SELECT id, password, totp FROM users WHERE email = $1', mail);
    const ok = await C.checkPassword(pw, u?.password ?? await dummy);
    if (!u || !ok) throw new Fail(401, 'Email hoặc mật khẩu chưa đúng.');
    await unlimit('pw:' + mail);
    const stage = u.totp ? 'mfa' : 'setup'; // chưa bật 2 lớp thì phải bật mới vào được
    await login(req, res, u.id, stage);
    res.json({ stage });
  });

  api.post('/logout', async (req, res) => {
    if (req.sid) await q('DELETE FROM sessions WHERE token_hash = $1', req.sid);
    res.clearCookie(SID, cookie).json({});
  });

  api.post('/password', need('full'), async (req, res) => {
    await reauth(req);
    await q('UPDATE users SET password = $2 WHERE id = $1', req.user.id, await C.hashPassword(newPassword(req.body.next)));
    await q('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', req.user.id, req.sid);
    res.json({});
  });
  api.post('/logout-others', need('full'), async (req, res) => {
    await q('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', req.user.id, req.sid);
    res.json({});
  });

  /* ---------- Xác thực 2 lớp ---------- */
  api.post('/mfa', need('mfa'), async (req, res) => {
    const u = req.user, code = text(req.body.code, 40).trim();
    await limit('mfa:' + u.id, 8);
    let ok;
    if (/^\d{3}\s?\d{3}$/.test(code)) {
      const step = C.matchTotp(C.open(u.totp, cfg.appKey, u.id), code.replace(/\s/, ''));
      ok = step !== null && await one('UPDATE users SET totp_last = $2 WHERE id = $1 AND totp_last < $2 RETURNING id', u.id, step);
    } else {
      ok = await one('UPDATE users SET recovery = array_remove(recovery, $2) WHERE id = $1 AND $2 = ANY(recovery) RETURNING id', u.id, C.sha(C.cleanRecovery(code)));
    }
    if (!ok) throw new Fail(403, 'Mã chưa đúng hoặc đã dùng rồi.');
    await unlimit('mfa:' + u.id);
    await login(req, res, u.id, 'full');
    res.json({ stage: 'full' });
  });

  api.post('/totp/start', need('setup', 'full'), async (req, res) => {
    const u = req.user;
    if (u.stage === 'full') await reauth(req);
    else if (u.totp) throw new Fail(401, 'Tài khoản đã bật 2 lớp. Hãy đăng nhập lại.');
    const secret = C.newTotp();
    await q('UPDATE users SET totp_next = $2 WHERE id = $1', u.id, C.seal(secret, cfg.appKey, u.id));
    const uri = `otpauth://totp/${encodeURIComponent('Sổ thu chi:' + u.email)}?secret=${secret}&issuer=${encodeURIComponent('Sổ thu chi')}`;
    res.json({ secret, qr: await QRCode.toDataURL(uri, { margin: 1, width: 220 }) });
  });

  api.post('/totp/confirm', need('setup', 'full'), async (req, res) => {
    const u = req.user;
    if (!u.totp_next || (u.stage === 'setup' && u.totp)) throw bad('Hãy bắt đầu lại bước cài đặt.');
    await limit('mfa:' + u.id, 8);
    const step = C.matchTotp(C.open(u.totp_next, cfg.appKey, u.id), text(req.body.code, 10).replace(/\s/g, ''));
    if (step === null) throw new Fail(403, 'Mã chưa đúng. Kiểm tra giờ trên điện thoại rồi thử mã mới.');
    const codes = C.newRecovery();
    const done = await one(`UPDATE users SET totp = totp_next, totp_next = NULL, totp_last = $2, recovery = $3
      WHERE id = $1 AND totp_next = $4 AND ($5 OR totp IS NULL) RETURNING id`, u.id, step, codes.map(C.sha), u.totp_next, u.stage === 'full');
    if (!done) throw bad('Hãy bắt đầu lại bước cài đặt.');
    await unlimit('mfa:' + u.id);
    const sid = await login(req, res, u.id, 'full');
    await q('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', u.id, sid);
    res.json({ stage: 'full', recovery: codes });
  });

  api.post('/recovery', need('full'), async (req, res) => {
    await reauth(req);
    const codes = C.newRecovery();
    await q('UPDATE users SET recovery = $2 WHERE id = $1', req.user.id, codes.map(C.sha));
    res.json({ recovery: codes });
  });

  /* ---------- Vân tay, khuôn mặt (passkey). Bắt buộc xác minh sinh trắc học hoặc PIN của máy,
     nên một lần chạm đã đủ hai lớp: thiết bị và người dùng. ---------- */
  const putChallenge = (key, ch) => q(`INSERT INTO challenges VALUES ($1, $2, now() + interval '5 minutes')
    ON CONFLICT (key) DO UPDATE SET challenge = excluded.challenge, expires_at = excluded.expires_at`, key, ch);
  const takeChallenge = async key => {
    const c = await one('DELETE FROM challenges WHERE key = $1 RETURNING challenge, expires_at > now() AS fresh', key);
    if (!c?.fresh) throw bad('Đã quá thời gian. Hãy thử lại.');
    return c.challenge;
  };

  api.get('/passkeys', need('full'), async (req, res) =>
    res.json({ passkeys: await q('SELECT id, name, created_at, used_at FROM passkeys WHERE user_id = $1 ORDER BY created_at', req.user.id),
      recoveryLeft: req.user.recovery.length }));

  api.post('/passkeys/start', need('full'), async (req, res) => {
    await reauth(req);
    const mine = await q('SELECT id, transports FROM passkeys WHERE user_id = $1', req.user.id);
    const options = await generateRegistrationOptions({
      rpName: 'Sổ thu chi', rpID, userName: req.user.email, userID: new TextEncoder().encode(req.user.id),
      attestationType: 'none', excludeCredentials: mine,
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' }
    });
    await putChallenge('reg:' + req.sid, options.challenge);
    res.json(options);
  });
  api.post('/passkeys/finish', need('full'), async (req, res) => {
    const expectedChallenge = await takeChallenge('reg:' + req.sid);
    let v;
    try { v = await verifyRegistrationResponse({ response: req.body.response, expectedChallenge, expectedOrigin: cfg.origin, expectedRPID: rpID, requireUserVerification: true }); }
    catch { throw bad('Không xác minh được thiết bị này.'); }
    if (!v.verified) throw bad('Không xác minh được thiết bị này.');
    const c = v.registrationInfo.credential;
    const ok = await one('INSERT INTO passkeys (id, user_id, public_key, counter, transports, name) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING RETURNING id',
      c.id, req.user.id, Buffer.from(c.publicKey).toString('base64url'), c.counter, c.transports ?? [], text(req.body.name, 60));
    if (!ok) throw new Fail(409, 'Thiết bị này đã được thêm.');
    res.json({});
  });
  api.post('/passkeys/remove', need('full'), async (req, res) => {
    await reauth(req);
    await q('DELETE FROM passkeys WHERE id = $1 AND user_id = $2', text(req.body.id, 1400), req.user.id);
    res.json({});
  });

  api.post('/passkey-login/start', async (req, res) => {
    await limit('ip:' + req.ip, 50);
    const options = await generateAuthenticationOptions({ rpID, userVerification: 'required' });
    const id = C.token();
    await putChallenge('auth:' + C.sha(id), options.challenge);
    res.cookie(CID, id, { ...cookie, maxAge: 5 * 60000 }).json(options);
  });
  api.post('/passkey-login/finish', async (req, res) => {
    const id = readCookie(req, CID);
    if (!id) throw bad('Đã quá thời gian. Hãy thử lại.');
    const expectedChallenge = await takeChallenge('auth:' + C.sha(id));
    const r = req.body.response;
    const key = await one('SELECT * FROM passkeys WHERE id = $1', text(r?.id, 1400));
    if (!key) throw new Fail(401, 'Thiết bị này chưa được thêm vào tài khoản nào.');
    let v;
    try {
      v = await verifyAuthenticationResponse({ response: r, expectedChallenge, expectedOrigin: cfg.origin, expectedRPID: rpID, requireUserVerification: true,
        credential: { id: key.id, publicKey: new Uint8Array(Buffer.from(key.public_key, 'base64url')), counter: Number(key.counter), transports: key.transports } });
    } catch {}
    if (!v?.verified) throw new Fail(401, 'Không xác minh được vân tay hoặc khuôn mặt.');
    await q('UPDATE passkeys SET counter = $2, used_at = now() WHERE id = $1', key.id, v.authenticationInfo.newCounter);
    await login(req, res, key.user_id, 'full');
    res.clearCookie(CID, cookie).json({ stage: 'full' });
  });

  /* ---------- Khoản thu chi, ví và giao dịch: cùng một cách đọc ghi ---------- */
  const str = max => v => typeof v === 'string' && v.length <= max;
  const like = re => v => typeof v === 'string' && re.test(v);
  const opt = f => v => v === null || f(v);
  const bool = v => typeof v === 'boolean', day = v => Number.isInteger(v) && v >= 1 && v <= 31;
  const MONTH = like(/^\d{4}-(0[1-9]|1[0-2])$/), DATE = like(/^\d{4}-\d\d-\d\d$/), ID = like(/^[\w-]{1,40}$/);
  const TABLES = {
    items: {
      must: ['month', 'type'], base: { name: '', amount: '', value: 0, note: '', fixed: false, paid: null, pos: 0, wallet: null, card: null },
      fields: { month: MONTH, type: v => ['chi', 'duchi', 'thu', 'duthu'].includes(v), name: str(200), amount: str(200), note: str(1000),
        fixed: bool, paid: opt(DATE), pos: Number.isFinite, wallet: opt(ID), card: opt(ID) }
    },
    wallets: {
      must: ['kind'], base: { name: '', amount: '', value: 0, close_day: null, due_day: null, hidden: false, pos: 0 },
      fields: { kind: v => ['cash', 'credit'].includes(v), name: str(60), amount: str(200), close_day: opt(day), due_day: opt(day), hidden: bool, pos: Number.isFinite }
    },
    moves: {
      must: ['kind', 'date', 'wallet'], base: { to_wallet: null, name: '', note: '', amount: '', value: 0, due: null },
      fields: { kind: v => ['mua', 'lech', 'chuyen'].includes(v), date: DATE, wallet: ID, to_wallet: opt(ID), name: str(200), note: str(1000), amount: str(200), due: opt(MONTH) }
    }
  };
  const itemId = req => { if (!ID(req.params.id)) throw bad('Mã khoản chưa hợp lệ.'); return req.params.id; };
  const list = (t, user) => q(`SELECT id, ${Object.keys(TABLES[t].fields)} FROM ${t} WHERE user_id = $1`, user);

  api.get('/all', need('full'), async (req, res) => {
    const names = Object.keys(TABLES), got = await Promise.all(names.map(t => list(t, req.user.id)));
    res.json({ ...Object.fromEntries(names.map((t, i) => [t, got[i]])), photo: !!cfg.read });
  });
  for (const [t, { must, base, fields }] of Object.entries(TABLES)) {
    const read = body => {
      const out = {};
      for (const k in fields) if (body[k] !== undefined) { if (!fields[k](body[k])) throw bad('Dữ liệu chưa hợp lệ: ' + k); out[k] = body[k]; }
      if ('amount' in out) out.value = calc(out.amount) ?? 0;
      return out;
    };
    api.get('/' + t, need('full'), async (req, res) => res.json(await list(t, req.user.id)));
    api.put(`/${t}/:id`, need('full'), async (req, res) => {
      const f = { ...base, ...read(req.body) };
      if (must.some(k => !f[k])) throw bad('Thiếu thông tin: ' + must.join(', '));
      const k = Object.keys(f);
      await q(`INSERT INTO ${t} (user_id, id, ${k}) VALUES ($1, $2, ${k.map((_, i) => '$' + (i + 3))})
        ON CONFLICT (user_id, id) DO UPDATE SET updated_at = now(), ${k.map(c => `${c} = excluded.${c}`)}`, req.user.id, itemId(req), ...Object.values(f));
      res.json({});
    });
    api.patch(`/${t}/:id`, need('full'), async (req, res) => {
      const f = read(req.body), k = Object.keys(f);
      if (!k.length) throw bad('Không có gì để lưu.');
      const ok = await one(`UPDATE ${t} SET updated_at = now(), ${k.map((c, i) => `${c} = $${i + 3}`)} WHERE user_id = $1 AND id = $2 RETURNING id`, req.user.id, itemId(req), ...Object.values(f));
      if (!ok) throw new Fail(404, 'Khoản này không còn.');
      res.json({});
    });
    api.delete(`/${t}/:id`, need('full'), async (req, res) => {
      await q(`DELETE FROM ${t} WHERE user_id = $1 AND id = $2`, req.user.id, itemId(req));
      res.json({});
    });
  }

  /* ---------- Ghi từ ảnh. Ảnh chỉ nằm trong bộ nhớ lúc đọc, không lưu lại ---------- */
  api.post('/photo', need('full'), express.raw({ type: 'image/*', limit: '8mb' }), async (req, res) => {
    if (!cfg.read) throw new Fail(404, 'Máy chủ chưa có khóa để đọc ảnh.');
    if (!Buffer.isBuffer(req.body)) throw bad('Chưa nhận được ảnh.');
    const accounts = await intake.accounts(req.user.id);
    if (!accounts.length) throw bad('Thêm ví hoặc thẻ trước rồi mới ghi từ ảnh được.');
    await limit('photo:' + req.user.id, 100, 24 * 60, 'Hôm nay đã đọc 100 ảnh. Hãy nhập tay, hoặc thử lại ngày mai.');
    let got, timer;
    try { // trả lời trước khi Cloudflare tự ngắt ở giây 100, để không báo lỗi mà lại vẫn ghi
      got = await Promise.race([cfg.read(req.body, { accounts, today: todayVN() }), new Promise((_, no) => timer = setTimeout(() => no(Object.assign(new Error('Đọc ảnh quá lâu nên đã dừng, chưa ghi gì. Hãy thử lại.'), { say: true })), 80000))]);
    } catch (e) {
      if (!e.say) console.error('Đọc ảnh:', e.status ?? '', e.message);
      throw new Fail(422, e.say ? e.message : `Chưa đọc được ảnh, chưa ghi gì: Claude ${trouble(e)}. Hãy thử lại sau, hoặc nhập tay.`);
    } finally { clearTimeout(timer); }
    if (res.destroyed) return; // người dùng đã rời đi: không ghi khi họ không thấy kết quả
    const list = [];
    for (const d of got.transactions.slice(0, 20)) {
      const draft = { ...d, ...(got.instead && { check: `Claude ${got.instead} nên DeepSeek đọc thay.` }) };
      list.push({ draft: d, result: await intake.record(req.user.id, draft, 'app') });
    }
    res.json({ list, more: Math.max(0, got.transactions.length - 20) });
  });
  const DRAFT = ['status', 'kind', 'amount', 'date', 'time', 'account', 'to_account', 'name', 'note', 'ref'];
  api.post('/photo/save', need('full'), async (req, res) => {
    const { draft: d, confirm, picked, old } = req.body;
    if (!d || typeof d !== 'object' || (old !== undefined && !ID(old))) throw bad('Dữ liệu chưa hợp lệ.');
    const draft = Object.fromEntries(DRAFT.map(k => [k, d[k] ?? null])), opt = { confirm: confirm === true, picked: picked === true };
    res.json(old ? await intake.replace(req.user.id, old, draft, 'app', opt) : await intake.record(req.user.id, draft, 'app', opt));
  });
  api.post('/photo/undo', need('full'), async (req, res) => {
    if (!ID(req.body.id)) throw bad('Mã khoản chưa hợp lệ.');
    res.json({ done: await intake.undo(req.user.id, req.body.id) });
  });
  api.use(() => { throw new Fail(404, 'Không có địa chỉ này.'); });

  /* ---------- Trang tĩnh ---------- */
  const pkg = name => path('../node_modules/' + name);
  app.use('/fonts', express.static(pkg('@fontsource/ibm-plex-sans'), { maxAge: '30d' }));
  app.use('/webauthn', express.static(pkg('@simplewebauthn/browser'), { maxAge: '1d' }));
  app.use(express.static(path('../public'), { cacheControl: false, setHeaders: r => r.set('Cache-Control', 'no-cache') }));

  app.use((err, req, res, next) => {
    const status = err.status ?? 500;
    if (status >= 500) console.error(err);
    if (res.headersSent) return next(err);
    res.status(status).json({ error: err instanceof Fail ? err.message : status < 500 ? 'Yêu cầu chưa hợp lệ.' : 'Máy chủ gặp lỗi. Hãy thử lại.' });
  });
  return app;
}

export const sweep = async db => {
  await db.query("DELETE FROM telegram_drafts WHERE updated_at < now() - interval '60 days'");
  for (const [t, c] of [['sessions', 'expires_at'], ['challenges', 'expires_at'], ['attempts', 'reset_at']]) await db.query(`DELETE FROM ${t} WHERE ${c} < now()`);
};

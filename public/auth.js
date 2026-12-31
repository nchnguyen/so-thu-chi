import { startRegistration, startAuthentication, browserSupportsWebAuthn } from '/webauthn/esm/index.js';
import { call, whenExpired } from './api.js';

const $ = id => document.getElementById(id);
const el = (tag, cls = '', text) => { const e = document.createElement(tag); e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const button = (cls, text, fn) => { const b = el('button', cls, text); b.type = 'button'; b.onclick = fn; return b; };
let again = () => {}, user = null, entered = null;
export const onAgain = fn => again = fn;

// Dựng một biểu mẫu: fields [{name,label,...thuộc tính input}], submit nhận giá trị các ô
function form(box, { title, text, fields = [], action, submit, before = [], after = [] }) {
  const f = el('form', 'form'), err = el('p', 'err'), go = el('button', 'solid', action), inputs = {};
  err.setAttribute('role', 'alert'); err.hidden = true;
  f.append(el('h2', '', title)); if (text) f.append(el('p', '', text));
  f.append(...before);
  for (const { name, label, ...attrs } of fields) {
    const l = el('label', '', label), i = el('input');
    Object.assign(i, { name, id: 'f-' + name, required: true, ...attrs }); l.append(i); f.append(l); inputs[name] = i;
  }
  f.append(err); if (action) f.append(go); f.append(...after);
  const run = async fn => {
    err.hidden = true; const all = f.querySelectorAll('button'); all.forEach(b => b.disabled = true);
    try { await fn(); } catch (e) { err.textContent = friendly(e); err.hidden = false; }
    all.forEach(b => b.disabled = false);
  };
  f.onsubmit = e => { e.preventDefault(); if (submit) run(() => submit(Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value])))); };
  box.replaceChildren(f); Object.values(inputs)[0]?.focus();
  return { run };
}
const friendly = e => ['NotAllowedError', 'AbortError'].includes(e.name) ? 'Đã hủy hoặc hết thời gian xác minh. Hãy thử lại.'
  : e.name === 'InvalidStateError' ? 'Thiết bị này đã được thêm rồi.' : e.message;

const box = $('authBody');
const pwNow = { name: 'password', label: 'Mật khẩu hiện tại', type: 'password', autocomplete: 'current-password' };
const codeField = { name: 'code', label: 'Mã 6 số', inputMode: 'numeric', autocomplete: 'one-time-code', maxLength: 7 };

function showLogin(note) {
  let ui;
  const finger = button('outline', 'Đăng nhập bằng vân tay hoặc khuôn mặt', () => ui.run(async () => {
    const response = await startAuthentication({ optionsJSON: await call('POST', '/passkey-login/start') });
    await call('POST', '/passkey-login/finish', { response }); await done();
  }));
  ui = form(box, {
    title: 'Đăng nhập', text: note,
    fields: [{ name: 'email', label: 'Email', type: 'email', autocomplete: 'username' }, { name: 'password', label: 'Mật khẩu', type: 'password', autocomplete: 'current-password' }],
    action: 'Tiếp tục', submit: async v => next((await call('POST', '/login', v)).stage),
    after: [...(browserSupportsWebAuthn() ? [finger] : []), button('plain', 'Tạo tài khoản', showRegister)]
  });
}
function showRegister() {
  form(box, {
    title: 'Tạo tài khoản', text: 'Mã mời do người quản trị máy chủ cấp.',
    fields: [{ name: 'email', label: 'Email', type: 'email', autocomplete: 'username' }, { name: 'password', label: 'Mật khẩu, ít nhất 12 ký tự', type: 'password', minLength: 12, autocomplete: 'new-password' }, { name: 'code', label: 'Mã mời', autocomplete: 'off' }],
    action: 'Tạo tài khoản', submit: async v => next((await call('POST', '/register', v)).stage),
    after: [button('plain', 'Đã có tài khoản', () => showLogin())]
  });
}
function showMfa() {
  form(box, {
    title: 'Xác thực lớp 2', text: 'Nhập mã 6 số trong ứng dụng xác thực. Mất điện thoại thì nhập một mã dự phòng.',
    fields: [{ ...codeField, label: 'Mã xác thực hoặc mã dự phòng', inputMode: 'text', maxLength: 40 }],
    action: 'Đăng nhập', submit: async v => { try { await call('POST', '/mfa', v); } catch (e) { if (e.status === 401) return showLogin(e.message); throw e; } await done(); },
    after: [button('plain', 'Quay lại', () => showLogin())]
  });
}
async function showTotp(target, body, finish) {
  const { secret, qr } = await call('POST', '/totp/start', body);
  const img = el('img'); img.src = qr; img.alt = 'Mã QR cho ứng dụng xác thực';
  form(target, {
    title: 'Bật xác thực 2 lớp', text: 'Quét mã bằng Google Authenticator, Microsoft Authenticator hoặc ứng dụng tương tự, rồi nhập mã 6 số hiện ra.',
    before: [img, el('p', '', 'Không quét được thì nhập khóa này:'), el('p', 'secret', secret.match(/.{1,4}/g).join(' '))],
    fields: [codeField], action: 'Xác nhận',
    submit: async v => showRecovery(target, (await call('POST', '/totp/confirm', v)).recovery, finish)
  });
}
function showRecovery(target, codes, finish) {
  const ul = el('ul', 'codes'); ul.append(...codes.map(c => el('li', '', c)));
  const copy = button('outline', 'Sao chép', async () => { try { await navigator.clipboard.writeText(codes.join('\n')); copy.textContent = 'Đã sao chép'; } catch { copy.textContent = 'Hãy chọn và chép tay'; } });
  form(target, {
    title: 'Lưu mã dự phòng', text: 'Mỗi mã đăng nhập được một lần khi mất điện thoại. Các mã chỉ hiện lúc này, hãy cất ở nơi an toàn.',
    before: [ul, copy], action: 'Đã lưu', submit: finish
  });
}
const next = stage => stage === 'mfa' ? showMfa() : stage === 'setup' ? showTotp(box, {}, offerPasskey) : done();
function offerPasskey() {
  if (!browserSupportsWebAuthn()) return done();
  passkeyForm(box, done, [button('plain', 'Để sau', done)]);
}
const deviceName = () => { const u = navigator.userAgent; return /iPhone/.test(u) ? 'iPhone' : /iPad/.test(u) ? 'iPad' : /Android/.test(u) ? 'Điện thoại Android' : /Mac/.test(u) ? 'Máy Mac' : /Windows/.test(u) ? 'Máy Windows' : 'Thiết bị'; };
function passkeyForm(target, finish, after) {
  form(target, {
    title: 'Thêm vân tay hoặc khuôn mặt', text: 'Lần sau chỉ cần chạm vân tay, không phải nhập mật khẩu và mã. Vân tay nằm lại trên thiết bị, máy chủ không nhận được.',
    fields: [pwNow, { name: 'name', label: 'Tên thiết bị', value: deviceName(), maxLength: 60, autocomplete: 'off' }], action: 'Thêm thiết bị này', after,
    submit: async v => {
      const response = await startRegistration({ optionsJSON: await call('POST', '/passkeys/start', { password: v.password }) });
      await call('POST', '/passkeys/finish', { response, name: v.name }); await finish();
    }
  });
}

async function done() {
  const m = await call('GET', '/me');
  if (m.stage !== 'full') return showLogin();
  if (user && user !== m.id) return location.reload(); // người khác đăng nhập: bỏ sạch dữ liệu đang hiện
  const first = !user; user = m.id;
  $('auth').hidden = true; box.replaceChildren(); document.body.classList.remove('locked');
  first ? entered() : again();
}
export async function enter() {
  const p = new Promise(r => entered = r);
  try { const m = await call('GET', '/me'); m.stage === 'full' ? await done() : showLogin(); }
  catch (e) { showLogin(e.message); }
  return p;
}
whenExpired(() => {
  if (!$('auth').hidden) return;
  $('account').close(); $('auth').hidden = false; document.body.classList.add('locked');
  showLogin('Phiên đăng nhập đã hết. Đăng nhập lại để tiếp tục, phần đang nhập dở vẫn còn.');
});

/* ---------- Tài khoản và bảo mật ---------- */
const dlg = $('account'), close = () => dlg.close();
const back = () => button('plain', 'Quay lại', () => showAccount());
const ask = (title, text, action, submit, extra = []) => form(dlg, { title, text, fields: [pwNow, ...extra], action, submit, after: [back()] });
async function showAccount(note) {
  let data;
  try { data = await call('GET', '/passkeys'); }
  catch (e) { form(dlg, { title: 'Tài khoản và bảo mật', text: e.message, after: [button('outline', 'Đóng', close)] }); if (!dlg.open) dlg.showModal(); return; }
  const ul = el('ul', 'keys'), menu = el('div', 'menu'), day = s => new Date(s).toLocaleDateString('vi-VN');
  for (const k of data.passkeys) {
    const li = el('li'), s = el('span', '', k.name);
    s.append(el('small', '', k.used_at ? 'Dùng gần nhất ' + day(k.used_at) : 'Thêm ngày ' + day(k.created_at)));
    li.append(s, button('plain', 'Gỡ', () => ask('Gỡ ' + k.name, 'Thiết bị này sẽ không đăng nhập bằng vân tay hoặc khuôn mặt được nữa.', 'Gỡ thiết bị', async v => { await call('POST', '/passkeys/remove', { ...v, id: k.id }); await showAccount('Đã gỡ thiết bị.'); })));
    ul.append(li);
  }
  if (!data.passkeys.length) ul.append(el('li', '', 'Chưa có thiết bị nào.'));
  menu.append(
    ...(browserSupportsWebAuthn() ? [button('plain', 'Thêm vân tay hoặc khuôn mặt trên máy này', () => passkeyForm(dlg, () => showAccount('Đã thêm thiết bị.'), [back()]))] : []),
    button('plain', 'Đổi mật khẩu', () => ask('Đổi mật khẩu', 'Các thiết bị khác sẽ bị đăng xuất.', 'Đổi mật khẩu', async v => { await call('POST', '/password', v); await showAccount('Đã đổi mật khẩu.'); },
      [{ name: 'next', label: 'Mật khẩu mới, ít nhất 12 ký tự', type: 'password', minLength: 12, autocomplete: 'new-password' }])),
    button('plain', 'Đổi ứng dụng xác thực 2 lớp', () => ask('Đổi ứng dụng xác thực', 'Ứng dụng cũ vẫn dùng được đến khi xác nhận xong ứng dụng mới.', 'Tiếp tục', v => showTotp(dlg, v, () => showAccount('Đã đổi ứng dụng xác thực.')))),
    button('plain', `Tạo mã dự phòng mới (còn ${data.recoveryLeft} mã)`, () => ask('Tạo mã dự phòng mới', 'Các mã cũ sẽ hết hiệu lực.', 'Tạo mã mới', async v => showRecovery(dlg, (await call('POST', '/recovery', v)).recovery, () => showAccount()))),
    button('plain', 'Đăng xuất các thiết bị khác', async () => { try { await call('POST', '/logout-others'); showAccount('Đã đăng xuất các thiết bị khác.'); } catch (e) { showAccount(e.message); } })
  );
  form(dlg, { title: 'Tài khoản và bảo mật', text: note, before: [el('p', '', 'Thiết bị đăng nhập bằng vân tay hoặc khuôn mặt'), ul, menu], after: [button('outline', 'Đóng', close)] });
  if (!dlg.open) dlg.showModal();
}
$('openAccount').onclick = () => showAccount();
$('logout').onclick = async () => { try { await call('POST', '/logout'); } catch (e) { return showAccount(e.message); } location.reload(); };

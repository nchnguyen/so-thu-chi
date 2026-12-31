import { calc } from './calc.js';
import * as auth from './auth.js';
import { openData } from './api.js';
import { shift, viaAI } from './ledger.js';
import { walletUI } from './wallets.js';
import { photoUI } from './photo.js';

const $ = id => document.getElementById(id);
const fmt = n => n.toLocaleString('vi-VN');
const pad = n => String(n).padStart(2, '0');
const label = m => m.slice(5) + '/' + m.slice(0, 4);
const okMonth = m => /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const isoToday = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const thisMonth = () => isoToday().slice(0, 7);
const el = (tag, cls = '', text) => { const e = document.createElement(tag); e.className = cls; if (text !== undefined) e.textContent = text; return e; };

const TYPES = {
  chi: { title: 'Chi', ph: 'Thẻ, ví, khoản chi', todo: 'Chưa chi', done: 'Đã chi', col: 0 },
  duchi: { title: 'Dự chi', ph: 'Khoản dự chi', real: 'chi', col: 0 },
  thu: { title: 'Thu', ph: 'Nguồn thu', todo: 'Chưa nhận', done: 'Đã nhận', col: 1 },
  duthu: { title: 'Dự thu', ph: 'Khoản dự thu', real: 'thu', col: 1 }
};

const PLAN = { chi: 'duchi', thu: 'duthu' };
const okId = v => typeof v === 'string' && /^[\w-]{1,40}$/.test(v) ? v : null;
const isQuick = id => id.startsWith('q-'); // thêm bằng nút Thêm giao dịch mà không chọn lặp lại
const isSum = s => /\d.*[+-]/.test(s);

const clean = (x, month) => ({
  month, type: Object.hasOwn(TYPES, x.type) ? x.type : 'chi',
  name: String(x.name ?? ''), amount: String(x.amount ?? ''), note: String(x.note ?? ''),
  fixed: x.fixed === true, paid: /^\d{4}-\d\d-\d\d$/.test(x.paid) ? x.paid : null,
  pos: Number.isFinite(x.pos) ? x.pos : 0, wallet: okId(x.wallet), card: okId(x.card)
});
const okDay = v => Number.isInteger(v) && v >= 1 && v <= 31 ? v : null;
const cleanWallet = x => ({ kind: x.kind === 'credit' ? 'credit' : 'cash', name: String(x.name ?? ''), amount: String(x.amount ?? ''), close_day: okDay(x.close_day), due_day: okDay(x.due_day), hidden: x.hidden === true, pos: Number.isFinite(x.pos) ? x.pos : 0 });
const cleanMove = x => ({ kind: ['mua', 'lech', 'chuyen'].includes(x.kind) ? x.kind : 'mua', date: String(x.date), wallet: x.wallet, to_wallet: okId(x.to_wallet), name: String(x.name ?? ''), note: String(x.note ?? ''), amount: String(x.amount ?? ''), due: okMonth(x.due) ? x.due : null });
const okMove = x => okId(x.wallet) && /^\d{4}-\d\d-\d\d$/.test(x.date);

/* ---------- Dữ liệu: khoản (items), ví (wallets), giao dịch (moves); t là tên bảng ---------- */
let col = null, server = new Map(), confirmed = false, items = [], wallets = [], moves = [], dues = new Map(), view = null, busy = false, broken = false;
let pend = new Map(); // thay đổi chưa gửi: id -> {t, kind, data, n, at}

function rebuild() {
  const all = new Map(server);
  for (const [id, p] of pend) {
    if (p.kind === 'delete') all.delete(id);
    else if (p.kind === 'set' || all.has(id)) all.set(id, { ...all.get(id), ...p.data, t: p.t });
  }
  const of = t => [...all].filter(([, d]) => d.t === t), order = (a, b) => a.pos - b.pos || (a.id < b.id ? -1 : 1);
  items = of('items').filter(([, d]) => okMonth(d.month)).map(([id, d]) => ({ id, ...clean(d, d.month) })).sort(order);
  wallets = of('wallets').map(([id, d]) => ({ id, ...cleanWallet(d) })).sort(order);
  moves = of('moves').filter(([, d]) => okMove(d)).map(([id, d]) => ({ id, ...cleanMove(d) }));
  dues.clear();
}
function queue(id, kind, data, t = 'items') {
  const p = pend.get(id);
  if (p && p.kind !== 'delete' && kind === 'update') { Object.assign(p.data, data); p.n++; p.at = Date.now(); }
  else pend.set(id, { t, kind, data: { ...data }, n: 1, at: Date.now() });
}
function change(id, patch, t) { queue(id, 'update', patch, t); commit(); }
function create(x, t) { const { id, ...data } = x; queue(id, 'set', data, t); }
function remove(id, t) { queue(id, 'delete', {}, t); }
function commit() { rebuild(); render(); pump(); }

async function pump() {
  if (busy || !col || broken) return status();
  busy = true; status();
  let fails = 0;
  while (pend.size) {
    const [id, p] = pend.entries().next().value;
    const wait = p.at + 500 - Date.now();
    if (wait > 0) { await sleep(wait); continue; }
    const n = p.n, data = { ...p.data }, ref = col.doc(p.t, id);
    try {
      if (p.kind === 'delete') { await ref.delete(); server.delete(id); }
      else if (p.kind === 'set') { await ref.set(data); server.set(id, { t: p.t, ...data }); }
      else { await ref.update(data); server.set(id, { ...server.get(id), ...data }); }
      if (pend.get(id) === p && p.n === n) pend.delete(id);
      fails = 0;
    } catch (e) {
      if (e?.code === 'invalid_argument') {
        if (pend.get(id) === p) pend.delete(id);
        toast('Một thay đổi không lưu được. Khoản đó có thể đã bị xóa ở thiết bị khác.');
        rebuild(); render();
      } else if (['quota_exceeded', 'revoked', 'not_granted', 'capability_disabled'].includes(e?.code) || ++fails > 3) {
        broken = true; break;
      } else await sleep(1500 * fails);
    }
  }
  busy = false; status();
}
function status() {
  const s = $('state');
  s.className = broken || noStore ? 'bad' : '';
  $('retry').hidden = !broken;
  s.textContent = noStore ? noStore : broken ? 'Chưa lưu được thay đổi mới nhất. Đừng đóng trang này.'
    : pend.size ? 'Đang lưu…' : !confirmed ? 'Đang tải dữ liệu…' : 'Đã lưu. Chỉ tài khoản của bạn xem được.';
}
let noStore = '';

/* ---------- Tính toán ---------- */
const rows = m => items.filter(x => x.month === m);
function totals(m) {
  const t = { chi: 0, duchi: 0, thu: 0, duthu: 0, due: 0, wait: 0 };
  for (const x of rows(m)) { const n = calc(x.amount) ?? 0; t[x.type] += n; if (!x.paid && x.type === 'chi') t.due += n; if (!x.paid && x.type === 'thu') t.wait += n; }
  if (!dues.has(m)) dues.set(m, ui.due(m)); // nợ thẻ phải trả trong tháng, mỗi thẻ một dòng
  for (const d of dues.get(m)) t.duchi += d.sum;
  t.left = t.thu - t.chi; t.plan = t.left + t.duthu - t.duchi;
  return t;
}
function go(m) { view = m; try { localStorage.setItem('stc-view', m); } catch {} render(); }

/* ---------- Biểu đồ năm: 12 cột cũng là nút chọn tháng ---------- */
const mons = Array.from({ length: 12 }, (_, i) => {
  const b = el('button', 'mon'), bars = el('span', 'bars');
  b.append(bars, el('small', '', 'T' + (i + 1)));
  b.onclick = () => go(`${view.slice(0, 4)}-${pad(i + 1)}`);
  const show = () => {
    const m = `${view.slice(0, 4)}-${pad(i + 1)}`, t = totals(m), tip = $('tip');
    if (!rows(m).length && !t.duchi) return tip.hidden = true;
    const line = (k, v) => { const d = el('div'); d.append(el('span', '', k), el('span', '', fmt(v))); return d; };
    tip.replaceChildren(el('b', '', 'Tháng ' + label(m)), line('Thu', t.thu), line('Chi', t.chi), line('Còn lại', t.left),
      ...(t.duthu || t.duchi ? [line('Dự thu', t.duthu), line('Dự chi', t.duchi)] : []));
    tip.hidden = false;
    const at = b.offsetLeft, w = $('plot').clientWidth;
    tip.style.left = (i < 6 ? Math.min(at + b.offsetWidth + 6, w - tip.offsetWidth) : Math.max(0, at - tip.offsetWidth - 6)) + 'px';
  };
  b.onpointerenter = e => { if (e.pointerType === 'mouse') show(); };
  b.onfocus = () => { if (b.matches(':focus-visible')) show(); };
  b.onpointerleave = b.onblur = () => $('tip').hidden = true;
  return b;
});
const grids = [0, .5, 1].map(f => { const g = el('div', 'grid'); g.dataset.f = f; g.append(el('span')); return g; });
$('plot').append(...grids, ...mons);

function drawYear() {
  const y = view.slice(0, 4), ts = mons.map((_, i) => totals(`${y}-${pad(i + 1)}`));
  const top = Math.max(1e6, ...ts.map(t => Math.max(t.thu + t.duthu, t.chi + t.duchi)));
  const mag = 10 ** Math.floor(Math.log10(top)), max = [1, 2, 4, 6, 8, 10].map(k => k * mag).find(k => k >= top);
  $('yTitle').textContent = 'Thu chi năm ' + y;
  for (const g of grids) {
    g.style.bottom = `calc(26px + (100% - 26px) * ${g.dataset.f * .94})`;
    g.firstChild.textContent = g.dataset.f === '0' ? '0' : (max * g.dataset.f / 1e6).toLocaleString('vi-VN') + 'tr';
  }
  mons.forEach((b, i) => {
    const t = ts[i], m = `${y}-${pad(i + 1)}`;
    const bar = (cls, real, est) => {
      const s = el('span', 'bar ' + cls);
      for (const [v, c] of [[est, 'est'], [real, '']]) if (v > 0) { const p = el('i', c); p.style.height = v / max * 94 + '%'; s.append(p); }
      return s;
    };
    b.firstChild.replaceChildren(bar('t', t.thu, t.duthu), bar('c', t.chi, t.duchi));
    b.setAttribute('aria-label', rows(m).length ? `Tháng ${i + 1}: thu ${fmt(t.thu)}, chi ${fmt(t.chi)}, còn lại ${fmt(t.left)}` : `Tháng ${i + 1}: chưa có dữ liệu`);
    m === view ? b.setAttribute('aria-current', 'true') : b.removeAttribute('aria-current');
  });
  const thu = ts.reduce((s, t) => s + t.thu, 0), chi = ts.reduce((s, t) => s + t.chi, 0);
  $('yearsum').textContent = thu || chi ? `Cả năm: thu ${fmt(thu)}, chi ${fmt(chi)}, còn lại ${fmt(thu - chi)}` : `Năm ${y} chưa có khoản nào.`;
}

const money = n => (n < 0 ? '−' : '') + fmt(Math.abs(n));
function drawMonth() {
  const t = totals(view), put = (id, n, text = money(n)) => { $(id).textContent = text; $(id).classList.toggle('neg', n < 0); };
  $('title').textContent = 'Tháng ' + label(view);
  $('today').hidden = view === thisMonth();
  put('vIn', 0, money(t.thu)); put('vOut', 0, money(t.chi)); put('vLeft', t.left);
  $('vInSub').textContent = t.wait ? `Chưa nhận ${fmt(t.wait)}` : t.thu ? 'Đã nhận đủ' : 'Chưa có khoản thu';
  $('vOutSub').textContent = t.due ? `Chưa trả ${fmt(t.due)}` : t.chi ? 'Đã trả hết' : 'Chưa có khoản chi';
  // Cộng dồn theo thứ tự: hiện tại, trừ dự chi, rồi cộng dự thu
  put('vPlanOut', 0, t.duchi ? '−' + fmt(t.duchi) : '0'); put('vAfterOut', t.left - t.duchi);
  put('vPlanIn', 0, t.duthu ? '+' + fmt(t.duthu) : '0'); put('vAfterIn', t.plan);
  put('vNoIn', t.left - t.duchi);
}

/* ---------- Danh sách: giữ nguyên ô đang gõ, chỉ vá phần thay đổi ---------- */
const cards = new Map();
function makeRow(id) {
  let x;
  const r = el('div', 'row'), l1 = el('div', 'line'), l2 = el('div', 'line');
  const field = (cls, key, aria) => {
    const i = el('input', cls); i.id = `${key}-${id}`; i.autocomplete = 'off'; i.setAttribute('aria-label', aria);
    i.oninput = () => change(id, { [key]: i.value });
    i.onkeydown = e => { if (e.key === 'Enter') i.blur(); };
    return i;
  };
  const name = field('name', 'name', 'Tên khoản'), amt = field('amt num', 'amount', 'Số tiền'), note = field('note', 'note', 'Ghi chú');
  const hint = el('div', 'hint num'), wal = el('select', 'wal'), paid = el('button', 'paid num'), fix = el('button', 'fix', 'Cố định'), del = el('button', 'del', '×');
  amt.placeholder = '0'; note.placeholder = 'Ghi chú';
  fix.title = 'Giữ nguyên số tiền khi chép sang tháng sau';
  del.title = 'Xóa'; del.setAttribute('aria-label', 'Xóa khoản này');
  const showAmt = () => { const n = calc(x.amount); amt.value = n === null || !x.amount.trim() ? x.amount : fmt(n); };
  amt.onfocus = () => { if (isSum(x.amount)) amt.value = x.amount; amt.select(); };
  amt.onblur = () => { showAmt(); update(x); };
  wal.setAttribute('aria-label', 'Ví hoặc thẻ');
  wal.onchange = () => {
    const w = ui.find(wal.value);
    if (w?.kind !== 'credit') return change(id, { wallet: wal.value || null });
    // Chi bằng thẻ trả sau: thành một giao dịch của thẻ, cộng vào dòng Dự chi của thẻ đó
    if (!(calc(x.amount) > 0)) { wal.value = x.wallet ?? ''; return toast('Nhập số tiền trước rồi mới chọn thẻ.'); }
    const old = x, m = { id: newId(), kind: 'mua', date: x.paid ?? isoToday(), wallet: w.id, to_wallet: null, name: x.name, note: x.note, amount: x.amount, due: x.month };
    create(m, 'moves'); remove(id); commit();
    toast(`Đã chuyển ${old.name || 'khoản này'} vào nợ ${w.name}`, 'Hoàn tác', () => { remove(m.id, 'moves'); create(old); commit(); });
  };
  let opts = '';
  const showWal = () => {
    const cash = ui.live('cash'), mine = x.wallet && ui.find(x.wallet), cards = x.card || TYPES[x.type].col ? [] : ui.live('credit');
    if (mine && !cash.includes(mine)) cash.push(mine);
    const key = JSON.stringify([cash, cards].map(l => l.map(w => [w.id, w.name])));
    if (key !== opts) {
      opts = key; wal.replaceChildren(new Option('Chọn ví', ''), ...cash.map(w => new Option(w.name, w.id)));
      if (cards.length) { const g = el('optgroup'); g.label = 'Trả sau'; g.append(...cards.map(w => new Option(w.name, w.id))); wal.append(g); }
    }
    wal.value = mine ? x.wallet : ''; wal.classList.toggle('none', !wal.value);
    wal.hidden = !wallets.length;
  };
  paid.onclick = () => {
    const real = TYPES[x.type].real, back = { type: x.type, paid: x.paid, wallet: x.wallet }, wallet = x.wallet ?? ui.live('cash')[0]?.id ?? null;
    if (!real) return change(id, { paid: x.paid ? null : isoToday() });
    change(id, { type: real, paid: isoToday(), wallet });
    toast(`Đã chuyển ${x.name || 'khoản này'} sang ${TYPES[real].title}${wallet && ui.find(wallet) ? `, ${real === 'chi' ? 'trừ vào' : 'cộng vào'} ${ui.find(wallet).name}` : ''}`, 'Hoàn tác', () => change(id, back));
  };
  fix.onclick = () => change(id, { fixed: !x.fixed });
  del.onclick = () => {
    const old = x;
    remove(id); commit();
    toast(`Đã xóa ${old.name || 'khoản chưa đặt tên'}`, 'Hoàn tác', () => { create(old); commit(); });
  };
  function update(next) {
    x = next;
    const t = TYPES[x.type], n = calc(x.amount), on = document.activeElement;
    name.placeholder = t.ph;
    if (on !== name && name.value !== x.name) name.value = x.name;
    if (on !== note && note.value !== x.note) note.value = x.note;
    if (on !== amt) showAmt();
    const bad = n === null && on !== amt;
    amt.setAttribute('aria-invalid', bad);
    hint.className = 'hint num' + (bad ? ' err' : '');
    hint.textContent = bad ? 'Chưa đọc được số này' : isSum(x.amount) ? (on === amt ? (n === null ? '' : '= ' + fmt(n)) : x.amount) : viaAI(id);
    hint.hidden = !hint.textContent;
    paid.textContent = t.real ? '→ ' + TYPES[t.real].title : x.paid ? `${t.done} ${x.paid.slice(8)}/${x.paid.slice(5, 7)}` : t.todo;
    paid.title = t.real ? `${TYPES[t.real].done} hôm nay: chuyển sang ${TYPES[t.real].title} và ghi ngày` : '';
    t.real ? paid.removeAttribute('aria-pressed') : paid.setAttribute('aria-pressed', !!x.paid);
    fix.setAttribute('aria-pressed', x.fixed); fix.hidden = !!x.card; // trả thẻ không chép sang tháng sau
    showWal();
  }
  l1.append(name, amt); l2.append(paid, note, wal, fix, del); r.append(l1, hint, l2);
  return { r, name, update };
}
// Ba tab: Chi (Chi, Dự chi), Thu (Thu, Dự thu), Ví và thẻ. Nhớ tab đang xem trên thiết bị này.
const tabs = ['Chi', 'Thu', 'Ví và thẻ'].map((title, i) => {
  const b = el('button', 'tab', title), panel = el('div', 'panel');
  b.id = 'tab-' + i; panel.id = 'panel-' + i;
  b.setAttribute('role', 'tab'); b.setAttribute('aria-controls', panel.id);
  panel.setAttribute('role', 'tabpanel'); panel.setAttribute('aria-labelledby', b.id);
  b.onclick = () => showTab(i);
  b.onkeydown = e => { const k = { ArrowLeft: i + 2, ArrowRight: i + 1 }[e.key]; if (k) { showTab(k % 3); tabs[k % 3].b.focus(); } };
  return { b, panel };
});
function showTab(i) {
  tabs.forEach(({ b, panel }, k) => { b.setAttribute('aria-selected', k === i); b.tabIndex = k === i ? 0 : -1; panel.hidden = k !== i; });
  try { localStorage.setItem('stc-tab', i); } catch {}
}
const secs = {};
for (const [type, t] of Object.entries(TYPES)) {
  const s = el('section'), h = el('header'), count = el('span'), tot = el('div', 'tot num'), cards = el('div'), body = el('div'), add = el('button', 'plain', '+ Thêm khoản ' + t.title.toLowerCase());
  h.append(el('h2', '', t.title), count, tot); s.append(h, cards, body, add); tabs[t.col].panel.append(s);
  add.disabled = true;
  add.onclick = () => {
    const x = newItem(view, type, { wallet: ui.live('cash')[0]?.id }); create(x); commit(); cards.get(x.id).name.focus();
  };
  secs[type] = { count, tot, body, add, cards };
}
const bar = el('div', 'tabs'); bar.setAttribute('role', 'tablist'); bar.setAttribute('aria-label', 'Danh sách khoản');
bar.append(...tabs.map(t => t.b));
const head = el('div', 'tabbar'), quick = el('button', 'solid', 'Thêm giao dịch');
quick.id = 'quick'; quick.disabled = true; quick.onclick = () => ui.add(tabs[1].panel.hidden ? 'chi' : 'thu'); head.append(bar, quick);
$('lists').append(head, ...tabs.map(t => t.panel));
let lastTab = 0; try { lastTab = [0, 1, 2].find(i => String(i) === localStorage.getItem('stc-tab')) ?? 0; } catch {}
showTab(lastTab);
const newItem = (month, type, extra = {}) => ({ id: newId(), ...clean({ type, pos: Math.max(0, ...rows(month).map(x => x.pos)) + 1, ...extra }, month) });

const ui = walletUI({ el, fmt, money, label, today: isoToday, thisMonth, newId, create, change, remove, commit, toast, newItem,
  items: () => items, wallets: () => wallets, moves: () => moves, view: () => view, ready: () => confirmed, photo: () => canRead && photo.buttons() });
let canRead = false; // máy chủ có khóa đọc ảnh
const photo = photoUI({ el, fmt, toast, today: isoToday, post: (u, b) => col.post(u, b), refresh: () => col.refresh() }, ui.kit);

function drawLists() {
  const list = rows(view), t = totals(view), seen = new Set(), ready = !!col, debts = dues.get(view);
  quick.disabled = !confirmed;
  for (const type in TYPES) {
    const s = secs[type], mine = list.filter(x => x.type === type), owe = type === 'duchi' ? debts : [], key = JSON.stringify(owe);
    if (s.key !== key) { s.key = key; s.cards.replaceChildren(...owe.map(ui.dueRow)); }
    const count = mine.length + owe.length;
    s.count.textContent = count ? count + ' khoản' : ''; s.tot.textContent = fmt(t[type]); s.add.disabled = !ready;
    mine.forEach((x, i) => {
      seen.add(x.id);
      if (!cards.has(x.id)) cards.set(x.id, makeRow(x.id));
      const c = cards.get(x.id);
      if (s.body.children[i] !== c.r) s.body.insertBefore(c.r, s.body.children[i] || null);
      c.update(x);
    });
  }
  for (const [id, c] of cards) if (!seen.has(id)) { c.r.remove(); cards.delete(id); }
  const src = items.map(x => x.month).filter(m => m < view).sort().pop();
  $('empty').hidden = !confirmed || list.length > 0 || !src;
  if (src) {
    $('emptyText').textContent = `Tháng ${label(view)} chưa có khoản nào. Chép danh sách từ tháng ${label(src)} vào Dự chi và Dự thu: khoản cố định giữ nguyên số tiền, khoản còn lại để trống để điền sau.`;
    $('copy').textContent = `Chép từ tháng ${label(src)}`;
    $('copy').onclick = () => {
      const to = view;
      // Tháng mới chưa trả, chưa nhận khoản nào nên mọi khoản đều vào dự kiến; bỏ qua dòng trống, khoản trả thẻ và khoản chỉ có một lần
      rows(src).filter(x => !x.card && (x.fixed || !isQuick(x.id)) && (x.name.trim() || x.amount.trim())).forEach((x, i) => create(newItem(to, PLAN[x.type] || x.type, { name: x.name, amount: x.fixed ? x.amount : '', fixed: x.fixed, wallet: x.wallet, pos: i + 1 })));
      commit();
    };
  }
}
function render() { if (!view) return; drawMonth(); drawYear(); drawLists(); ui.draw(); status(); }

let timer;
const bread = $('toast');
$('sheet').addEventListener('close', () => document.body.append(bread));
function toast(msg, action, fn) {
  const t = bread, b = t.lastElementChild;
  t.firstElementChild.textContent = msg;
  b.hidden = !action; b.textContent = action || '';
  b.onclick = () => { t.hidden = true; fn(); };
  ($('sheet').open ? $('sheet') : document.body).append(t); // hộp thoại mở thì chỉ thứ nằm trong nó mới bấm được
  t.hidden = false; clearTimeout(timer); timer = setTimeout(() => t.hidden = true, 7000);
}

/* ---------- Sao lưu ---------- */
function readBackup(raw) {
  if (!raw || typeof raw.months !== 'object' || !raw.months) return null;
  const out = {};
  for (const [m, list] of Object.entries(raw.months)) {
    if (!okMonth(m) || !Array.isArray(list)) return null;
    out[m] = list.filter(x => x && typeof x === 'object').map((x, i) => ({ id: (x.quick === true ? 'q-' : '') + newId(), ...clean(x, m), pos: i + 1 }));
  }
  if (!Object.keys(out).length) return null;
  const list = (l, ok, fn) => (Array.isArray(l) ? l : []).filter(x => x && okId(x.id) && ok(x)).map(x => ({ id: x.id, ...fn(x) }));
  return { months: out, wallets: list(raw.wallets, () => true, cleanWallet), moves: Array.isArray(raw.moves) ? list(raw.moves, okMove, cleanMove) : null };
}
$('import').onclick = () => $('file').click();
$('file').onchange = async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  if (!confirmed) return toast('Dữ liệu online chưa tải xong. Hãy thử lại sau giây lát.');
  let d = null;
  try { d = readBackup(JSON.parse(await f.text())); } catch {}
  if (!d) return toast('File này không phải bản sao lưu của Sổ thu chi.');
  const ms = Object.keys(d.months).sort();
  $('askText').textContent = `Bản sao lưu có ${ms.length} tháng: ${ms.map(label).join(', ')}. Dữ liệu hiện có của các tháng này sẽ bị thay thế, các tháng khác giữ nguyên.${d.moves ? ' Ví và toàn bộ giao dịch thẻ cũng được thay bằng bản sao lưu.' : ''}`;
  $('askYes').onclick = () => {
    $('ask').close();
    const old = items.filter(x => d.months[x.month]);
    ms.forEach(m => d.months[m].forEach(x => create(x)));
    old.forEach(x => remove(x.id));
    d.wallets.forEach(w => create(w, 'wallets'));
    if (d.moves) { const keep = new Set(d.moves.map(m => m.id)); moves.forEach(m => keep.has(m.id) || remove(m.id, 'moves')); d.moves.forEach(m => create(m, 'moves')); }
    commit(); go(ms[0]); toast('Đã nhập bản sao lưu.');
  };
  $('ask').showModal();
};
$('askNo').onclick = () => $('ask').close();
$('retry').onclick = () => { broken = false; pump(); };
$('prev').onclick = () => go(shift(view, -1));
$('next').onclick = () => go(shift(view, 1));
$('yPrev').onclick = () => go(shift(view, -12));
$('yNext').onclick = () => go(shift(view, 12));
$('today').onclick = () => go(thisMonth());

/* ---------- Khởi động ---------- */
function pickView() {
  let v = null; try { v = localStorage.getItem('stc-view'); } catch {}
  if (v && okMonth(v)) return v;
  return rows(thisMonth()).length ? thisMonth() : items.map(x => x.month).sort().pop() || thisMonth();
}
auth.onAgain(() => { broken = false; noStore = ''; col?.refresh(); pump(); });
$('export').onclick = () => {
  const months = {};
  for (const { id, month, ...x } of items) (months[month] ||= []).push(isQuick(id) ? { ...x, quick: true } : x);
  const url = URL.createObjectURL(new Blob([JSON.stringify({ v: 2, view, months, wallets, moves }, null, 2)], { type: 'application/json' }));
  const a = el('a'); a.href = url; a.download = `so-thu-chi-${isoToday()}.json`; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
addEventListener('beforeunload', e => { if (pend.size) e.preventDefault(); });

await auth.enter();
view = thisMonth(); render();
let picked = false;
col = openData(all => {
  server = new Map(['items', 'wallets', 'moves'].flatMap(t => all[t].map(({ id, ...d }) => [id, { t, ...d }])));
  confirmed = true; noStore = ''; canRead = all.photo === true;
  rebuild();
  if (!picked) { picked = true; view = pickView(); }
  render(); if (pend.size) pump();
}, () => { noStore = 'Chưa tải được dữ liệu mới nhất, trang đang tự thử lại.'; status(); });

import { calc } from './calc.js';
import { dueMonth, cardState, cashBalance, shift, viaAI } from './ledger.js';

// Màn hình ví và thẻ. app: dữ liệu và các hàm ghi do app.js cung cấp
export function walletUI(app) {
  const { el, fmt, money, label, today, thisMonth, newId, create, change, remove, commit, toast } = app;
  const box = document.getElementById('sheet');
  const live = kind => app.wallets().filter(w => w.kind === kind && !w.hidden);
  const find = id => app.wallets().find(w => w.id === id);
  const state = w => cardState(w, app.moves(), app.items(), thisMonth());
  const balance = w => cashBalance(w, app.moves(), app.items());
  const day = d => `${d.slice(8)}/${d.slice(5, 7)}`;
  const button = (text, cls, fn) => { const b = el('button', cls, text); b.type = 'button'; b.onclick = fn; return b; };

  /* ---------- Hộp nhập liệu ---------- */
  function open(title, nodes, save, extra = [], { ok: okText = 'Lưu', cancel = [save ? 'Hủy' : 'Đóng', () => box.close()] } = {}) {
    const f = el('form', 'form'), err = el('p', 'err'), foot = el('div', 'acts');
    err.hidden = true; err.setAttribute('role', 'alert');
    let busy = false;
    const run = async again => { // save trả về true khi đã tự mở màn hình khác
      if (busy) return; busy = true; foot.querySelectorAll('button').forEach(b => b.disabled = true);
      let stay; try { stay = save(again); if (stay?.then) stay = await stay; err.hidden = true; }
      catch (e) { if (!e.say) throw e; err.textContent = e.message; err.hidden = false; e.at?.focus(); return; }
      finally { busy = false; foot.querySelectorAll('button').forEach(b => b.disabled = false); }
      if (!again && !stay) box.close();
    };
    if (save) { const ok = el('button', 'solid', okText); ok.type = 'submit'; foot.append(ok); }
    foot.append(...extra.map(x => typeof x === 'function' ? x(run) : x), button(cancel[0], 'plain', cancel[1]));
    f.onsubmit = e => { e.preventDefault(); if (save) run(false); };
    f.append(el('h2', '', title), ...nodes, err, foot);
    box.replaceChildren(f); if (!box.open) box.showModal();
    (f.querySelector('[data-first]') || f.querySelector('input,select'))?.focus();
  }
  const no = (message, at) => { throw Object.assign(new Error(message), { say: true, at }); };
  function field(text, input, id) { const l = el('label', '', text); input.id = 's-' + id; l.append(input); return l; }
  function input(value = '', type = 'text') { const i = el('input'); i.type = type; i.value = value; i.autocomplete = 'off'; return i; }
  const amountIn = v => { const i = input(v); i.placeholder = '0'; i.dataset.first = ''; return i; };
  function select(opts, value) {
    const s = el('select');
    for (const o of opts) {
      if (o.group) { if (!o.list.length) continue; const g = el('optgroup'); g.label = o.group; g.append(...o.list.map(([v, t]) => new Option(t, v))); s.append(g); }
      else s.append(new Option(o[1], o[0]));
    }
    s.value = value ?? ''; if (s.selectedIndex < 0) s.selectedIndex = 0;
    return s;
  }
  const pairs = list => list.map(w => [w.id, w.name]);
  const read = (i, min = 1) => { const n = i.value.trim() ? calc(i.value) : null; if (n === null || n < min) no('Nhập số tiền, ví dụ 50k hoặc 1.200.000.', i); return n; };
  const date = i => { if (!/^\d{4}-\d\d-\d\d$/.test(i.value)) no('Chọn ngày.', i); return i.value; };
  // Tháng phải trả: tự tính theo ngày sao kê, hoặc chọn tay
  function dueSelect() {
    const s = el('select');
    s.fill = (d, card, v = s.value) => {
      if (!card || !/^\d{4}-\d\d/.test(d)) return;
      const auto = dueMonth(d, card), list = [0, 1, 2, 3].map(i => shift(d.slice(0, 7), i));
      if (v && !list.includes(v)) list.push(v);
      s.replaceChildren(new Option(`Tự tính: tháng ${label(auto)}`, ''), ...list.sort().map(m => new Option('Tháng ' + label(m), m)));
      s.value = v;
    };
    return s;
  }

  /* ---------- Thêm giao dịch. Chi bằng thẻ trả sau thì cộng vào nợ, còn lại là một khoản trong tháng ---------- */
  const KINDS = { chi: 'Chi', thu: 'Thu', duchi: 'Dự chi', duthu: 'Dự thu' };
  function kindPicker(value, onchange, kinds = KINDS) {
    const box = el('fieldset', 'kinds');
    box.append(el('legend', '', 'Loại'), ...Object.entries(kinds).map(([k, t]) => {
      const l = el('label'), i = input(k, 'radio'); i.name = 'kind'; i.id = 's-kind-' + k; i.checked = k === value; i.onchange = () => onchange(k);
      l.append(i, el('span', '', t)); return l;
    }));
    return box;
  }
  function add(kind = 'chi') {
    let last = null; try { last = localStorage.getItem('stc-wallet'); } catch {}
    const cash = live('cash'), cards = live('credit'), known = id => [...cash, ...cards].some(w => w.id === id);
    const amt = amountIn(), name = input(), note = input(), when = input(today(), 'date'), from = select([]), again = input('', 'checkbox'), due = dueSelect(), hint = el('p');
    const fromRow = field('Tài khoản', from, 'from'), dateRow = field('Ngày', when, 'date'), dueRow = field('Trả vào tháng', due, 'due'), againRow = el('label', 'check');
    again.id = 's-again'; againRow.append(again, el('span', '', 'Lặp lại hằng tháng'));
    const card = () => { const w = find(from.value); return w?.kind === 'credit' ? w : null; };
    const accounts = want => {
      const s = select([{ group: 'Tiền có sẵn', list: pairs(cash) }, { group: 'Trả sau', list: kind === 'chi' ? pairs(cards) : [] }, ['', 'Chưa chọn tài khoản']]);
      from.replaceChildren(...s.childNodes); from.value = want ?? '';
      if (from.selectedIndex < 0) from.value = cash[0]?.id ?? '';
    };
    const sync = () => {
      const c = card(), w = find(from.value), plan = kind === 'duchi' || kind === 'duthu', month = `tháng ${label(app.view())}`;
      due.fill(when.value, c); dueRow.hidden = !c; againRow.hidden = !!c; dateRow.hidden = plan;
      hint.textContent = c ? `Cộng vào nợ ${c.name}, chưa tính là Thực chi.`
        : plan ? `Ghi vào ${KINDS[kind]} ${month}, chưa đổi số dư tài khoản.${kind === 'duchi' && cards.length ? ' Nếu quẹt thẻ thì chọn loại Chi.' : ''}`
        : `Ghi vào ${kind === 'chi' ? 'Thực chi' : 'Thực thu'} ${month}${w ? `, ${kind === 'chi' ? 'trừ vào' : 'cộng vào'} ${w.name}` : ''}.`;
    };
    from.onchange = when.onchange = sync;
    accounts(kind === 'chi' && known(last) ? last : cash[0]?.id); sync();
    const picker = kindPicker(kind, k => { kind = k; accounts(from.value); sync(); });
    open('Thêm giao dịch', [...(app.photo() ? [app.photo()] : []), picker, field('Số tiền', amt, 'amt'), field('Nội dung', name, 'name'), fromRow, dateRow, dueRow, field('Ghi chú', note, 'note'), againRow, hint], more => {
      const n = read(amt), c = card(), w = find(from.value), base = { name: name.value.trim(), amount: amt.value.trim(), note: note.value.trim() };
      const plan = kind === 'duchi' || kind === 'duthu', d = plan ? null : date(when);
      if (c) create({ id: newId(), kind: 'mua', to_wallet: null, date: d, wallet: c.id, due: due.value || null, ...base }, 'moves');
      else create({ ...app.newItem(app.view(), kind, { ...base, paid: d, wallet: from.value || null, fixed: again.checked }), id: 'q-' + newId() });
      commit();
      if (kind === 'chi') try { localStorage.setItem('stc-wallet', from.value); } catch {}
      const done = `Đã thêm ${KINDS[kind]} ${fmt(n)}${c ? ` vào nợ ${c.name}` : w ? `, ${w.name}` : ''}.`;
      toast(done);
      if (more) { amt.value = name.value = note.value = ''; again.checked = false; amt.focus(); hint.textContent = done + ' Nhập giao dịch tiếp theo.'; }
    }, [run => button('Lưu và thêm tiếp', 'outline', () => run(true))]);
  }
  function editBuy(move) {
    const cards = live('credit'), own = find(move.wallet); if (own && !cards.includes(own)) cards.push(own);
    const amt = amountIn(move.amount), name = input(move.name), note = input(move.note), when = input(move.date, 'date'), from = select(pairs(cards), move.wallet), due = dueSelect();
    const sync = v => due.fill(when.value, find(from.value), v);
    from.onchange = when.onchange = () => sync(); sync(move.due ?? '');
    open('Sửa giao dịch', [field('Số tiền', amt, 'amt'), field('Nội dung', name, 'name'), field('Thẻ', from, 'from'), field('Ngày', when, 'date'), field('Trả vào tháng', due, 'due'), field('Ghi chú', note, 'note')], () => {
      if (!read(amt, move.kind === 'lech' ? -Infinity : 1)) no('Nhập số tiền khác 0.', amt);
      change(move.id, { date: date(when), wallet: from.value, name: name.value.trim(), note: note.value.trim(), amount: amt.value.trim(), due: due.value || null }, 'moves');
      toast('Đã sửa giao dịch.');
    });
  }

  /* ---------- Trả thẻ: một khoản Chi duy nhất ---------- */
  function pay(card) {
    const cash = live('cash'), s = state(card), view = app.view();
    if (!cash.length) return toast('Cần có một ví để trả thẻ. Thêm ví, ví dụ VCB, trong tab Ví và thẻ.');
    const near = Object.entries(s.months).reduce((t, [m, g]) => m <= view ? t + g.sum : t, 0);
    const amt = amountIn(fmt(Math.max(0, Math.min(near || s.debt, s.debt)))), from = select(pairs(cash), cash[0].id), when = input(today(), 'date');
    open('Trả ' + card.name, [el('p', '', `Đang nợ ${money(s.debt)}. Ghi một khoản vào Thực chi tháng ${label(view)}.`), field('Số tiền trả', amt, 'amt'), field('Trả từ', from, 'from'), field('Ngày trả', when, 'date')], () => {
      const n = read(amt), x = app.newItem(view, 'chi', { name: 'Trả ' + card.name, amount: amt.value.trim(), paid: date(when), wallet: from.value, card: card.id });
      create(x); commit();
      toast(`Đã trả ${card.name} ${fmt(n)} từ ${find(from.value).name}`, 'Hoàn tác', () => { remove(x.id); commit(); });
    });
  }

  /* ---------- Khớp tổng nợ, chuyển tiền, thêm sửa ví ---------- */
  function match(card) {
    const s = state(card), first = !app.moves().some(m => m.wallet === card.id);
    const amt = amountIn(''), when = input(today(), 'date'), due = dueSelect(), note = el('p');
    due.fill(when.value, card, Object.keys(s.months).sort()[0] ?? '');
    when.onchange = () => due.fill(when.value, card);
    const diff = () => (amt.value.trim() ? calc(amt.value) : null) === null ? null : calc(amt.value) - s.debt;
    amt.oninput = () => { const d = diff(); note.textContent = d === null ? '' : d === 0 ? 'Đã khớp, không cần ghi thêm.' : `App ghi thêm một dòng ${money(d)}.`; };
    open('Khớp nợ ' + card.name, [el('p', '', `App đang ghi nợ ${money(s.debt)}. Nhập tổng nợ hiện tại mà thẻ báo.`), field('Tổng nợ thẻ báo', amt, 'amt'), field('Ngày', when, 'date'), field('Trả vào tháng', due, 'due'), note], () => {
      read(amt, 0); const d = diff(), on = date(when);
      if (!d) return toast(`Nợ ${card.name} đã khớp.`);
      const x = { id: newId(), kind: 'lech', date: on, wallet: card.id, to_wallet: null, name: first ? 'Nợ ban đầu' : d > 0 ? 'Chi lặt vặt' : 'Điều chỉnh giảm', amount: String(d), due: due.value || null };
      create(x, 'moves'); commit();
      toast(`Đã khớp nợ ${card.name}: ${money(d)}`, 'Hoàn tác', () => { remove(x.id, 'moves'); commit(); });
    });
  }
  function transfer(move) {
    const cash = app.wallets().filter(w => w.kind === 'cash' && (!w.hidden || w.id === move?.wallet || w.id === move?.to_wallet));
    if (cash.length < 2) return toast('Cần ít nhất hai ví để chuyển tiền.');
    const amt = amountIn(move?.amount), from = select(pairs(cash), move?.wallet ?? cash[0].id), to = select(pairs(cash), move?.to_wallet ?? cash[1].id), when = input(move?.date ?? today(), 'date'), name = input(move?.name);
    open(move ? 'Sửa chuyển tiền' : 'Chuyển tiền giữa hai ví', [field('Số tiền', amt, 'amt'), field('Từ ví', from, 'from'), field('Sang ví', to, 'to'), field('Ngày', when, 'date'), field('Ghi chú', name, 'name'), el('p', '', 'Chỉ đổi chỗ tiền, không tính là chi.')], () => {
      const n = read(amt); if (from.value === to.value) no('Chọn hai ví khác nhau.', to);
      const data = { date: date(when), wallet: from.value, to_wallet: to.value, amount: amt.value.trim(), name: name.value.trim() };
      if (move) return change(move.id, data, 'moves');
      create({ id: newId(), kind: 'chuyen', due: null, ...data }, 'moves'); commit();
      toast(`Đã chuyển ${fmt(n)} sang ${find(to.value).name}.`);
    });
  }
  function edit(w, kind) {
    kind = w?.kind ?? kind;
    const cash = kind === 'cash', now = w && cash ? balance(w) : 0;
    const name = input(w?.name), amt = input(w ? fmt(now) : ''), close = input(w?.close_day ?? '', 'number'), due = input(w?.due_day ?? '', 'number');
    if (!w) name.dataset.first = '';
    amt.placeholder = '0'; for (const i of [close, due]) { i.min = 1; i.max = 31; i.placeholder = 'Ngày trong tháng'; }
    const used = w && (app.moves().some(m => m.wallet === w.id || m.to_wallet === w.id) || app.items().some(x => x.wallet === w.id || x.card === w.id));
    const nodes = cash ? [field('Số dư hiện tại', amt, 'amt'), el('p', '', 'Nhập đúng số tiền đang có. Các khoản ghi từ nay về sau sẽ cộng trừ vào đây.')]
      : [...(w ? [] : [field('Đang nợ', amt, 'amt')]), field('Ngày sao kê', close, 'close'), field('Ngày đến hạn trả', due, 'due'), el('p', '', 'Để trống nếu cuối tháng nào trả tháng đó.')];
    const num = i => { if (!i.value.trim()) return null; const n = Number(i.value); if (!Number.isInteger(n) || n < 1 || n > 31) no('Ngày phải từ 1 đến 31.', i); return n; };
    open(w ? 'Sửa ' + w.name : cash ? 'Thêm ví' : 'Thêm thẻ trả sau', [field('Tên', name, 'name'), ...nodes], () => {
      const title = name.value.trim(); if (!title) no('Nhập tên.', name);
      const n = amt.value.trim() ? calc(amt.value) : 0; if (n === null) no('Chưa đọc được số tiền này.', amt);
      const data = { name: title, close_day: cash ? null : num(close), due_day: cash ? null : num(due) };
      if (!cash && data.due_day && !data.close_day) no('Nhập cả ngày sao kê.', close);
      if (cash && (!w || n !== now)) data.amount = String((w ? calc(w.amount) ?? 0 : 0) + n - now);
      if (w) return change(w.id, data, 'wallets');
      const id = newId();
      create({ id, kind, amount: '', hidden: false, pos: Math.max(0, ...app.wallets().map(x => x.pos)) + 1, ...data }, 'wallets');
      if (!cash && n) create({ id: newId(), kind: 'lech', date: today(), wallet: id, to_wallet: null, name: 'Nợ ban đầu', amount: String(n), due: null }, 'moves');
      commit();
    }, !w ? [] : [button(used ? 'Ngừng dùng' : 'Xóa', 'plain', () => {
      box.close();
      if (used) { change(w.id, { hidden: true }, 'wallets'); return toast(`Đã ngừng dùng ${w.name}`, 'Hoàn tác', () => change(w.id, { hidden: false }, 'wallets')); }
      const { id, ...old } = w; remove(id, 'wallets'); commit();
      toast(`Đã xóa ${w.name}`, 'Hoàn tác', () => { create({ id, ...old }, 'wallets'); commit(); });
    })]);
  }

  /* ---------- Lịch sử một ví hoặc thẻ ---------- */
  function history(w) {
    const list = [];
    for (const m of app.moves()) if (m.wallet === w.id || m.to_wallet === w.id) {
      const n = calc(m.amount) ?? 0, swap = m.kind === 'chuyen';
      list.push({ id: m.id, d: m.date, n: swap && m.wallet === w.id ? -n : n, m, t: m.name || (swap ? (m.wallet === w.id ? 'Sang ' + (find(m.to_wallet)?.name ?? 'ví khác') : 'Từ ' + (find(m.wallet)?.name ?? 'ví khác')) : 'Chưa ghi nội dung'), s: m.note });
    }
    for (const x of app.items()) {
      const n = calc(x.amount) ?? 0, d = x.paid ?? x.month + '-01';
      if (x.card === w.id && x.type === 'chi') list.push({ id: x.id, d, n: -n, t: x.name || 'Trả thẻ', s: 'Tháng ' + label(x.month) + (x.note ? ' · ' + x.note : '') });
      else if (x.wallet === w.id && (x.type === 'chi' || x.type === 'thu')) list.push({ id: x.id, d, n: x.type === 'thu' ? n : -n, t: x.name || 'Chưa đặt tên', s: 'Tháng ' + label(x.month) + (x.note ? ' · ' + x.note : '') });
    }
    for (const r of list) if (viaAI(r.id)) r.s = [r.s, viaAI(r.id)].filter(Boolean).join(' · ');
    list.sort((a, b) => a.d < b.d ? 1 : a.d > b.d ? -1 : 0);
    const ul = el('ul', 'hist');
    for (const r of list) {
      const li = el('li'), main = el(r.m ? 'button' : 'div', 'what');
      main.append(el('span', '', r.t), el('small', '', day(r.d) + '/' + r.d.slice(0, 4) + (r.s ? ' · ' + r.s : '')));
      li.append(main, el('b', '', money(r.n)));
      if (r.m) {
        main.type = 'button'; main.title = 'Sửa'; main.onclick = () => r.m.kind === 'chuyen' ? transfer(r.m) : editBuy(r.m);
        const x = button('×', 'del', () => { const { id, ...old } = r.m; remove(id, 'moves'); commit(); history(w); toast('Đã xóa giao dịch', 'Hoàn tác', () => { create({ id, ...old }, 'moves'); commit(); if (box.open) history(w); }); });
        x.setAttribute('aria-label', 'Xóa ' + r.t); li.append(x);
      } else li.append(el('span'));
      ul.append(li);
    }
    const sum = w.kind === 'cash' ? 'Số dư ' + money(balance(w)) : 'Đang nợ ' + money(state(w).debt);
    open(w.name, [el('p', '', sum + '. ' + (list.length ? 'Dòng có dấu × thì bấm vào để sửa; các dòng khác sửa trong tab Chi, Thu.' : 'Chưa có giao dịch nào.')), ul], null);
  }

  /* ---------- Tab Ví và thẻ ---------- */
  const panel = document.getElementById('panel-2');
  let drawn = '';
  function draw() {
    const cash = live('cash').map(w => [w, balance(w)]), cards = live('credit').map(w => [w, state(w)]), hidden = app.wallets().filter(w => w.hidden);
    const key = JSON.stringify([cash, cards, hidden, app.ready()]);
    if (key === drawn) return; drawn = key;
    const section = (title, count, total, list, ...acts) => {
      const s = el('section'), h = el('header'), a = el('div', 'acts');
      h.append(el('h2', '', title), el('span', '', count), el('div', 'tot', money(total)));
      for (const b of acts) b.disabled = !app.ready();
      a.append(...acts); s.append(h, ...list, a); return s;
    };
    const line = (w, n, sub, ...acts) => {
      const r = el('div', 'wrow'), a = button('', 'what', () => history(w)), t = el('div', 'acts');
      a.title = 'Xem giao dịch'; a.append(el('span', '', w.name), el('small', '', sub));
      t.append(...acts, button('Sửa', 'link', () => edit(w))); r.append(a, t, el('b', n < 0 ? 'neg' : '', money(n))); return r;
    };
    const sum = l => l.reduce((s, n) => s + n, 0);
    const parts = [
      section('Tiền có sẵn', cash.length ? cash.length + ' ví' : '', sum(cash.map(c => c[1])), cash.map(([w, n]) => line(w, n, 'Số dư')),
        button('+ Thêm ví', 'plain', () => edit(null, 'cash')), button('Chuyển tiền', 'plain', () => transfer())),
      section('Đang nợ', cards.length ? cards.length + ' thẻ' : '', sum(cards.map(c => c[1].debt)), cards.map(([w, s]) => {
        const next = Object.entries(s.months).sort().map(([m, g]) => `${fmt(g.sum)} trả tháng ${label(m)}`).join(', ');
        const due = w.close_day ? `Sao kê ngày ${w.close_day}${w.due_day ? `, hạn trả ngày ${w.due_day}` : ''}` : 'Trả cuối tháng';
        return line(w, s.debt, next || due, ...(s.debt > 0 ? [button('Trả thẻ', 'paid', () => pay(w))] : []), button('Khớp nợ', 'link', () => match(w)));
      }), button('+ Thêm thẻ trả sau', 'plain', () => edit(null, 'credit')))
    ];
    if (hidden.length) { const p = el('p', 'off', 'Đã ngừng dùng: '); hidden.forEach(w => p.append(button(w.name + ', dùng lại', 'link', () => change(w.id, { hidden: false }, 'wallets')))); parts.push(p); }
    panel.replaceChildren(...parts);
  }

  // Mỗi thẻ góp đúng một dòng vào Dự chi của tháng
  const due = m => app.wallets().filter(w => w.kind === 'credit').map(w => ({ w, ...(state(w).months[m] ?? { sum: 0, n: 0 }) })).filter(x => x.sum > 0);
  function dueRow({ w, sum, n }) {
    const r = el('div', 'wrow'), a = button('', 'what', () => history(w)), t = el('div', 'acts');
    a.title = 'Xem giao dịch'; a.append(el('span', '', w.name), el('small', '', n + ' giao dịch'));
    t.append(button('Trả thẻ', 'paid', () => pay(w))); r.append(a, t, el('b', '', fmt(sum))); return r;
  }
  return { draw, due, dueRow, add, live, find, kit: { open, field, input, select, pairs, button, no, live, find, kindPicker } };
}

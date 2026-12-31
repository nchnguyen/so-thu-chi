import { calc } from './calc.js';

/* Ghi từ ảnh ngay trong app. Máy chủ đọc và quyết định ghi hay hỏi lại (server/intake.js), màn hình này chỉ hiện kết quả.
   Mỗi giao dịch là một entry: {draft, result, id, confirm, picked, img}; id có nghĩa là đã nằm trong sổ. */
const KINDS = { chi: 'Chi', thu: 'Thu', chuyen: 'Chuyển tiền', tra_the: 'Trả thẻ' };
const MAX = 10, two = k => k === 'chuyen' || k === 'tra_the';
const failed = m => Object.assign(new Error(m), { say: true });

// Ảnh máy chụp nặng vài MB và kèm vị trí: thu nhỏ rồi mới gửi. Ảnh chụp màn hình vốn nhẹ thì giữ nguyên cho rõ chữ.
async function shrink(file) {
  if (/^image\/(jpeg|png|webp)$/.test(file.type) && file.size < 1e6) return file;
  let bmp; try { bmp = await createImageBitmap(file); } catch { throw failed('Máy này không mở được ảnh. Hãy chọn ảnh JPG hoặc PNG.'); }
  const k = Math.min(1, 2400 / Math.max(bmp.width, bmp.height)), c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height); bmp.close();
  const out = await new Promise(r => c.toBlob(r, 'image/jpeg', .85));
  if (!out) throw failed('Không thu nhỏ được ảnh này.');
  return out;
}
const dataUrl = b => new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.onerror = () => r(null); f.readAsDataURL(b); });

export function photoUI(app, kit) {
  const { el, fmt, toast, post, refresh, today } = app, { open, field, input, select, pairs, button, no, live, find, kindPicker } = kit;
  const box = document.getElementById('sheet');
  let shots = []; // mỗi ảnh: {state, text, list: [entry]}

  /* ---------- Chụp, chọn, gửi ---------- */
  const pick = (id, set) => { const i = el('input'); Object.assign(i, { type: 'file', accept: 'image/*', hidden: true, id }, set); i.onchange = () => { const f = [...i.files]; i.value = ''; if (f.length) read(f); }; document.body.append(i); return i; };
  const camera = pick('shoot'), album = pick('album', { multiple: true });
  camera.setAttribute('capture', 'environment'); camera.setAttribute('aria-label', 'Chụp ảnh giao dịch'); album.setAttribute('aria-label', 'Chọn ảnh giao dịch');
  function buttons() {
    const d = el('div', 'shoot'), touch = matchMedia('(pointer:coarse)').matches;
    if (touch) d.append(button('Chụp ảnh', 'outline', () => camera.click()));
    d.append(button('Chọn ảnh', 'outline', () => album.click()), el('small', '', 'Ảnh giao dịch hoặc hóa đơn. Đọc rõ thì app ghi luôn.'));
    return d;
  }
  async function read(files) {
    if (!live('cash').length && !live('credit').length) return toast('Thêm ví hoặc thẻ trong tab Ví và thẻ trước đã.');
    const extra = files.length - MAX, mine = shots = files.slice(0, MAX).map(() => ({ state: 'wait', text: 'Đang đọc…', list: [] }));
    const queue = mine.map((s, i) => [s, files[i]]);
    show();
    if (extra > 0) toast(`Mỗi lần đọc tối đa ${MAX} ảnh, còn ${extra} ảnh chưa gửi.`);
    await Promise.all([1, 2, 3].map(async () => { // ba ảnh một lúc
      for (let job; job = queue.shift();) {
        const [s, file] = job;
        try {
          const small = await shrink(file), img = await dataUrl(small), r = await post('/photo', small);
          s.list = r.list.map(({ draft, result }) => ({ draft, result, id: result.status === 'saved' ? result.id : null, confirm: false, picked: false, img }));
          s.state = 'done'; s.text = r.more ? `Ảnh có ${r.more} giao dịch nữa chưa đọc. Hãy cắt ảnh rồi gửi tiếp phần đó.` : s.list.length ? '' : 'Không thấy giao dịch nào trong ảnh này.';
          if (s.list.some(e => e.id)) refresh();
        } catch (e) { s.state = 'error'; s.text = e.say || e.status ? e.message : 'Mất kết nối khi đang đọc ảnh. Xem lại sổ trước khi gửi lại ảnh này.'; }
        if (mine === shots && watching()) show();
      }
    }));
    if (mine !== shots) return;
    const all = mine.flatMap(s => s.list);
    if (!watching()) return toast('Đã đọc xong ảnh.', 'Xem', show);
    if (all.length === 1 && all[0].result.status === 'ask') edit(all[0]);
  }

  /* ---------- Kết quả ---------- */
  const watching = () => box.open && !!box.querySelector('.shots');
  function show() {
    const ul = el('ul', 'shots'), many = shots.length > 1;
    const line = (text, cls, ...acts) => { const li = el('li', cls), a = el('div', 'acts'); a.append(...acts); li.append(el('p', '', text)); if (acts.length) li.append(a); ul.append(li); };
    shots.forEach((s, i) => {
      if (many) ul.append(el('li', 'n', `Ảnh ${i + 1}`));
      for (const e of s.list) {
        const st = e.result.status;
        if (e.id) line(e.saved ?? e.result.text, 'ok', button('Sửa', 'outline', () => edit(e)), button('Hoàn tác', 'outline', ev => undo(e, ev.currentTarget)));
        else if (st === 'ask') line(about(e.draft) + e.result.text, 'ask', button('Xem và ghi', 'solid', () => edit(e)), button('Bỏ qua', 'outline', () => { e.result = { status: 'skipped', text: 'Đã bỏ qua, không ghi.' }; show(); }));
        else line(e.result.text, '');
      }
      if (s.text) line(s.text, s.state === 'error' ? 'bad' : '');
    });
    const wait = shots.some(s => s.state === 'wait');
    ul.setAttribute('aria-live', 'polite');
    open('Ghi từ ảnh', [ul, ...(wait ? [] : [buttons()])], null);
  }
  const about = d => { const t = [KINDS[d.kind], Number.isSafeInteger(d.amount) && fmt(d.amount), d.name].filter(Boolean).join(', '); return t ? t + '\n' : ''; };
  async function undo(e, b) {
    b.disabled = true;
    try { const r = await post('/photo/undo', { id: e.id }); e.result = { status: 'undone', text: r.done ? 'Đã hoàn tác, khoản này không còn trong sổ.' : 'Khoản này không còn trong sổ.' }; e.id = null; refresh(); show(); }
    catch (x) { b.disabled = false; toast(x.message); }
  }

  /* ---------- Form điền sẵn: bổ sung khoản chưa rõ, hoặc sửa khoản đã ghi ---------- */
  function edit(e, warn = e.id ? '' : e.result.text) {
    const d = e.draft, ask = e.id && !e.retry ? {} : e.result, need = ask.missing?.[0];
    let kind = Object.hasOwn(KINDS, d.kind) ? d.kind : null;
    const amt = input(Number.isSafeInteger(d.amount) ? fmt(d.amount) : ''), name = input(d.name ?? ''), when = input(d.date ?? '', 'date'), from = select([]), to = select([]);
    amt.placeholder = '0'; when.max = today();
    const nameRow = field('Nội dung', name, 'name'), fromRow = field('Tài khoản', from, 'from'), toRow = field('Sang tài khoản', to, 'to');
    const fill = (s, groups, v) => { const x = select([['', 'Chọn tài khoản'], ...groups]); s.replaceChildren(...x.childNodes); s.value = v ?? ''; if (s.selectedIndex < 0) s.value = ''; };
    const cash = () => ({ group: 'Tiền có sẵn', list: pairs(live('cash')) }), cards = () => ({ group: 'Trả sau', list: pairs(live('credit')) });
    let touched = false;
    const sync = (a = from.value, b = to.value) => {
      nameRow.hidden = two(kind); toRow.hidden = !two(kind);
      fromRow.firstChild.data = two(kind) ? 'Từ tài khoản' : kind === 'thu' ? 'Vào tài khoản' : 'Tài khoản';
      toRow.firstChild.data = kind === 'tra_the' ? 'Trả cho thẻ' : 'Sang tài khoản';
      fill(from, two(kind) ? [cash()] : [cash(), cards()], a);
      fill(to, kind === 'tra_the' ? [cards()] : [cash(), cards()], b);
    };
    // Câu hỏi MB trả sau hay MB tài khoản: để trống cho người dùng tự chọn
    sync(d.account, ask.choices ? '' : d.to_account);
    to.onchange = () => touched = true;
    const picker = kindPicker(kind, k => { kind = k; sync(); }, { ...KINDS, chuyen: 'Chuyển' });
    const at = { amount: amt, date: when, account: from, to_account: to }[need]; if (at) at.dataset.first = '';
    const nodes = [picker, field('Số tiền', amt, 'amt'), nameRow, fromRow, toRow, field('Ngày', when, 'date')];
    if (warn) { const p = el('p', 'warn', warn); nodes.unshift(p); }
    if (e.img) { const v = el('details', 'pic'), i = el('img'); i.src = e.img; i.alt = 'Ảnh vừa gửi'; v.append(el('summary', '', 'Xem ảnh'), i); nodes.push(v); }
    const again = need === 'confirm' && !ask.check;
    open(e.id ? 'Sửa khoản đã ghi' : 'Xem lại rồi ghi', nodes, async () => {
      const amount = amt.value.trim() ? calc(amt.value) : null;
      if (!kind) no('Chọn loại giao dịch.', picker.querySelector('input'));
      if (!(amount > 0)) no('Nhập số tiền, ví dụ 50k hoặc 1.200.000.', amt);
      if (!from.value) no('Chọn tài khoản.', from);
      if (two(kind) && !to.value) no('Chọn tài khoản nhận.', to);
      if (two(kind) && to.value === from.value) no('Chọn hai tài khoản khác nhau.', to);
      if (!when.value) no('Chọn ngày.', when);
      // Đã đồng ý với câu hỏi về số tiền và ngày này thì không hỏi lại; đổi sang số khác thì máy chủ xét lại từ đầu
      const same = amount === d.amount && when.value === d.date;
      const draft = { ...d, kind, amount, date: when.value, name: two(kind) ? d.name : name.value.trim(), account: from.value, to_account: two(kind) ? to.value : null };
      const confirm = same && (e.confirm || again), picked = touched || !!ask.choices || (e.picked && draft.to_account === d.to_account);
      let r; try { r = await post('/photo/save', { draft, confirm, picked, ...(e.id && { old: e.id }) }); } catch (x) { no(x.message); }
      if (r.status === 'saved') { Object.assign(e.back ?? e, { draft, confirm, picked, id: r.id, saved: r.text, result: r, retry: false }); refresh(); show(); return true; }
      if (r.status === 'ask') { edit({ ...e, draft, confirm, picked, result: r, retry: true, back: e.back ?? e }, r.text); return true; }
      if (e.id) no(r.text);
      const own = e.back ?? e; own.result = r; show(); return true;
    }, [], { ok: again ? 'Vẫn ghi' : 'Ghi', cancel: ['Quay lại', show] });
  }
  return { buttons };
}

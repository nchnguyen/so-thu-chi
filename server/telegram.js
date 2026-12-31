import { randomBytes } from 'node:crypto';
import { calc } from '../public/calc.js';
import { fmt, todayVN } from './intake.js';
import { trouble } from './reader.js';

/* Bot Telegram: nhận ảnh, đọc bằng reader.js, ghi bằng intake.js, rồi cho Sửa hoặc Hoàn tác.
   Bot tự hỏi Telegram lấy tin mới nên không cần mở địa chỉ nào ra Internet.
   Mỗi giao dịch là một tin trả lời; trạng thái của tin nằm trong bảng telegram_drafts:
   {draft, confirm, picked, result, saved, good, msg, prompt, field} */
const KINDS = { chi: 'Chi', thu: 'Thu', chuyen: 'Chuyển tiền', tra_the: 'Trả thẻ' };
const two = k => k === 'chuyen' || k === 'tra_the';
const back = (iso, days) => new Date(Date.parse(iso) - days * 864e5).toISOString().slice(0, 10);

// "31/12", "31/12/2026", "hôm qua"; không ghi năm thì lấy lần gần nhất đã qua
export function readDate(text, today) {
  const s = text.trim().toLowerCase().normalize('NFC');
  if (s === 'hôm nay') return today;
  if (s === 'hôm qua') return back(today, 1);
  const m = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{4}))?$/.exec(s);
  if (!m) return null;
  const make = y => { const d = `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; return !isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d) ? d : null; };
  if (m[3]) return make(m[3]);
  const y = +today.slice(0, 4), d = make(y);
  return d && d <= today ? d : make(y - 1);
}
const ASK = {
  amount: { hint: 'Nhập số tiền, ví dụ 85k hoặc 1.200.000', read: t => { const n = t.trim() ? calc(t) : null; return n > 0 ? n : null; } },
  date: { hint: 'Nhập ngày, ví dụ 31/12', read: readDate },
  name: { hint: 'Nhập tên khoản, ví dụ Ăn trưa', read: t => t.trim().slice(0, 200) || null }
};

export function createBot({ db, token, chat, users = [], email, intake, read, today = todayVN, http = fetch, log = console, wait = ms => new Promise(r => setTimeout(r, ms)) }) {
  const q = async (sql, ...params) => (await db.query(sql, params)).rows;
  const ready = !!(chat && users.length && email && read), halt = new AbortController();
  const clean = e => String(e?.message ?? e).replaceAll(token, '***'); // không để mã bot lọt vào nhật ký

  async function call(method, params = {}, again = true) {
    const r = await http(`https://api.telegram.org/bot${token}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params),
      signal: AbortSignal.any([AbortSignal.timeout(70000), ...(method === 'getUpdates' ? [halt.signal] : [])]) });
    const b = await r.json();
    if (b.ok) return b.result;
    if (b.error_code === 429 && again) { await wait((b.parameters?.retry_after ?? 3) * 1000); return call(method, params, false); }
    throw Object.assign(new Error(`${method}: ${b.description}`), { code: b.error_code });
  }
  const send = (text, extra) => call('sendMessage', { chat_id: chat, text, link_preview_options: { is_disabled: true }, ...extra });
  const quiet = p => p.catch(e => log.error('Telegram:', clean(e)));

  /* ---------- Trạng thái ---------- */
  const book = async () => (await q('SELECT id FROM users WHERE email = $1', email.trim().toLowerCase()))[0]?.id;
  const store = d => q(`INSERT INTO telegram_drafts (id, user_id, data) VALUES ($1, $2, $3) ON CONFLICT (id) DO UPDATE SET data = excluded.data, updated_at = now()`, d.id, d.user, JSON.stringify({ ...d, id: undefined, user: undefined }));
  const load = async (where, value) => { const [r] = await q(`SELECT id, user_id, data FROM telegram_drafts WHERE ${where} ORDER BY updated_at DESC LIMIT 1`, value); return r && { ...r.data, id: r.id, user: r.user_id }; };

  /* ---------- Hiện một tin ---------- */
  const rows = (list, n = 2) => list.reduce((out, b, i) => (i % n ? out.at(-1).push(b) : out.push([b]), out), []);
  async function view(d, menu) {
    const b = (text, op, arg = '') => ({ text, callback_data: `${d.id}:${op}:${arg}` }), r = d.result, list = await intake.accounts(d.user);
    const pick = (op, only) => rows(only.map(w => b(w.name, op, w.id)));
    const banks = field => field === 'account' ? pick('a', two(d.draft.kind) ? list.filter(w => w.kind === 'cash') : list)
      : pick('t', r.choices ? list.filter(w => r.choices.includes(w.id)) : list.filter(w => w.id !== d.draft.account && (d.draft.kind !== 'tra_the' || w.kind === 'credit')));
    const kinds = () => rows(Object.entries(KINDS).map(([k, t]) => b(t, 'k', k)));
    const days = () => [[b('Hôm nay', 'd', '0'), b('Hôm qua', 'd', '1'), b('Ngày khác', 'e', 'date')]];
    if (menu) {
      const sub = { kind: kinds, account: () => banks('account'), to_account: () => banks('to_account'), date: days }[menu];
      return { text: (d.good?.text ?? r.text) + (sub ? '\nChọn lại:' : '\nSửa phần nào?'), keys: [...(sub ? sub() : rows([b('Số tiền', 'e', 'amount'), b('Ngày', 'e', 'days'), ...(two(d.draft.kind) ? [] : [b('Tên khoản', 'e', 'name')]), b('Loại', 'e', 'kind'),
        b(two(d.draft.kind) ? 'Từ tài khoản' : 'Tài khoản', 'e', 'account'), ...(two(d.draft.kind) ? [b('Sang tài khoản', 'e', 'to_account')] : [])])), [b('Quay lại', 'b')]] };
    }
    if (r.status === 'saved') return { text: r.text, keys: [[b('Sửa', 'e'), b('Hoàn tác', 'u')]] };
    if (r.status !== 'ask') return { text: r.text, keys: [] };
    if (r.check) return { text: r.text, keys: [[b('Ghi', 'c'), b('Sửa', 'e'), d.good ? b('Giữ như cũ', 'b') : b('Bỏ qua', 'x')]] };
    const what = r.missing[0], out = d.good ? b('Giữ như cũ', 'b') : b('Bỏ qua', 'x');
    const about = [KINDS[d.draft.kind], Number.isSafeInteger(d.draft.amount) && fmt(d.draft.amount), d.draft.name].filter(Boolean).join(', ');
    const keys = what === 'confirm' ? [[b('Vẫn ghi', 'c'), out]] : [...(what === 'kind' ? kinds() : what === 'date' ? days() : what === 'amount' ? [[b('Nhập số tiền', 'e', 'amount')]] : banks(what)), [out]];
    return { text: (about ? about + '\n' : '') + r.text, keys };
  }
  async function show(d, menu, replyTo) {
    const { text, keys } = await view(d, menu), body = { text, reply_markup: { inline_keyboard: keys } };
    if (d.msg) return call('editMessageText', { chat_id: chat, message_id: d.msg, link_preview_options: { is_disabled: true }, ...body }).catch(e => { if (!/not modified/.test(e.message)) throw e; });
    d.msg = (await send(text, { reply_markup: body.reply_markup, reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } })).message_id;
    await store(d);
  }
  // Hỏi bằng tin riêng để điện thoại tự mở ô trả lời
  async function prompt(d, field) {
    if (d.prompt) await quiet(call('deleteMessage', { chat_id: chat, message_id: d.prompt }));
    d.field = field;
    d.prompt = (await send(ASK[field].hint, { reply_parameters: { message_id: d.msg, allow_sending_without_reply: true }, reply_markup: { force_reply: true, input_field_placeholder: ASK[field].hint } })).message_id;
    await store(d);
  }

  /* ---------- Ghi sổ ---------- */
  async function step(d) {
    const opt = { confirm: d.confirm, picked: d.picked };
    d.result = d.saved ? await intake.replace(d.user, d.saved, d.draft, 'telegram', opt) : await intake.record(d.user, d.draft, 'telegram', opt);
    if (d.result.status === 'saved') { d.saved = d.result.id; d.good = { draft: { ...d.draft }, confirm: d.confirm, picked: d.picked, text: d.result.text }; }
    await store(d);
  }
  function setKind(d, k) {
    const x = d.draft, was = x.kind;
    if (d.good || d.result.check) d.picked = false;
    if (two(was) && k === 'thu') x.account = x.to_account;                                            // tiền vào tài khoản nhận
    if (was === 'thu' && two(k)) { x.to_account = x.account; x.account = null; }                      // hỏi tiền đi từ đâu
    if (two(k) && two(was) && k !== was) x.to_account = null;
    if (k === 'chi' || k === 'thu') x.to_account = null;
    x.kind = k;
  }

  async function onPhoto(m, file) {
    const reply = text => send(text, { reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true } }), user = await book();
    if (!user) return reply('Chưa tìm thấy sổ của tài khoản đã khai báo. Kiểm tra BOOK_EMAIL trên máy chủ.');
    quiet(call('sendChatAction', { chat_id: chat, action: 'typing' }));
    let list, check;
    try {
      const { file_path } = await call('getFile', { file_id: file }), r = await http(`https://api.telegram.org/file/bot${token}/${file_path}`, { signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw new Error('Tải ảnh lỗi ' + r.status);
      const got = await read(Buffer.from(await r.arrayBuffer()), { accounts: await intake.accounts(user), today: today(), caption: m.caption ?? '' });
      list = got.transactions; check = got.instead && `Claude ${got.instead} nên DeepSeek đọc thay.`;
    } catch (e) {
      if (!e.say) log.error('Đọc ảnh:', e.status ?? '', clean(e));
      return reply(e.say ? e.message : `Chưa đọc được ảnh, chưa ghi gì: Claude ${trouble(e)}. Hãy gửi lại sau, hoặc nhập tay trong app.`);
    }
    if (!list.length) return reply((check ? check + ' ' : '') + 'Không thấy giao dịch nào trong ảnh này.');
    for (const draft of list.slice(0, 20)) {
      const d = { id: randomBytes(9).toString('base64url'), user, draft: { ...draft, ...(check && { check }) }, confirm: false, picked: false };
      await step(d); await show(d, null, m.message_id);
    }
    if (list.length > 20) await reply(`Ảnh có ${list.length} giao dịch, mới xử lý 20 giao dịch đầu. Hãy cắt ảnh rồi gửi tiếp phần còn lại.`);
  }

  async function onButton(c) {
    const [id, op, arg] = String(c.data).split(':'), d = await load('id = $1', id);
    const say = text => quiet(call('answerCallbackQuery', { callback_query_id: c.id, ...(text && { text }) }));
    if (!d || d.msg !== c.message.message_id) return say('Tin này đã quá cũ. Hãy sửa trong app.');
    await say();
    if (op === 'e') {
      if (arg in ASK) return prompt(d, arg);
      if (!d.result.check && (!d.good || d.result.status !== 'saved')) return;
      return show(d, arg === 'days' ? 'date' : ['kind', 'account', 'to_account'].includes(arg) ? arg : 'all');
    }
    if (op === 'b' && d.good) { d.draft = { ...d.good.draft }; d.confirm = d.good.confirm; d.picked = d.good.picked; d.result = { status: 'saved', id: d.saved, text: d.good.text }; await store(d); return show(d); }
    if (op === 'b' && d.result.check) return show(d);
    if (op === 'u' && d.saved) {
      const done = await intake.undo(d.user, d.saved);
      d.result = { status: 'undone', text: done ? 'Đã hoàn tác. ' + d.good.text.replace(/^Đã ghi/, 'Đã bỏ khỏi sổ:') : 'Khoản này không còn trong sổ.' }; d.saved = d.good = null;
      await store(d); return show(d);
    }
    if (!d.saved && d.result.status !== 'ask') return; // đã bỏ qua hoặc đã hoàn tác
    if (op === 'x' && !d.saved) { d.result = { status: 'skipped', text: 'Đã bỏ qua, không ghi.' }; await store(d); return show(d); }
    if (op === 'c' && d.result.check) d.draft.check = null;
    else if (op === 'c' && d.result.status === 'ask') d.confirm = true;
    else if (op === 'a') d.draft.account = arg;
    else if (op === 't') { d.draft.to_account = arg; d.picked = true; }
    else if (op === 'k' && Object.hasOwn(KINDS, arg)) setKind(d, arg);
    else if (op === 'd') d.draft.date = back(today(), arg === '1' ? 1 : 0);
    else return;
    await step(d); await show(d);
  }

  async function onReply(m) {
    const d = await load(`data->>'prompt' = $1`, String(m.reply_to_message.message_id));
    if (!d) return;
    const v = ASK[d.field].read(m.text, today());
    if (v === null) return prompt(d, d.field);
    if (!d.saved && d.result.status !== 'ask') return;
    await quiet(call('deleteMessage', { chat_id: chat, message_id: d.prompt }));
    d.draft[d.field] = v; d.prompt = d.field = null;
    await step(d); await show(d);
  }

  /* ---------- Nhận tin ---------- */
  let turn = Promise.resolve(); // nút bấm và câu trả lời xử lý lần lượt, để bấm hai lần không ghi hai lần
  async function handle(u) {
    const m = u.message, c = u.callback_query, from = (m ?? c)?.from?.id, where = (m ?? c?.message)?.chat?.id;
    if (!ready) {
      if (!/^\/id\b/.test(m?.text ?? '')) return;
      log.log(`Telegram /id: TELEGRAM_CHAT=${where} TELEGRAM_USERS=${from}`);
      return call('sendMessage', { chat_id: where, text: `Mã nhóm: ${where}\nMã của bạn: ${from}` });
    }
    if (String(where) !== String(chat)) return;
    if (m?.migrate_to_chat_id) { chat = String(m.migrate_to_chat_id); return send(`Telegram đã đổi mã nhóm thành ${chat}. Hãy sửa TELEGRAM_CHAT trên máy chủ.`); }
    if (!users.includes(String(from))) return;
    const file = m?.photo?.at(-1)?.file_id ?? (/^image\//.test(m?.document?.mime_type ?? '') ? m.document.file_id : null);
    if (file) return onPhoto(m, file);
    const next = c ? () => onButton(c) : m?.text && m.reply_to_message ? () => onReply(m) : null;
    if (next) return turn = turn.catch(() => {}).then(next);
  }
  async function start() {
    log.log(ready ? 'Bot Telegram đang chạy.' : 'Bot Telegram chưa đủ cấu hình, chỉ trả lời lệnh /id.');
    let offset = 0, fails = 0;
    while (!halt.signal.aborted) {
      try {
        const list = await call('getUpdates', { offset, timeout: 50, limit: 10, allowed_updates: ['message', 'callback_query'] });
        fails = 0;
        await Promise.all(list.map(u => handle(u).catch(e => log.error('Telegram:', clean(e)))));
        if (list.length) offset = list.at(-1).update_id + 1;
      } catch (e) {
        if (halt.signal.aborted) return;
        log.error('Telegram:', clean(e));
        if (e.code === 401 || e.code === 404) return log.error('Mã bot Telegram chưa đúng, bot đã dừng.');
        await wait(Math.min(60, 2 ** ++fails) * 1000);
      }
    }
  }
  return { start, stop: () => { halt.abort(); }, handle };
}

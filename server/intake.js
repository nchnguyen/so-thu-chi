import { randomUUID } from 'node:crypto';

/* Cổng ghi sổ chung cho mọi nơi gửi ảnh. AI chỉ đọc ảnh thành một bản nháp; mọi quyết định ghi,
   hỏi lại hay bỏ qua nằm ở đây, nên Telegram và Claude luôn xử lý giống nhau.
   Bản nháp: {status: success|failed|pending, kind: chi|thu|chuyen|tra_the, amount, date, time, account, to_account, name, note, ref}
   Kết quả:  {status: saved|duplicate|ask|skipped, text, id?, missing?, choices?}; choices là các tài khoản để chọn */
const PREFIX = { telegram: 'tg-', claude: 'cl-', app: 'ap-' };
const fmt = n => n.toLocaleString('vi-VN');
const showDate = d => d.split('-').reverse().join('/');
const cut = (v, max) => typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '';
const todayVN = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' });
const realDate = v => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) && !isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v) ? v : null;
const realTime = v => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : null;
const mins = t => +t.slice(0, 2) * 60 + +t.slice(3);
// Mã giao dịch: bỏ dấu cách, dấu chấm; mã quá ngắn không đủ để phân biệt
const cleanRef = v => { const r = String(v ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 80); return r.length >= 6 ? r : null; };

export { fmt, todayVN };
export function createIntake(db, { today = todayVN } = {}) {
  const q = async (sql, ...params) => (await db.query(sql, params)).rows;
  const accounts = user => q('SELECT id, name, kind, pair FROM wallets WHERE user_id = $1 AND NOT hidden ORDER BY pos, id', user);

  // Lần lượt từng ảnh của một người, để hai ảnh giống nhau gửi cùng lúc không lọt cả hai
  const lines = new Map();
  function inLine(user, fn) {
    const run = (lines.get(user) ?? Promise.resolve()).then(fn), done = run.catch(() => {});
    lines.set(user, done);
    done.then(() => { if (lines.get(user) === done) lines.delete(user); });
    return run;
  }

  // old: khoản đã ghi mà bản nháp này thay thế; chỉ mất đi trong cùng lệnh ghi khoản mới
  async function write(user, draft, source, confirm, picked, old = null) {
    const ask = (text, missing = [], choices) => ({ status: 'ask', text, missing, ...(choices && { choices }) });
    if (draft.status === 'failed') return { status: 'skipped', text: 'Giao dịch này không thành công nên không ghi.' };
    if (draft.status === 'pending') return { status: 'skipped', text: 'Giao dịch này đang xử lý nên chưa ghi. Khi xong, gửi lại ảnh mới.' };

    const n = draft.amount;
    if (!Number.isSafeInteger(n) || n <= 0 || n > 1e12) return ask('Chưa đọc rõ số tiền. Số tiền là bao nhiêu?', ['amount']);
    const ref = cleanRef(draft.ref), time = realTime(draft.time), date = realDate(draft.date);

    if (ref) { // mã của ngân hàng gửi thường nằm gọn trong mã dài hơn ở ngân hàng nhận, vd 17800000001 trong MBVCB.17800000001.303311
      const [was] = await q(`SELECT i.id, abs(COALESCE(x.value, m.value))::text AS value FROM intake i
        LEFT JOIN items x ON x.user_id = i.user_id AND x.id = i.id LEFT JOIN moves m ON m.user_id = i.user_id AND m.id = i.id
        WHERE i.user_id = $1 AND i.id IS DISTINCT FROM $4 AND COALESCE(x.id, m.id) IS NOT NULL AND (i.ref = $2 OR (abs(COALESCE(x.value, m.value)) = $3
          AND ((length(i.ref) >= 9 AND strpos($2, i.ref) > 0) OR (length($2) >= 9 AND strpos(i.ref, $2) > 0))))
        ORDER BY i.ref = $2 DESC, i.created_at LIMIT 1`, user, ref, n, old);
      if (was && Number(was.value) === n) return { status: 'duplicate', id: was.id, text: `Giao dịch ${fmt(n)} này đã ghi rồi, không ghi thêm.` };
      if (was && !confirm) return ask(`Mã giao dịch này đã ghi với số tiền ${fmt(Number(was.value))}, còn ảnh này là ${fmt(n)}. Vẫn ghi thêm?`, ['confirm']);
    }
    if (draft.status !== 'success' && !confirm) return ask('Chưa thấy ảnh báo giao dịch thành công. Vẫn ghi?', ['confirm']);
    if (!date) return ask('Chưa đọc được ngày giao dịch. Giao dịch ngày nào?', ['date']);

    /* Loại và tài khoản */
    let kind = draft.kind;
    if (!['chi', 'thu', 'chuyen', 'tra_the'].includes(kind)) return ask('Khoản này là thu, chi, chuyển tiền hay trả thẻ?', ['kind']);
    const list = await accounts(user), from = list.find(w => w.id === draft.account), two = kind === 'chuyen' || kind === 'tra_the';
    if (!from) return ask(kind === 'thu' ? 'Tiền vào tài khoản nào?' : two ? 'Tiền đi từ tài khoản nào?' : 'Trả bằng tài khoản nào?', ['account']);
    const to = two ? list.find(w => w.id === draft.to_account) : null;
    if (two) {
      if (!to || to === from) return ask(kind === 'tra_the' ? 'Trả cho thẻ nào?' : 'Tiền chuyển sang tài khoản nào?', ['to_account']);
      const twin = list.find(w => w.id === to.pair && w !== from);
      if (twin && !picked) return ask(`Chuyển ${fmt(n)} từ ${from.name}: vào ${[to, twin].map(w => w.kind === 'credit' ? `${w.name} (trả nợ thẻ)` : w.name).join(' hay ')}?`, ['to_account'], [to.id, twin.id]);
      if (from.kind !== 'cash') return ask(`${from.name} là tài khoản trả sau nên không chuyển tiền đi được. Tiền đi từ tài khoản nào?`, ['account']);
      if (kind === 'tra_the' && to.kind !== 'credit' && picked) kind = 'chuyen'; // người dùng chọn ví thay vì thẻ
      if (kind === 'tra_the' && to.kind !== 'credit') return ask(`${to.name} không phải thẻ trả sau. Trả cho thẻ nào?`, ['to_account']);
      if (to.kind === 'credit') kind = 'tra_the'; // chuyển tiền vào thẻ trả sau chính là trả nợ
    }

    if (!confirm) {
      const age = (Date.parse(today()) - Date.parse(date)) / 864e5;
      if (age < 0 || age > 90) return ask(`Ngày trên ảnh là ${showDate(date)}, ${age < 0 ? 'chưa tới' : 'đã khá lâu'}. Vẫn ghi?`, ['confirm']);
      /* Cùng ngày, cùng số tiền: có thể đã nhập tay, hoặc là ảnh ở đầu bên kia của một lần chuyển tiền */
      const near = await q(`SELECT r.*, i.ref, i.time FROM (
          SELECT id, name, wallet, card IS NULL AS simple FROM items WHERE user_id = $1 AND value = $2 AND paid = $3 AND type IN ('chi', 'thu')
          UNION ALL SELECT id, name, wallet, kind <> 'chuyen' FROM moves WHERE user_id = $1 AND abs(value) = $2 AND date = $3
        ) r LEFT JOIN intake i ON i.user_id = $1 AND i.id = r.id WHERE r.id IS DISTINCT FROM $4 ORDER BY r.id`, user, n, date, old);
      const same = near.find(r => {
        if (time && r.time && Math.abs(mins(time) - mins(r.time)) > 10) return false;
        return !(ref && r.ref && ref !== r.ref && !two && r.simple && r.wallet === from.id); // hai mã khác nhau trên cùng tài khoản
      });
      if (same) return ask(`Ngày ${showDate(date)} đã có khoản ${same.name || 'chưa đặt tên'} cũng ${fmt(n)}. Đây có phải giao dịch khác không?`, ['confirm']);
    }

    /* Ghi khoản và dấu vết trong cùng một lệnh: hoặc có cả hai, hoặc không có gì */
    const name = cut(draft.name, 200), note = cut(draft.note, 1000), bare = PREFIX[source] + randomUUID().replaceAll('-', '');
    const save = (id, table, row) => {
      const f = { user_id: user, id, name, note, ...row }, k = Object.keys(f), at = k.length;
      const pos = table === 'items' ? ', (SELECT COALESCE(max(pos), 0) + 1 FROM items WHERE user_id = $1 AND month = $5)' : '';
      return q(`WITH r AS (INSERT INTO ${table} (${k}${pos && ', pos'}) VALUES (${k.map((_, i) => '$' + (i + 1))}${pos}) RETURNING user_id, id),
          d AS (DELETE FROM intake WHERE user_id = $1 AND id = $${at + 4}), a AS (DELETE FROM items WHERE user_id = $1 AND id = $${at + 4}), b AS (DELETE FROM moves WHERE user_id = $1 AND id = $${at + 4})
        INSERT INTO intake (user_id, id, source, ref, time) SELECT user_id, id, $${at + 1}, $${at + 2}, $${at + 3} FROM r`, ...Object.values(f), source, ref, time, old);
    };
    // draft.check là câu giải thích vì sao cần xem lại: bản nháp do model dự phòng đọc thì người dùng xem đủ nội dung rồi mới ghi
    const put = async (id, table, row, text) => {
      if (draft.check) return { ...ask(`${draft.check}\nKiểm tra trước khi ghi: ${text}, ngày ${showDate(date)}.`, ['confirm']), check: true };
      await save(id, table, row);
      return { status: 'saved', id, text: `Đã ghi ${text}, ngày ${showDate(date)}.` };
    }, called = name ? ', ' + name : '';
    if (kind === 'chuyen') {
      return put(bare, 'moves', { kind: 'chuyen', date, wallet: from.id, to_wallet: to.id, amount: fmt(n), value: n }, `chuyển tiền ${fmt(n)}, ${from.name} sang ${to.name}`);
    }
    if (from.kind === 'credit') { // quẹt thẻ thì tăng nợ, hoàn tiền thì giảm nợ
      const back = kind === 'thu', v = back ? -n : n;
      return put(bare, 'moves', { kind: back ? 'lech' : 'mua', date, wallet: from.id, to_wallet: null, amount: back ? String(v) : fmt(v), value: v }, back ? `hoàn tiền ${fmt(n)}${called}, giảm nợ ${from.name}` : `Chi ${fmt(n)}${called}, cộng vào nợ ${from.name}`);
    }
    // q-: khoản một lần, không chép sang tháng sau
    const id = 'q-' + bare, item = { month: date.slice(0, 7), type: kind === 'thu' ? 'thu' : 'chi', amount: fmt(n), value: n, paid: date, wallet: from.id };
    if (kind === 'tra_the') {
      return put(id, 'items', { ...item, name: 'Trả ' + to.name, card: to.id }, `Chi ${fmt(n)}, trả ${to.name} từ ${from.name}`);
    }
    return put(id, 'items', item, `${kind === 'thu' ? 'Thu' : 'Chi'} ${fmt(n)}${called}, ${from.name}`);
  }

  return {
    accounts,
    /** confirm: người dùng đã trả lời "vẫn ghi"; picked: người dùng đã tự chọn to_account */
    record(user, draft, source, { confirm = false, picked = false } = {}) {
      if (!Object.hasOwn(PREFIX, source)) throw new Error('Nguồn không hợp lệ: ' + source);
      return inLine(user, () => write(user, draft ?? {}, source, confirm === true, picked === true));
    },
    /** Sửa khoản đã ghi: chỉ thay khi bản mới ghi được, nếu còn phải hỏi thì khoản cũ giữ nguyên */
    replace: (user, id, draft, source, { confirm = false, picked = false } = {}) => inLine(user, async () => {
      const [r] = await q(`SELECT COALESCE(x.updated_at, m.updated_at) > i.created_at AS touched FROM intake i
        LEFT JOIN items x ON x.user_id = i.user_id AND x.id = i.id LEFT JOIN moves m ON m.user_id = i.user_id AND m.id = i.id
        WHERE i.user_id = $1 AND i.id = $2 AND COALESCE(x.id, m.id) IS NOT NULL`, user, String(id));
      if (!r) return { status: 'gone', text: 'Khoản này không còn trong sổ.' };
      if (r.touched) return { status: 'gone', text: 'Khoản này đã được sửa trong app. Hãy sửa tiếp trong app để không mất thay đổi đó.' };
      return write(user, draft, source, confirm === true, picked === true, id);
    }),
    /** Chỉ xóa được khoản do cổng này ghi */
    undo: (user, id) => inLine(user, async () => (await q(`WITH g AS (DELETE FROM intake WHERE user_id = $1 AND id = $2 RETURNING id),
        a AS (DELETE FROM items WHERE user_id = $1 AND id IN (SELECT id FROM g)), b AS (DELETE FROM moves WHERE user_id = $1 AND id IN (SELECT id FROM g))
      SELECT id FROM g`, user, String(id))).length > 0)
  };
}

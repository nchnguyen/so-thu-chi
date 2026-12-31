import { calc } from './calc.js';
const val = x => calc(x.amount) ?? 0;
// Khoản do AI ghi từ ảnh: server/intake.js đánh dấu ngay trong mã khoản
export const viaAI = id => ({ tg: 'Ghi từ ảnh qua Telegram', cl: 'Ghi từ ảnh qua Claude', ap: 'Ghi từ ảnh trong app' })[/^(?:q-)?(tg|cl|ap)-/.exec(id)?.[1]] ?? '';
export function shift(m, by) {
  const n = +m.slice(0, 4) * 12 + +m.slice(5, 7) - 1 + by;
  return `${Math.floor(n / 12)}-${String(n % 12 + 1).padStart(2, '0')}`;
}

// Quẹt ngày này thì phải trả vào tháng nào. Chưa khai báo ngày sao kê: trả ngay trong tháng.
export function dueMonth(date, card) {
  const m = date.slice(0, 7), { close_day: close, due_day: due } = card;
  if (!close) return m;
  const statement = +date.slice(8) <= close ? m : shift(m, 1);
  return due && due <= close ? shift(statement, 1) : statement;
}

// Nợ của một thẻ. Tiền trả trừ vào khoản đến hạn sớm nhất trước; nợ quá hạn dồn sang tháng này.
export function cardState(card, moves, items, now) {
  let paid = 0;
  for (const x of items) if (x.card === card.id && x.type === 'chi') paid += val(x);
  const buys = [];
  for (const x of moves) if (x.wallet === card.id && x.kind !== 'chuyen') {
    const n = val(x);
    if (n < 0) paid -= n; else if (n > 0) buys.push({ n, due: x.due || dueMonth(x.date, card) });
  }
  const debt = buys.reduce((s, b) => s + b.n, 0) - paid, months = {};
  for (const b of buys.sort((a, b) => a.due < b.due ? -1 : a.due > b.due ? 1 : 0)) {
    const cut = Math.min(paid, b.n), rest = b.n - cut;
    paid -= cut;
    if (!rest) continue;
    const m = b.due < now ? now : b.due, g = months[m] ??= { sum: 0, n: 0 };
    g.sum += rest; g.n++;
  }
  return { debt, months };
}

export function cashBalance(w, moves, items) {
  let n = val(w);
  for (const x of items) if (x.wallet === w.id) n += x.type === 'thu' ? val(x) : x.type === 'chi' ? -val(x) : 0;
  for (const x of moves) if (x.kind === 'chuyen') { if (x.wallet === w.id) n -= val(x); if (x.to_wallet === w.id) n += val(x); }
  return n;
}

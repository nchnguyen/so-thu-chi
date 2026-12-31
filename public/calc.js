// "1.948.753 + 579.000", "500k", "7,5tr" -> số nguyên; null nếu không hiểu
export function calc(text) {
  const s = String(text).toLowerCase().replace(/[\s₫đ]/g, '');
  if (!s) return 0;
  if (!/^[+-]?[\d.,]+(k|tr)?([+-][\d.,]+(k|tr)?)*$/.test(s)) return null;
  let total = 0;
  for (const part of s.match(/[+-]?[^+-]+/g)) {
    const [, sign, num, unit] = part.match(/^([+-]?)([\d.,]+)(k|tr)?$/);
    let n;
    if (/^\d+$/.test(num) || /^\d{1,3}([.,]\d{3})+$/.test(num)) n = Number(num.replace(/[.,]/g, ''));
    else if (unit && /^\d+[.,]\d+$/.test(num)) n = Number(num.replace(',', '.'));
    else return null;
    n = Math.round(n * (unit === 'k' ? 1e3 : unit === 'tr' ? 1e6 : 1));
    total += sign === '-' ? -n : n;
  }
  return Number.isSafeInteger(total) ? total : null;
}

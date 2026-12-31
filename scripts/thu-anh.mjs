// So các model trên ảnh thật. Chạy: node scripts/thu-anh.mjs <thư mục ảnh>
// Thư mục có ảnh và dap-an.json {today, owner, accounts, images: {"01.jpg": [giao dịch đúng]}}. Khóa API chỉ dùng trong lần chạy này, không lưu ra file.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { createReader } from '../server/reader.js';

const dir = process.argv[2];
if (!dir) { console.error('Thiếu thư mục ảnh.'); process.exit(1); }
const { today, owner, accounts, images } = JSON.parse(await readFile(join(dir, 'dap-an.json'), 'utf8'));
const hidden = prompt => new Promise(done => {
  const i = process.stdin; let s = '';
  process.stdout.write(prompt); i.setRawMode?.(true); i.setEncoding('utf8'); i.resume();
  const on = t => { for (const c of t) {
    if (c === '\u0003') process.exit(1);
    if (c === '\r' || c === '\n') { i.off('data', on); i.setRawMode?.(false); i.pause(); process.stdout.write('\n'); return done(s.trim()); }
    if (c === '\b' || c === '\u007f') s = s.slice(0, -1); else s += c;
  } };
  i.on('data', on);
});
const apiKey = process.env.ANTHROPIC_API_KEY || await hidden('Dán khóa Claude API rồi bấm Enter (chữ sẽ không hiện): ');
const client = new Anthropic({ apiKey }), PRICE = { 'claude-opus-5-6': [4, 20], 'claude-haiku-5-5': [.1, .5] }, out = {};
const squash = v => String(v ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '');
const right = (k, want, got) => k === 'ref' ? squash(want) === squash(got) : Array.isArray(want) ? want.includes(got ?? null) : k === 'name' ? new RegExp(want, 'i').test(got ?? '') : want === (got ?? null);

await Promise.all(Object.keys(PRICE).map(async model => {
  const read = createReader(client, { model, owner });
  out[model] = await Promise.all(Object.entries(images).map(async ([file, want]) => {
    const t = Date.now();
    try {
      const { transactions: got, usage: u } = await read(await readFile(join(dir, file)), { accounts, today });
      const wrong = got.length !== want.length ? [`số giao dịch: cần ${want.length}, đọc ${got.length}`]
        : want.flatMap((w, i) => Object.keys(w).filter(k => !right(k, w[k], got[i][k])).map(k => `${k}: cần ${w[k]}, đọc ${got[i][k]}`));
      return { file, wrong, got, seconds: (Date.now() - t) / 1000, usd: (u.input_tokens * PRICE[model][0] + u.output_tokens * PRICE[model][1]) / 1e6, usage: u };
    } catch (e) { return { file, wrong: ['lỗi: ' + (e.status ? `${e.status} ` : '') + e.message], usd: 0, seconds: (Date.now() - t) / 1000 }; }
  }));
}));
for (const [model, list] of Object.entries(out)) {
  const good = list.filter(r => !r.wrong.length).length, sum = k => list.reduce((s, r) => s + r[k], 0);
  console.log(`\n${model}: đúng ${good}/${list.length} ảnh, ${(sum('usd') * 100 / list.length).toFixed(2)} USD cho 100 ảnh, trung bình ${(sum('seconds') / list.length).toFixed(1)} giây`);
  for (const r of list) console.log(`  ${r.file}  ${r.wrong.length ? 'SAI  ' + r.wrong.join('; ') : 'đúng'}`);
}
await writeFile(join(dir, 'ket-qua.json'), JSON.stringify(out, null, 1));
console.log('\nĐã lưu kết quả vào ket-qua.json. Báo Claude xem tiếp.');

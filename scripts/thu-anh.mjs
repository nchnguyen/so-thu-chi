// So Claude Haiku với DeepSeek trên ảnh thật, mỗi ảnh đọc 3 lần. Chạy: node scripts/thu-anh.mjs <thư mục ảnh>
// Thư mục có ảnh và dap-an.json {today, owner, accounts, images: {"01.jpg": [giao dịch đúng]}}. Khóa API chỉ dùng trong lần chạy này, không lưu ra file.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { createDeepseek } from '../server/deepseek.js';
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
const claude = process.env.ANTHROPIC_API_KEY ?? await hidden('Dán khóa Claude API rồi bấm Enter (chữ không hiện; Enter luôn để bỏ qua): ');
const deep = process.env.DEEPSEEK_API_KEY ?? await hidden('Dán khóa DeepSeek API rồi bấm Enter (chữ không hiện; Enter luôn để bỏ qua): ');

// Giá USD cho 1 triệu token vào, ra. DeepSeek lấy giá giờ thấp điểm; giờ cao điểm gấp đôi (thứ 2 đến thứ 6, 8-11 giờ và 13-17 giờ Việt Nam)
const RUNS = [
  claude && { label: 'Claude Haiku 5.5', model: 'claude-haiku-5-5', client: new Anthropic({ apiKey: claude }), price: [.1, .5] },
  deep && { label: 'DeepSeek Flash, trả lời ngay', model: 'deepseek-flash', client: createDeepseek(deep), price: [.15, .6] },
  deep && { label: 'DeepSeek Flash, có suy nghĩ', model: 'deepseek-flash', client: createDeepseek(deep, { thinking: true }), price: [.15, .6] }
].filter(Boolean), TIMES = 3, out = {};
if (!RUNS.length) { console.error('Chưa có khóa nào.'); process.exit(1); }
const squash = v => String(v ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '');
const right = (k, want, got) => k === 'ref' ? squash(want) === squash(got) : Array.isArray(want) ? want.includes(got ?? null) : k === 'name' ? new RegExp(want, 'i').test(got ?? '') : want === (got ?? null);

const shots = await Promise.all(Object.entries(images).map(async ([file, want]) => ({ file, want, data: await readFile(join(dir, file)) })));
console.log('Đang đọc ảnh, chờ khoảng một phút...');
await Promise.all(RUNS.map(async ({ label, model, client, price }) => {
  const read = createReader(client, { model, owner }); out[label] = [];
  for (let n = 0; n < TIMES; n++) out[label].push(...await Promise.all(shots.map(async ({ file, want, data }) => {
    const t = Date.now();
    try {
      const { transactions: got, usage: u } = await read(data, { accounts, today });
      const wrong = got.length !== want.length ? [`số giao dịch: cần ${want.length}, đọc ${got.length}`]
        : want.flatMap((w, i) => Object.keys(w).filter(k => !right(k, w[k], got[i][k])).map(k => `${k}: cần ${w[k]}, đọc ${got[i][k]}`));
      return { file, wrong, got, seconds: (Date.now() - t) / 1000, usd: (u.input_tokens * price[0] + u.output_tokens * price[1]) / 1e6, usage: u };
    } catch (e) { return { file, wrong: ['lỗi: ' + (e.status ? `${e.status} ` : '') + e.message], failed: true }; }
  })));
}));
for (const [label, list] of Object.entries(out)) {
  const good = list.filter(r => !r.wrong.length).length, done = list.filter(r => !r.failed), avg = k => done.reduce((s, r) => s + r[k], 0) / done.length;
  console.log(`\n${label}: đúng ${good}/${list.length} lượt${done.length ? `, ${(avg('usd') * 100).toFixed(2)} USD cho 100 ảnh, trung bình ${avg('seconds').toFixed(1)} giây` : ''}`);
  for (const { file } of shots) {
    const all = list.filter(r => r.file === file), bad = all.filter(r => r.wrong.length);
    console.log(`  ${file}  đúng ${all.length - bad.length}/${all.length}${bad.length ? '  ' + [...new Set(bad.map(r => r.wrong.join('; ')))].join(' | ') : ''}`);
  }
}
await writeFile(join(dir, 'ket-qua.json'), JSON.stringify(out, null, 1));
console.log('\nĐã lưu kết quả vào ket-qua.json. Báo Claude xem tiếp.');

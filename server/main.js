import { readFile } from 'node:fs/promises';
import pg from 'pg';
import Anthropic from '@anthropic-ai/sdk';
import { createApp, sweep } from './app.js';
import { createIntake } from './intake.js';
import { createDeepseek } from './deepseek.js';
import { createReader, withBackup } from './reader.js';
import { createBot } from './telegram.js';

const need = k => { const v = process.env[k]; if (!v) { console.error(`Thiếu biến môi trường ${k}. Xem .env.example.`); process.exit(1); } return v; };
const appKey = Buffer.from(need('APP_KEY'), 'base64');
if (appKey.length !== 32) { console.error('APP_KEY phải là 32 byte dạng base64. Chạy: npm run init'); process.exit(1); }
const signupCode = need('SIGNUP_CODE');
if (signupCode.length < 12) { console.error('SIGNUP_CODE cần ít nhất 12 ký tự.'); process.exit(1); }
const origin = new URL(need('ORIGIN')).origin;
if (!origin.startsWith('https:') && new URL(origin).hostname !== 'localhost') { console.error('ORIGIN phải là https (trừ localhost), nếu không vân tay và cookie không an toàn.'); process.exit(1); }

const db = new pg.Pool({ connectionString: need('DATABASE_URL') });
db.on('error', e => console.error('PostgreSQL:', e.message));
const schema = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
for (let i = 1; ; i++) {
  try { await db.query(schema); break; }
  catch (e) { if (i === 15) throw e; console.log('Đang chờ PostgreSQL…'); await new Promise(r => setTimeout(r, 2000)); }
}
setInterval(() => sweep(db).catch(e => console.error(e.message)), 3600e3).unref();

const env = process.env, owner = env.OWNER_NAME;
const claude = env.ANTHROPIC_API_KEY && createReader(new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, timeout: 40000, maxRetries: 1 }), { model: env.READ_MODEL || undefined, owner });
const read = claude && env.DEEPSEEK_API_KEY ? withBackup(claude, createReader(createDeepseek(env.DEEPSEEK_API_KEY), { model: 'deepseek-flash', owner })) : claude;
const intake = createIntake(db); // app và bot dùng chung một hàng đợi, để cùng một ảnh gửi hai nơi không ghi hai lần

const port = Number(process.env.PORT || 3000);
const server = createApp(db, { origin, appKey, signupCode, trustProxy: Number(process.env.TRUST_PROXY || 0), read, intake }).listen(port, () => console.log(`Sổ thu chi: ${origin} (cổng ${port})`));

// Bot Telegram: chỉ chạy khi có TELEGRAM_TOKEN
const bot = !env.TELEGRAM_TOKEN ? null : createBot({ // compose truyền chuỗi rỗng khi chưa khai báo
  db, token: env.TELEGRAM_TOKEN, chat: env.TELEGRAM_CHAT, users: (env.TELEGRAM_USERS ?? '').split(/[\s,]+/).filter(Boolean), email: env.BOOK_EMAIL,
  intake, read
});
bot?.start();
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => bot?.stop() || server.close(() => db.end().then(() => process.exit(0))));

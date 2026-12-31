// Tạo .env với các khóa ngẫu nhiên. Không ghi đè nếu đã có.
import { writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
const pass = randomBytes(24).toString('hex');
try {
  writeFileSync('.env', `ORIGIN=http://localhost:3000
PORT=3000
TRUST_PROXY=0
DB_PASSWORD=${pass}
DATABASE_URL=postgres://thuchi:${pass}@localhost:5432/thuchi
APP_KEY=${randomBytes(32).toString('base64')}
SIGNUP_CODE=${randomBytes(9).toString('hex')}
`, { flag: 'wx' });
  console.log('Đã tạo .env. Mã mời để đăng ký nằm ở dòng SIGNUP_CODE.');
} catch (e) { if (e.code !== 'EEXIST') throw e; console.log('.env đã có, giữ nguyên.'); }

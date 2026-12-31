# Sổ thu chi (bản máy chủ riêng)

Node.js + PostgreSQL. Đăng nhập bằng email, mật khẩu và mã 2 lớp, hoặc bằng vân tay/khuôn mặt (passkey).

## Chạy bằng Docker (app và PostgreSQL)

```
npm run init
docker compose up -d --build
```

Mở `http://localhost:3000`, bấm "Tạo tài khoản", nhập mã mời ở dòng `SIGNUP_CODE` trong `.env`.

## Dùng PostgreSQL có sẵn

Tạo một database và user riêng, sửa `DATABASE_URL` trong `.env`, rồi:

```
npm ci --omit=dev
node --env-file=.env server/main.js
```

Bảng được tự tạo khi khởi động (`server/schema.sql`).

## Khi đưa lên mạng

- `ORIGIN` phải là địa chỉ https thật, ví dụ `https://thuchi.example.com`. Vân tay gắn với tên miền này, đổi tên miền thì phải thêm lại.
- Đặt nginx hoặc Caddy phía trước để có HTTPS, và đặt `TRUST_PROXY=1`.
- Không mở cổng PostgreSQL ra Internet.
- Sao lưu cả database lẫn `APP_KEY`. Mất `APP_KEY` thì mã 2 lớp của mọi tài khoản không dùng được.
- Đăng ký xong nên đổi `SIGNUP_CODE` sang mã khác.

## Bảo mật

- Mật khẩu băm bằng scrypt; khóa 2 lớp mã hóa AES-256-GCM; mã phiên và mã dự phòng chỉ lưu bản băm.
- Bắt buộc bật 2 lớp mới vào được dữ liệu. Mỗi mã chỉ dùng một lần.
- Thử sai quá nhiều lần thì khóa 15 phút.
- Phiên đăng nhập dài 14 ngày. Đổi mật khẩu sẽ đăng xuất các thiết bị khác.

## Kiểm thử

```
npm ci
npm test
```

## Trên máy chủ có Nginx Proxy Manager

`docker-compose.server.yml` không mở cổng nào, nối app vào mạng `n8n-docker_proxy-net` và thêm sao lưu mỗi đêm. Trong `.env` đặt:

```
COMPOSE_FILE=docker-compose.yml:docker-compose.server.yml
TRUST_PROXY=2
```

`TRUST_PROXY=2` vì có Cloudflare rồi đến Nginx Proxy Manager. Proxy Host trỏ tới `http://thuchi-app:3000`.

Cập nhật: chép code mới vào thư mục rồi chạy `docker compose up -d --build`.

Phục hồi từ bản sao lưu (ghi đè dữ liệu hiện tại):

```
docker compose stop thuchi-app
docker exec -i thuchi-db pg_restore -U thuchi -d thuchi --clean --if-exists < backup/thuchi-NGAY.dump
docker compose start thuchi-app
```

## Ví và thẻ

- Ví (`cash`) có số dư; thẻ trả sau (`credit`) có số nợ. Bảng `wallets` giữ danh sách, bảng `moves` giữ các lần quẹt thẻ, chuyển tiền và khớp nợ.
- Quẹt thẻ chỉ tăng nợ. Nợ phải trả trong tháng hiện thành một dòng Dự chi cho mỗi thẻ.
- Trả thẻ là một khoản Chi có cột `card`; tiền trả trừ vào khoản đến hạn sớm nhất trước. Cách tính nằm trong `public/ledger.js`.

## Ghi sổ từ ảnh qua Telegram

Gửi ảnh chụp màn hình giao dịch vào nhóm, bot đọc bằng Claude rồi ghi vào sổ, kèm nút Sửa và Hoàn tác. Lời nhắn kèm ảnh, ví dụ "nạp từ VCB", được dùng khi đọc.

- `server/reader.js` đọc ảnh thành bản nháp; `server/intake.js` quyết định ghi, hỏi lại hay bỏ qua, và chống ghi trùng; `server/telegram.js` là phần trò chuyện.
- Bot tự lấy tin từ Telegram, không cần webhook hay mở cổng. Chỉ chạy một bản app cho mỗi mã bot.
- Chỉ nhận ảnh từ `TELEGRAM_CHAT` và `TELEGRAM_USERS`. App không lưu ảnh; ảnh có đi qua Telegram và Anthropic, và DeepSeek khi phải dùng dự phòng.
- Có `DEEPSEEK_API_KEY` thì khi Claude lỗi hoặc hết tiền, DeepSeek đọc thay; khoản đó chỉ được ghi sau khi người dùng xem lại và bấm Ghi.

Trong app cũng gửi ảnh được: Thêm giao dịch, rồi Chụp ảnh hoặc Chọn ảnh (`public/photo.js`, `POST /api/photo`). Chỉ cần `ANTHROPIC_API_KEY`, không cần Telegram. Mỗi tài khoản đọc tối đa 100 ảnh một ngày.

Cài đặt:

1. Tạo bot bằng @BotFather, thêm vào nhóm riêng và cho làm admin.
2. Trên máy chủ chạy `sh scripts/nhap-khoa.sh`, rồi `docker compose up -d --build`.
3. Gõ `/id` trong nhóm, điền `TELEGRAM_CHAT`, `TELEGRAM_USERS`, `BOOK_EMAIL`, `OWNER_NAME` vào `.env`, rồi `docker compose up -d`.

Ngân hàng có cả tài khoản lẫn thẻ trả sau: đặt cột `pair` của hai dòng trong bảng `wallets` trỏ vào nhau thì mỗi lần chuyển tiền sang đó bot đều hỏi lại.

So Claude với DeepSeek trên ảnh thật (khóa chỉ dùng trong lần chạy đó): `node scripts/thu-anh.mjs <thư mục ảnh>`.

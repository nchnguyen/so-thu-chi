CREATE TABLE IF NOT EXISTS users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE,
  password      text NOT NULL,              -- scrypt
  totp          text,                       -- khóa TOTP đã mã hóa AES-256-GCM; NULL = chưa bật 2 lớp
  totp_next     text,                       -- khóa mới đang chờ xác nhận
  totp_last     bigint NOT NULL DEFAULT 0,  -- chặn dùng lại một mã
  recovery      text[] NOT NULL DEFAULT '{}', -- mã dự phòng, chỉ lưu bản băm
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash    text PRIMARY KEY,
  user_id       uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  stage         text NOT NULL CHECK (stage IN ('setup', 'mfa', 'full')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);
CREATE TABLE IF NOT EXISTS passkeys (
  id            text PRIMARY KEY,
  user_id       uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  public_key    text NOT NULL,
  counter       bigint NOT NULL,
  transports    text[] NOT NULL DEFAULT '{}',
  name          text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  used_at       timestamptz
);
CREATE TABLE IF NOT EXISTS challenges (
  key           text PRIMARY KEY,
  challenge     text NOT NULL,
  expires_at    timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS attempts (
  key           text PRIMARY KEY,
  count         int NOT NULL,
  reset_at      timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS items (
  user_id       uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  id            text NOT NULL,
  month         text NOT NULL CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  type          text NOT NULL CHECK (type IN ('chi', 'duchi', 'thu', 'duthu')),
  name          text NOT NULL DEFAULT '',
  amount        text NOT NULL DEFAULT '',   -- đúng như người dùng gõ, vd "1.948.753 + 579.000"
  value         bigint NOT NULL DEFAULT 0,  -- số tiền đã tính, để truy vấn báo cáo
  note          text NOT NULL DEFAULT '',
  fixed         boolean NOT NULL DEFAULT false,
  paid          text CHECK (paid ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  pos           double precision NOT NULL DEFAULT 0,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS items_month ON items (user_id, month);
-- Ví (tiền có sẵn) và thẻ trả sau
CREATE TABLE IF NOT EXISTS wallets (
  user_id       uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  id            text NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('cash', 'credit')),
  name          text NOT NULL DEFAULT '',
  amount        text NOT NULL DEFAULT '',   -- số dư trước mọi giao dịch đã ghi, chỉ dùng cho 'cash'
  value         bigint NOT NULL DEFAULT 0,
  close_day     int CHECK (close_day BETWEEN 1 AND 31),
  due_day       int CHECK (due_day BETWEEN 1 AND 31),
  hidden        boolean NOT NULL DEFAULT false,
  pos           double precision NOT NULL DEFAULT 0,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, id)
);
-- mua: quẹt thẻ trả sau; lech: phần chênh khi khớp nợ; chuyen: chuyển tiền giữa hai ví
CREATE TABLE IF NOT EXISTS moves (
  user_id       uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  id            text NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('mua', 'lech', 'chuyen')),
  date          text NOT NULL CHECK (date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  wallet        text NOT NULL,
  to_wallet     text,
  name          text NOT NULL DEFAULT '',
  amount        text NOT NULL DEFAULT '',
  value         bigint NOT NULL DEFAULT 0,
  due           text CHECK (due ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'), -- tháng phải trả; NULL = tính theo ngày sao kê
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, id)
);
-- wallet: ví nhận hoặc chi tiền; card: khoản chi này là trả nợ cho thẻ nào
ALTER TABLE items ADD COLUMN IF NOT EXISTS wallet text;
ALTER TABLE items ADD COLUMN IF NOT EXISTS card text;
ALTER TABLE moves ADD COLUMN IF NOT EXISTS note text NOT NULL DEFAULT '';
-- pair: tài khoản dễ nhầm ở cùng ngân hàng, vd MB trả sau và MB tài khoản; tiền chuyển vào một trong hai thì luôn hỏi lại
ALTER TABLE wallets ADD COLUMN IF NOT EXISTS pair text;
-- Khoản do AI ghi từ ảnh. id trùng với id của khoản trong items hoặc moves; ref là mã giao dịch, để không ghi trùng
CREATE TABLE IF NOT EXISTS intake (
  user_id       uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  id            text NOT NULL,
  source        text NOT NULL CHECK (source IN ('telegram', 'claude')),
  ref           text,
  time          text CHECK (time ~ '^[0-9]{2}:[0-9]{2}$'),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, id)
);
ALTER TABLE intake DROP CONSTRAINT IF EXISTS intake_source_check;
ALTER TABLE intake ADD CONSTRAINT intake_source_check CHECK (source IN ('telegram', 'claude', 'app'));
CREATE INDEX IF NOT EXISTS intake_ref ON intake (user_id, ref);
-- Trạng thái từng tin của bot Telegram: bản nháp đang chờ trả lời, hoặc khoản đã ghi còn sửa được. Không lưu ảnh
CREATE TABLE IF NOT EXISTS telegram_drafts (
  id            text PRIMARY KEY,
  user_id       uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  data          jsonb NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now()
);

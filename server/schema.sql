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

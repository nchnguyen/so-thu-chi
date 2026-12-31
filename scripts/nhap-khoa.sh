#!/bin/sh
# Nhập mã bot Telegram khóa Claude API và khóa DeepSeek API vào .env. Chữ gõ vào không hiện ra và không nằm trong lịch sử lệnh.
set -eu
cd "$(dirname "$0")/.."
[ -f .env ] || { echo "Chưa có file .env."; exit 1; }
trap 'stty echo 2>/dev/null || true' EXIT INT TERM
ask() { # tên biến, câu hỏi, mẫu hợp lệ
  printf '%s (Enter để giữ như cũ): ' "$2"; stty -echo; IFS= read -r v || true; stty echo; echo
  v=$(printf %s "$v" | tr -d ' \r')
  [ -n "$v" ] || return 0
  printf %s "$v" | grep -Eq "$3" || { echo "Chưa đúng dạng, không lưu $1."; return 0; }
  umask 077; t=$(mktemp .env.XXXXXX); grep -v "^$1=" .env > "$t" || true; printf '%s=%s\n' "$1" "$v" >> "$t"; mv "$t" .env
  echo "Đã lưu $1."
}
ask TELEGRAM_TOKEN "Mã bot Telegram" '^[0-9]+:[A-Za-z0-9_-]{30,}$'
ask ANTHROPIC_API_KEY "Khóa Claude API" '^sk-ant-[A-Za-z0-9_-]{20,}$'
ask DEEPSEEK_API_KEY "Khóa DeepSeek API, để dự phòng" '^sk-[A-Za-z0-9]{20,}$'

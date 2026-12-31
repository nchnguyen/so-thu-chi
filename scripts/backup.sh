#!/bin/sh
# Mỗi ngày một bản, từ 2 giờ sáng (hoặc ngay khi máy bật lại nếu lỡ giờ). Giữ 14 bản mới nhất.
umask 077
while true; do
  f=/backup/thuchi-$(date +%F).dump
  if [ ! -s "$f" ] && { [ "$(date +%H)" -ge 2 ] || [ -z "$(ls /backup/*.dump 2>/dev/null)" ]; }; then
    if pg_dump -Fc -f "$f.tmp" && pg_restore -l "$f.tmp" >/dev/null; then
      mv "$f.tmp" "$f"; echo "$(date '+%F %T') đã sao lưu $f"
      ls -1 /backup/thuchi-*.dump | sort -r | tail -n +15 | xargs -r rm --
    else rm -f "$f.tmp"; echo "$(date '+%F %T') SAO LƯU LỖI"; fi
  fi
  sleep 600
done

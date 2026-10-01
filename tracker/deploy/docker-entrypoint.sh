#!/bin/sh
# Точка входа контейнера КЧ Трекера: понятная ошибка вместо трейсбэка, если
# каталог данных смонтирован без прав на запись, затем exec (python = PID 1,
# сигналы SIGTERM/SIGINT доходят до uvicorn напрямую).
set -eu

# Новые файлы — без доступа «прочим» (бэкапы, экспорт). Базу и её -wal/-shm
# трекер сам создаёт с правами 0600, secret.key — тоже 0600.
umask 027

DATA_DIR="${TRACKER_DATA_DIR:-/data}"

if ! mkdir -p "$DATA_DIR" 2>/dev/null || [ ! -w "$DATA_DIR" ]; then
  uid="$(id -u)"; gid="$(id -g)"
  echo "ОШИБКА: каталог данных $DATA_DIR недоступен на запись пользователю контейнера (uid=$uid)." >&2
  echo "На хосте выполните (рядом с docker-compose.yml):" >&2
  echo "  sudo mkdir -p data backups && sudo chown $uid:$gid data backups" >&2
  exit 78  # EX_CONFIG
fi

exec "$@"

#!/bin/sh
# КЧ Трекер — установка/обновление без Docker: venv + systemd + cron.
#
#   cd tracker && sudo sh deploy/install.sh            # установить или обновить
#   sudo PYTHON=python3.12 sh deploy/install.sh        # другой интерпретатор (нужен ≥ 3.11)
#   sudo sh deploy/install.sh --no-cron                # без ночного бэкапа
#
# Без интернета: положите колёса в tracker/wheels/ (make wheels-host на машине
# с интернетом и ТОЙ ЖЕ версией Python/ОС) — pip поставит только из них.
# Корпоративное зеркало: экспортируйте PIP_INDEX_URL / PIP_TRUSTED_HOST / PIP_CERT
# перед запуском (sudo -E или sudo PIP_INDEX_URL=… sh deploy/install.sh).
#
# Повторный запуск безопасен: обновляет пакет, не трогает настройки и данные.
set -eu

PREFIX="${PREFIX:-/opt/kch-tracker}"
ETC_DIR="${ETC_DIR:-/etc/kch-tracker}"
DATA_DIR="${DATA_DIR:-/var/lib/kch-tracker}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/kch-tracker}"
APP_USER="${APP_USER:-kch}"
PYTHON="${PYTHON:-python3}"
INSTALL_CRON=1
INSTALL_SYSTEMD=1

for arg in "$@"; do
  case "$arg" in
    --no-cron) INSTALL_CRON=0 ;;
    --no-systemd) INSTALL_SYSTEMD=0 ;;
    -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
    *) echo "Неизвестный параметр: $arg" >&2; exit 2 ;;
  esac
done

SRC="$(cd "$(dirname "$0")/.." && pwd)"   # каталог tracker/
[ -f "$SRC/pyproject.toml" ] || { echo "Не найден $SRC/pyproject.toml" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || { echo "Запустите через sudo" >&2; exit 1; }

"$PYTHON" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)' 2>/dev/null || {
  echo "Нужен Python ≥ 3.11 (сейчас: $("$PYTHON" --version 2>&1)). Укажите PYTHON=python3.12" >&2; exit 1; }
"$PYTHON" -c 'import venv, ensurepip' 2>/dev/null || {
  echo "Нет модуля venv/ensurepip: установите пакет python3-venv (Debian/Ubuntu)" >&2; exit 1; }

echo "==> пользователь $APP_USER"
if ! id "$APP_USER" >/dev/null 2>&1; then
  useradd --system --user-group --home-dir "$DATA_DIR" --no-create-home \
          --shell /usr/sbin/nologin "$APP_USER"
fi

echo "==> каталоги"
install -d -m 0755 "$PREFIX"
install -d -m 0750 -o "$APP_USER" -g "$APP_USER" "$DATA_DIR" "$BACKUP_DIR"
install -d -m 0750 -o root -g "$APP_USER" "$ETC_DIR"

echo "==> venv $PREFIX/venv"
[ -x "$PREFIX/venv/bin/python" ] || "$PYTHON" -m venv "$PREFIX/venv"
PIP="$PREFIX/venv/bin/python -m pip"
export PIP_DISABLE_PIP_VERSION_CHECK=1 PIP_NO_CACHE_DIR=1
if ls "$SRC"/wheels/*.whl >/dev/null 2>&1; then
  echo "    офлайн: только из $SRC/wheels (--no-index)"
  $PIP install --upgrade --no-index --find-links="$SRC/wheels" "$SRC"
else
  $PIP install --upgrade "$SRC"
fi
"$PREFIX/venv/bin/python" -c "import kch_tracker; print('    kch_tracker', kch_tracker.__version__)"

echo "==> настройки $ETC_DIR/kch-tracker.env"
if [ ! -f "$ETC_DIR/kch-tracker.env" ]; then
  install -m 0640 -o root -g "$APP_USER" "$SRC/.env.example" "$ETC_DIR/kch-tracker.env"
  echo "    создан из .env.example — задайте TRACKER_PASSWORD и TRACKER_ADMINS"
else
  echo "    уже есть — не трогаю"
fi

# Трекер не стартует без пароля команды / SSO-заголовка (код 2), если это не
# разрешено явно (TRACKER_ALLOW_OPEN=1) и не демо-режим. Проверяем заранее,
# чтобы не запускать сервис, который сразу откажется работать.
access_configured() {
  grep -Eq '^[[:space:]]*(TRACKER_PASSWORD|TRACKER_AUTH_HEADER)=[^[:space:]#]' "$1" \
    || grep -Eiq '^[[:space:]]*(TRACKER_ALLOW_OPEN|TRACKER_DEMO)=(1|true|yes|on)[[:space:]]*$' "$1"
}
ACCESS_OK=1
access_configured "$ETC_DIR/kch-tracker.env" || ACCESS_OK=0

if [ "$INSTALL_SYSTEMD" = 1 ] && command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
  echo "==> systemd"
  sed -e "s#/opt/kch-tracker/venv#$PREFIX/venv#g" \
      -e "s#/var/lib/kch-tracker#$DATA_DIR#g" \
      -e "s#/etc/kch-tracker/kch-tracker.env#$ETC_DIR/kch-tracker.env#g" \
      -e "s#^User=kch#User=$APP_USER#; s#^Group=kch#Group=$APP_USER#" \
      "$SRC/deploy/kch-tracker.service" > /etc/systemd/system/kch-tracker.service
  systemctl daemon-reload
  systemctl enable kch-tracker >/dev/null
  if [ "$ACCESS_OK" = 1 ]; then
    systemctl restart kch-tracker
    sleep 2
    systemctl --no-pager --lines=5 status kch-tracker || true
  else
    echo "    НЕ запускаю: в $ETC_DIR/kch-tracker.env не задан TRACKER_PASSWORD (или TRACKER_AUTH_HEADER)."
    echo "    Задайте его и выполните: sudo systemctl restart kch-tracker"
  fi
else
  echo "==> systemd не найден — запуск вручную:"
  echo "    sudo -u $APP_USER env TRACKER_DATA_DIR=$DATA_DIR $PREFIX/venv/bin/python -m kch_tracker serve"
fi

if [ "$INSTALL_CRON" = 1 ] && [ -d /etc/cron.d ]; then
  echo "==> cron /etc/cron.d/kch-tracker-backup"
  grep -v '^#30 2' "$SRC/deploy/backup.cron" \
    | sed -e "s#/opt/kch-tracker/venv#$PREFIX/venv#g" \
          -e "s#/var/lib/kch-tracker#$DATA_DIR#g" \
          -e "s#/var/backups/kch-tracker#$BACKUP_DIR#g" \
          -e "s#^\(30 2 \* \* \*  \)kch #\1$APP_USER #" \
    > /etc/cron.d/kch-tracker-backup
  chmod 0644 /etc/cron.d/kch-tracker-backup
fi

cat <<EOF

Готово. Дальше:
  1) sudo nano $ETC_DIR/kch-tracker.env   (TRACKER_PASSWORD — обязательно, админы) → sudo systemctl restart kch-tracker
     без пароля/SSO трекер не стартует (код 2, объяснение: journalctl -u kch-tracker)
  2) перенос из Google-таблицы (сервис остановлен):
       sudo systemctl stop kch-tracker
       sudo -u $APP_USER $PREFIX/venv/bin/python -m kch_tracker --data-dir $DATA_DIR import-xlsx /path/Backlog.xlsx
       sudo systemctl start kch-tracker
  3) nginx + HTTPS: deploy/nginx.conf → /etc/nginx/conf.d/kch-tracker.conf
  4) проверка: curl -s http://127.0.0.1:8080/api/health
EOF

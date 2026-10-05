#!/usr/bin/env bash
# КЧ Трекер — установка на внешний сервер (VPS) одной командой.
#
#   sudo bash install-vps.sh --domain tracker.example.ru --email admin@example.ru \
#        [--admins "Аида,Андрей"] [--password '…'] [--import Backlog.xlsx] [--staging]
#   sudo bash install-vps.sh --no-tls [--admins …] [--import …]     # проба без домена, ТОЛЬКО HTTP
#   sudo bash install-vps.sh                                         # обновление (из нового архива)
#
# Параметры:
#   --domain ИМЯ       домен или поддомен трекера; его A-запись должна указывать на этот сервер
#   --email АДРЕС      почта для Let's Encrypt (письма об истечении сертификата)
#   --admins "А,Б"     администраторы трекера (имена через запятую, как в списке исполнителей);
#                      не задано — администраторы все
#   --password '…'     общий пароль команды (от 12 символов, без пробелов, кавычек, \ ` $);
#                      не задано — сгенерируется надёжный пароль и будет показан один раз в конце
#   --import ФАЙЛ      выгрузка Google-таблицы (.xlsx): сначала пробный разбор с отчётом, затем
#                      импорт с ЗАМЕНОЙ всех задач (перед заменой делается бэкап базы)
#   --no-tls           без HTTPS, только HTTP на порту 80 (адрес — IP сервера). Пароль и данные
#                      идут по сети открытым текстом — только для первой пробы!
#   --staging          тестовый сертификат Let's Encrypt (браузер ему не доверяет) — для проверок,
#                      чтобы не упереться в лимиты Let's Encrypt
#   --skip-dns-check   не проверять, что домен указывает на этот сервер
#   --render ЧТО       только показать сгенерированный файл, ничего не меняя:
#                      nginx | nginx-acme | unit | cron (для проверки и тестов)
#   -h, --help         эта справка
#
# Поддерживаются Ubuntu 24.04 LTS и Debian 12 (x86_64). Повторный запуск = обновление: данные,
# настройки и пароль сохраняются, приложение ставится из нового архива, сервис перезапускается.
# Журнал установки: /var/log/kch-tracker-install.log (пароль туда не пишется).

# Запуск через sh/dash: дальше синтаксис bash — объясняем и выходим.
if [ -z "${BASH_VERSION:-}" ]; then
  echo "Запустите через bash: sudo bash install-vps.sh …" >&2
  exit 2
fi

set -Eeuo pipefail
umask 022
export LC_ALL=C.UTF-8 LANG=C.UTF-8

# ─── постоянные пути (как в deploy/kch-tracker.service и deploy/install.sh) ──────────────────
APP_USER=kch
PREFIX=/opt/kch-tracker
VENV=$PREFIX/venv
DATA_DIR=/var/lib/kch-tracker
BACKUP_DIR=/var/backups/kch-tracker
ETC_DIR=/etc/kch-tracker
ENV_FILE=$ETC_DIR/kch-tracker.env
STATE_FILE=$ETC_DIR/install.conf
UNIT_FILE=/etc/systemd/system/kch-tracker.service
NGINX_SITE=/etc/nginx/conf.d/kch-tracker.conf
ACME_ROOT=/var/www/kch-acme
LE_LIVE=/etc/letsencrypt/live
LE_HOOK=/etc/letsencrypt/renewal-hooks/deploy/kch-tracker-reload-nginx
CRON_FILE=/etc/cron.d/kch-tracker-backup
FAIL2BAN_JAIL=/etc/fail2ban/jail.d/kch-tracker.local
AUTO_UPGRADES=/etc/apt/apt.conf.d/20auto-upgrades
LOG_FILE=/var/log/kch-tracker-install.log
APP_PORT=8080
BACKUP_CRON_TIME="30 3"     # cron «минута час»: 03:30 по времени сервера
BACKUP_HHMM="03:30"
BACKUP_KEEP=30
TRACKER_TZ_DEFAULT=Europe/Moscow

# nftables — им fail2ban в Ubuntu 24.04 / Debian 12 блокирует адреса (banaction = nftables);
# python3-systemd — чтение журнала SSH из journald (backend = systemd).
PACKAGES=(nginx certbot python3-certbot-nginx python3-venv python3-systemd sqlite3 ufw fail2ban
          nftables unattended-upgrades cron openssl ca-certificates curl iproute2 procps)

# Тестовый режим (только для проверки в контейнере, НЕ для настоящего сервера):
# без systemctl/ufw/fail2ban/настоящего certbot; приложение запускается той же командой, что
# в юните, вместо Let's Encrypt — самоподписанный сертификат, nginx настраивается как в бою.
TEST_MODE=${KCH_INSTALL_TEST:-0}
TEST_SKIP_APT=0
[ "$TEST_MODE" = 1 ] && TEST_SKIP_APT=${KCH_INSTALL_TEST_SKIP_APT:-0}
# ТЕСТ + свой ACME-сервер (Pebble — тестовый сервер Let's Encrypt): настоящие проверка DNS и
# certbot --webroot против него вместо самоподписанного сертификата.
TEST_ACME_SERVER=""
[ "$TEST_MODE" = 1 ] && TEST_ACME_SERVER=${KCH_INSTALL_TEST_ACME_SERVER:-}
TEST_PIDFILE=/run/kch-tracker-test.pid
TEST_APP_LOG=/var/log/kch-tracker-test-app.log

# ─── параметры ───────────────────────────────────────────────────────────────────────────────
ARG_DOMAIN=""
ARG_EMAIL=""
ARG_ADMINS=""
ADMINS_SET=0
ARG_PASSWORD=""
PASSWORD_SET=0
IMPORT_FILE=""
ARG_NO_TLS=0
ARG_STAGING=0
SKIP_DNS_CHECK=0
RENDER=""

# ─── состояние этого запуска ─────────────────────────────────────────────────────────────────
DOMAIN=""
EMAIL=""
TLS=1
STAGING=0
MODE=install                # install | update
PREV_COMPLETED=0
TEAM_PASSWORD=""            # только: write_env → файл настроек, итоговая сводка (терминал)
SHOW_PASSWORD=0
CURRENT_STEP="подготовка"
STEP_NO=0
WARNINGS=()
LOGGING=0
TEE_PID=""
SELF_DIR=""
LAYOUT=""
TEMPLATES=""
WHEELS=""
SRC_DIR=""
VERSION=""
PYTHON=""

# ─── вывод ───────────────────────────────────────────────────────────────────────────────────
say()  { printf '%s\n' "$*"; }
info() { printf '    %s\n' "$*"; }
step() {
  STEP_NO=$((STEP_NO + 1))
  CURRENT_STEP=$*
  printf '\n==> [%d] %s\n' "$STEP_NO" "$*"
}
warn() {
  printf '\n  ВНИМАНИЕ: %s\n\n' "$*" >&2
  WARNINGS+=("$*")
}
die() {
  printf '\nОШИБКА: %s\n' "$*" >&2
  exit 1
}

# Справка — шапка этого файла (комментарий до первой пустой строки).
usage() { awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "${BASH_SOURCE[0]}"; }

on_err() {
  local code=$1 line=$2
  printf '\n(команда завершилась с кодом %s, строка %s скрипта)\n' "$code" "$line" >&2
}

on_exit() {
  local code=$?
  if [ "$code" -ne 0 ] && [ -z "$RENDER" ]; then
    nginx_rollback || true
    {
      printf '\nУстановка не завершена (шаг: «%s», код %s).\n' "$CURRENT_STEP" "$code"
      if [ "$LOGGING" = 1 ]; then
        printf 'Подробный журнал: %s\n' "$LOG_FILE"
      fi
      printf 'Исправьте причину и запустите ту же команду ещё раз — повторный запуск безопасен:\n'
      printf 'данные, настройки и пароль сохраняются.\n'
    } >&2
  fi
}
trap 'on_err $? $LINENO' ERR
trap on_exit EXIT

# Аргументы для журнала — без пароля.
masked_args() {
  local out=() hide=0 a
  for a in "$@"; do
    if [ "$hide" = 1 ]; then out+=("********"); hide=0; continue; fi
    case "$a" in
      --password) out+=("$a"); hide=1 ;;
      --password=*) out+=("--password=********") ;;
      *) out+=("$a") ;;
    esac
  done
  printf '%s ' "${out[@]}"
}

need_value() {
  [ "$#" -ge 2 ] || die "У параметра $1 нет значения. Справка: bash install-vps.sh --help"
}

parse_args() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --domain) need_value "$@"; ARG_DOMAIN=$2; shift 2 ;;
      --domain=*) ARG_DOMAIN=${1#*=}; shift ;;
      --email) need_value "$@"; ARG_EMAIL=$2; shift 2 ;;
      --email=*) ARG_EMAIL=${1#*=}; shift ;;
      --admins) need_value "$@"; ARG_ADMINS=$2; ADMINS_SET=1; shift 2 ;;
      --admins=*) ARG_ADMINS=${1#*=}; ADMINS_SET=1; shift ;;
      --password) need_value "$@"; ARG_PASSWORD=$2; PASSWORD_SET=1; shift 2 ;;
      --password=*) ARG_PASSWORD=${1#*=}; PASSWORD_SET=1; shift ;;
      --import) need_value "$@"; IMPORT_FILE=$2; shift 2 ;;
      --import=*) IMPORT_FILE=${1#*=}; shift ;;
      --no-tls) ARG_NO_TLS=1; shift ;;
      --staging) ARG_STAGING=1; shift ;;
      --skip-dns-check) SKIP_DNS_CHECK=1; shift ;;
      --render) need_value "$@"; RENDER=$2; shift 2 ;;
      --render=*) RENDER=${1#*=}; shift ;;
      -h|--help) usage; exit 0 ;;
      *) printf 'Неизвестный параметр: %s\nСправка: bash install-vps.sh --help\n' "$1" >&2; exit 2 ;;
    esac
  done
}

# ─── где лежат шаблоны и колёса ──────────────────────────────────────────────────────────────
# Архив (scripts/build_vps_bundle.sh):  install-vps.sh, README.md, templates/, wheels/, SHA256SUMS
# Репозиторий:                          tracker/deploy/vps/install-vps.sh, шаблоны в tracker/deploy/
locate_bundle() {
  SELF_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
  if [ -f "$SELF_DIR/templates/nginx.conf" ]; then
    LAYOUT=bundle
    TEMPLATES=$SELF_DIR/templates
    WHEELS=$SELF_DIR/wheels
    if [ -f "$SELF_DIR/VERSION" ]; then
      VERSION=$(tr -d '[:space:]' < "$SELF_DIR/VERSION")
    fi
    if [ -z "$VERSION" ]; then
      local whl
      for whl in "$WHEELS"/kch_tracker-*.whl; do
        [ -f "$whl" ] || continue
        VERSION=$(basename "$whl" | cut -d- -f2)
      done
    fi
  elif [ -f "$SELF_DIR/../nginx.conf" ] && [ -f "$SELF_DIR/../../pyproject.toml" ]; then
    LAYOUT=repo
    TEMPLATES=$(cd "$SELF_DIR/.." && pwd)
    SRC_DIR=$(cd "$SELF_DIR/../.." && pwd)
    WHEELS=$SRC_DIR/wheels
    VERSION=$(sed -n 's/^version *= *"\(.*\)"/\1/p' "$SRC_DIR/pyproject.toml" | head -n 1)
  else
    die "Рядом с install-vps.sh нет каталога templates/ — распакуйте архив целиком и запускайте из него."
  fi
  local t
  for t in nginx.conf kch-tracker.service backup.cron; do
    [ -f "$TEMPLATES/$t" ] || die "Не найден шаблон $TEMPLATES/$t — архив неполный, распакуйте его заново."
  done
}

# ─── генерация файлов (используется и в --render) ────────────────────────────────────────────
nginx_version() {
  if [ -n "${KCH_NGINX_VERSION:-}" ]; then
    printf '%s\n' "$KCH_NGINX_VERSION"
  elif command -v nginx >/dev/null 2>&1; then
    nginx -v 2>&1 | sed -n 's#.*nginx/\([0-9][0-9.]*\).*#\1#p'
  else
    printf '1.24.0\n'
  fi
}

# «listen … http2» устарело с nginx 1.25.1 (там «http2 on;»). Debian 12 — 1.22, Ubuntu 24.04 — 1.24.
nginx_http2_directive() {
  local v
  v=$(nginx_version)
  if [ -n "$v" ] && [ "$(printf '%s\n%s\n' "1.25.1" "$v" | sort -V | head -n 1)" = "1.25.1" ]; then
    echo 1
  else
    echo 0
  fi
}

has_global_ipv6() {
  if [ -n "${KCH_IPV6:-}" ]; then
    [ "$KCH_IPV6" = 1 ]
    return
  fi
  [ -r /proc/net/if_inet6 ] && awk '$4 == "00" { f = 1 } END { exit !f }' /proc/net/if_inet6
}

render_header() {
  local what=$1
  cat <<EOF
# КЧ Трекер — nginx для внешнего сервера (VPS): $what.
# Создано install-vps.sh из шаблона deploy/nginx.conf (версия трекера ${VERSION:-?}).
# Файл ПЕРЕЗАПИСЫВАЕТСЯ при каждом запуске install-vps.sh (обновлении); предыдущая версия
# сохраняется в $ETC_DIR/nginx-kch-tracker.conf.prev. После ручной правки:
#   sudo nginx -t && sudo systemctl reload nginx

EOF
}

# Полный конфиг из deploy/nginx.conf: домен, сертификат Let's Encrypt, проверка Let's Encrypt на
# порту 80. В режиме --no-tls — один сервер на порту 80 без TLS/HSTS. Вариант «под подпутём»
# и шапка шаблона (про внутренний УЦ) выбрасываются.
render_nginx() {
  local mode=$1 domain=${DOMAIN:-} ipv6=0 h2new hsts=31536000 what
  has_global_ipv6 && ipv6=1
  h2new=$(nginx_http2_directive)
  [ "$STAGING" = 1 ] && hsts=300
  if [ "$mode" = tls ]; then
    [ -n "$domain" ] || die "Для HTTPS нужен --domain"
    what="HTTPS (Let's Encrypt), домен $domain"
  else
    what="ТОЛЬКО HTTP без шифрования (--no-tls)${domain:+, домен $domain}"
  fi
  render_header "$what"
  awk -v mode="$mode" -v domain="$domain" -v ipv6="$ipv6" -v h2new="$h2new" -v hsts="$hsts" \
      -v acme="$ACME_ROOT" -v live="$LE_LIVE" '
    function opens(s,   t) { t = s; sub(/#.*/, "", t); return gsub(/\{/, "{", t) }
    function closes(s,  t) { t = s; sub(/#.*/, "", t); return gsub(/\}/, "}", t) }
    function sname() { return (domain != "") ? domain : "_" }
    BEGIN { emit = 0; depth = 0; srv = 0; insub = 0; inhsts = 0; seen_listen = 0 }
    !emit && /^upstream kch_tracker[ \t]*\{/ { emit = 1; f_upstream = 1 }
    !emit { next }
    /── BEGIN sub-path/ { insub = 1; next }
    insub { if (/── END sub-path/) insub = 0; next }
    depth == 0 && /^# ─── HTTP → HTTPS/ {
      if (mode == "tls") print "# ─── HTTP: проверка Let'"'"'s Encrypt (выпуск и продление) + переадресация на HTTPS ───"
      next
    }
    depth == 0 && /^# ─── HTTPS/ {
      if (mode == "tls") print; else print "# ─── HTTP (без шифрования: install-vps.sh --no-tls) ───"
      next
    }
    depth == 0 && /^server[ \t]*\{/ { srv++ }
    {
      line = $0
      d0 = depth
      depth += opens(line) - closes(line)
    }
    # первый server — переадресация HTTP → HTTPS
    srv == 1 && (d0 > 0 || depth > 0) {
      if (mode != "tls") next
      if (line ~ /^[ \t]*listen 80;/) { print "    listen 80 default_server;"; next }
      if (line ~ /^[ \t]*#listen \[::\]:80;/) {
        if (ipv6) print "    listen [::]:80 default_server;"; else print line
        next
      }
      if (line ~ /^[ \t]*server_name /) { print "    server_name " domain ";"; f_name1 = 1; next }
      if (line ~ /^[ \t]*return 301 https:/) {
        print "    # Проверка Let'"'"'s Encrypt (certbot --webroot): выпуск и продление сертификата."
        print "    location ^~ /.well-known/acme-challenge/ {"
        print "        root " acme ";"
        print "        default_type text/plain;"
        print "        try_files $uri =404;"
        print "    }"
        print ""
        print "    location / {"
        print "        return 301 https://" domain "$request_uri;"
        print "    }"
        f_redirect = 1
        next
      }
      print line
      next
    }
    srv == 1 && mode != "tls" { next }
    # второй server — сам трекер
    srv == 2 && (d0 > 0 || depth > 0) {
      if (!seen_listen && line ~ /^[ \t]*#/) { if (mode == "tls") print line; next }
      if (line ~ /^[ \t]*listen 443 ssl http2;/) {
        seen_listen = 1; f_listen = 1
        if (mode == "tls") {
          if (h2new) { print "    listen 443 ssl;"; print "    http2 on;" } else print line
        } else print "    listen 80 default_server;"
        next
      }
      if (line ~ /^[ \t]*#listen \[::\]:443/) {
        if (ipv6 && mode == "tls") print (h2new ? "    listen [::]:443 ssl;" : "    listen [::]:443 ssl http2;")
        else if (ipv6) print "    listen [::]:80 default_server;"
        else if (mode == "tls") print line
        next
      }
      if (line ~ /^[ \t]*server_name /) { print "    server_name " ((mode == "tls") ? domain : sname()) ";"; f_name2 = 1; next }
      if (line ~ /^[ \t]*# Сертификат сервера/) {
        if (mode == "tls") print "    # Сертификат Let'"'"'s Encrypt: certbot продлевает его сам (certbot.timer), nginx перечитывает его после продления."
        next
      }
      if (line ~ /^[ \t]*ssl_certificate[ \t]/) {
        f_cert = 1
        if (mode == "tls") print "    ssl_certificate     " live "/" domain "/fullchain.pem;"
        next
      }
      if (line ~ /^[ \t]*ssl_certificate_key[ \t]/) {
        f_key = 1
        if (mode == "tls") print "    ssl_certificate_key " live "/" domain "/privkey.pem;"
        next
      }
      if (line ~ /^[ \t]*ssl_/) { if (mode == "tls") print line; next }
      if (line ~ /^[ \t]*# HSTS:/) {
        inhsts = 1
        if (mode == "tls") {
          print "    # HSTS: браузер ходит на этот адрес только по HTTPS (cookie сессии не уйдёт по открытому"
          print "    # HTTP даже по старой ссылке http://…). Сертификат Let'"'"'s Encrypt доверенный на всех"
          print "    # устройствах. add_header в location перекрывает этот — он повторён в @kch_login_429."
        }
        next
      }
      if (inhsts && line ~ /^[ \t]*#/) next
      if (line ~ /add_header Strict-Transport-Security/) {
        inhsts = 0; f_hsts = 1
        if (mode == "tls") { sub(/max-age=[0-9]+/, "max-age=" hsts, line); print line }
        next
      }
      print line
      next
    }
    { print }
    END {
      if (!f_upstream || !f_listen || !f_name2 || !f_cert || !f_key || !f_hsts || (mode == "tls" && (!f_name1 || !f_redirect))) {
        print "render_nginx: шаблон deploy/nginx.conf изменился — не найдены ожидаемые строки" > "/dev/stderr"
        exit 3
      }
    }
  ' "$TEMPLATES/nginx.conf" | cat -s
}

# Временный конфиг до выпуска сертификата: только проверка Let's Encrypt на порту 80.
render_nginx_acme() {
  local listen6=""
  has_global_ipv6 && listen6="    listen [::]:80 default_server;"
  render_header "ВРЕМЕННЫЙ — сертификат ещё не выпущен, работает только проверка Let's Encrypt"
  cat <<EOF
server {
    listen 80 default_server;
${listen6:+$listen6
}    server_name ${DOMAIN:-_};
    charset utf-8;

    location ^~ /.well-known/acme-challenge/ {
        root $ACME_ROOT;
        default_type text/plain;
        try_files \$uri =404;
    }

    location / {
        default_type text/plain;
        return 503 "КЧ Трекер: идёт настройка HTTPS, откройте адрес через несколько минут.\n";
    }
}
EOF
}

# systemd-юнит — deploy/kch-tracker.service с путями этой установки (они совпадают со штатными).
render_unit() {
  printf '# Установлено install-vps.sh из deploy/kch-tracker.service (перезаписывается при обновлении).\n'
  sed -e "s#/opt/kch-tracker/venv#$VENV#g" \
      -e "s#/var/lib/kch-tracker#$DATA_DIR#g" \
      -e "s#/etc/kch-tracker/kch-tracker.env#$ENV_FILE#g" \
      -e "s#^User=kch\$#User=$APP_USER#; s#^Group=kch\$#Group=$APP_USER#" \
      "$TEMPLATES/kch-tracker.service"
}

# cron — строка «venv» из deploy/backup.cron, время 03:30, пути этой установки.
render_cron() {
  local line
  line=$(grep -E '^[0-9]+ [0-9]+ \* \* \*[[:space:]]+kch[[:space:]].*kch_tracker.* backup ' "$TEMPLATES/backup.cron" | head -n 1) \
    || die "В шаблоне backup.cron не найдена строка бэкапа"
  line=$(printf '%s\n' "$line" | sed -E \
      -e "s#^[0-9]+ [0-9]+ #$BACKUP_CRON_TIME #" \
      -e "s#/opt/kch-tracker/venv#$VENV#g" \
      -e "s#/var/lib/kch-tracker#$DATA_DIR#g" \
      -e "s#/var/backups/kch-tracker#$BACKUP_DIR#g" \
      -e "s#--keep [0-9]+#--keep $BACKUP_KEEP#")
  cat <<EOF
# КЧ Трекер — ночной бэкап базы (онлайн, сервер не останавливается).
# Установлено install-vps.sh из deploy/backup.cron (перезаписывается при обновлении).
# Время — $BACKUP_HHMM по часам сервера (timedatectl). Хранятся $BACKUP_KEEP последних файлов.
# Итог и ошибки: journalctl -t kch-tracker-backup
SHELL=/bin/sh
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

$line
EOF
}

do_render() {
  case "$RENDER" in
    nginx)
      DOMAIN=$(normalize_domain "$ARG_DOMAIN")
      TLS=1; [ "$ARG_NO_TLS" = 1 ] && TLS=0
      STAGING=$ARG_STAGING
      if [ "$TLS" = 1 ]; then render_nginx tls; else render_nginx http; fi ;;
    nginx-acme) DOMAIN=$(normalize_domain "$ARG_DOMAIN"); render_nginx_acme ;;
    unit) render_unit ;;
    cron) render_cron ;;
    *) die "--render: ожидается nginx, nginx-acme, unit или cron" ;;
  esac
}

# ─── проверки ────────────────────────────────────────────────────────────────────────────────
normalize_domain() {
  local d=$1
  d=$(printf '%s' "$d" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')   # латиница; кириллицу приведёт idna
  d=${d#http://}; d=${d#https://}; d=${d%%/*}; d=${d%.}
  [ -n "$d" ] || { printf ''; return 0; }
  if printf '%s' "$d" | LC_ALL=C grep -q '[^ -~]'; then
    # кириллический домен (трекер.компания.рф) → punycode
    d=$(python3 -c 'import sys; print(sys.argv[1].encode("idna").decode())' "$d" 2>/dev/null) \
      || die "Не удалось перевести домен в punycode. Укажите его латиницей (xn--…)."
  fi
  d=$(printf '%s' "$d" | tr '[:upper:]' '[:lower:]')
  if ! printf '%s\n' "$d" | grep -Eq '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$'; then
    die "Похоже, «$1» — не доменное имя. Пример: --domain tracker.example.ru"
  fi
  printf '%s\n' "$d"
}

require_root() {
  [ "$(id -u)" -eq 0 ] || die "Нужны права администратора: запустите через sudo — sudo bash install-vps.sh …"
}

# Поле из /etc/os-release (без source: файл задаёт и VERSION, и другие общие имена).
os_release() {
  [ -r /etc/os-release ] || return 0
  awk -F= -v k="$1" '$1 == k { v = substr($0, length(k) + 2); gsub(/^"|"$/, "", v); print v; exit }' /etc/os-release
}

check_os() {
  step "Проверка системы"
  local id ver pretty
  id=$(os_release ID)
  ver=$(os_release VERSION_ID)
  pretty=$(os_release PRETTY_NAME)
  case "$id:$ver" in
    ubuntu:24.04|debian:12) info "ОС: $pretty" ;;
    ubuntu:22.04|ubuntu:20.04|debian:11|debian:10)
      local py=3.10
      case "$ver" in 20.04) py=3.8 ;; 11) py=3.9 ;; 10) py=3.7 ;; esac
      die "Сейчас $pretty: в ней Python $py, а трекеру нужен 3.11 или новее. Переустановите сервер на Ubuntu 24.04 LTS (в панели провайдера: «Переустановить ОС» / «Сменить образ») и запустите установку снова." ;;
    *)
      die "Поддерживаются только Ubuntu 24.04 LTS и Debian 12 (сейчас: ${pretty:-неизвестная система}). Выберите при заказе сервера Ubuntu 24.04 или Debian 12." ;;
  esac
  local arch
  arch=$(uname -m)
  [ "$arch" = x86_64 ] || die "Архитектура $arch не поддерживается: в архиве колёса Python для x86_64 (amd64). Выберите обычный сервер x86_64, не ARM."
  command -v dpkg >/dev/null 2>&1 || die "Не найден dpkg — это не Debian/Ubuntu?"
  if [ "$TEST_MODE" = 1 ]; then
    warn "ТЕСТОВЫЙ РЕЖИМ (KCH_INSTALL_TEST=1): без systemd/ufw/fail2ban, самоподписанный сертификат. Не для настоящего сервера!"
  fi
}

verify_bundle() {
  [ "$LAYOUT" = bundle ] || return 0
  [ -f "$SELF_DIR/SHA256SUMS" ] || return 0
  step "Проверка целостности архива"
  if (cd "$SELF_DIR" && sha256sum --quiet --strict -c SHA256SUMS); then
    info "все файлы совпадают с SHA256SUMS"
  else
    die "Файлы архива повреждены или изменены (не совпадают с SHA256SUMS). Загрузите архив на сервер заново и распакуйте в пустой каталог."
  fi
}

check_resources() {
  local mem_kb free_kb
  mem_kb=$(awk '/^MemTotal:/ { print $2 }' /proc/meminfo 2>/dev/null || echo 0)
  if [ "${mem_kb:-0}" -gt 0 ] && [ "$mem_kb" -lt 900000 ]; then
    warn "Памяти $((mem_kb / 1024)) МБ — меньше 1 ГБ. Трекер запустится, но лучше 2 ГБ."
  fi
  free_kb=$(df -Pk / | awk 'NR == 2 { print $4 }')
  if [ "${free_kb:-0}" -lt 2000000 ]; then
    warn "Свободно на диске $((free_kb / 1024)) МБ — меньше 2 ГБ. Для базы и бэкапов лучше 20 ГБ и больше."
  fi
}

state_get() {
  [ -f "$STATE_FILE" ] || return 0
  awk -v k="$1" 'index($0, k "=") == 1 { sub(/^[^=]*=/, ""); v = $0 } END { if (v != "") print v }' "$STATE_FILE"
}

env_get() {
  [ -f "$ENV_FILE" ] || return 0
  awk -v k="$1" 'index($0, k "=") == 1 { sub(/^[^=]*=/, ""); v = $0 } END { print v }' "$ENV_FILE" \
    | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//'
}

# Значения для файла настроек systemd: без переводов строк, кавычек, \ ` $ (иначе systemd
# прочтёт значение не так, как написано).
check_env_value() {
  local what=$1 value=$2
  case "$value" in
    *$'\n'*|*$'\r'*|*\"*|*\'*|*\\*|*\`*|*\$*)
      die "$what: нельзя использовать перевод строки, кавычки, \\, \` и \$." ;;
  esac
}

# --admins, --password, --import. Сообщения об ошибках никогда не содержат сам пароль.
validate_inputs() {
  if [ "$ADMINS_SET" = 1 ]; then
    check_env_value "--admins" "$ARG_ADMINS"
    ARG_ADMINS=$(printf '%s' "$ARG_ADMINS" | awk -F',' '{ for (i = 1; i <= NF; i++) { gsub(/^[ \t]+|[ \t]+$/, "", $i); if ($i != "") { printf "%s%s", sep, $i; sep = "," } } }')
  fi
  if [ "$PASSWORD_SET" = 1 ]; then
    check_env_value "--password" "$ARG_PASSWORD"
    case "$ARG_PASSWORD" in
      *[[:space:]]*) die "--password: пароль без пробелов, пожалуйста." ;;
    esac
    [ "${#ARG_PASSWORD}" -ge 12 ] \
      || die "--password: слишком короткий пароль (нужно не меньше 12 символов). Сервер открыт в интернет — либо придумайте длиннее, либо не указывайте --password: установщик сгенерирует надёжный."
  fi
  if [ -n "$IMPORT_FILE" ]; then
    [ -f "$IMPORT_FILE" ] || die "Файл для импорта не найден: $IMPORT_FILE"
    IMPORT_FILE=$(cd "$(dirname "$IMPORT_FILE")" && printf '%s/%s' "$(pwd)" "$(basename "$IMPORT_FILE")")
    case "$IMPORT_FILE" in
      *.xlsx|*.XLSX) ;;
      *) die "Для импорта нужен файл .xlsx: в Google-таблице «Файл → Скачать → Microsoft Excel (.xlsx)»." ;;
    esac
  fi
}

resolve_settings() {
  step "Параметры установки"
  if [ -f "$STATE_FILE" ] || [ -f "$ENV_FILE" ]; then MODE=update; fi
  [ "$(state_get COMPLETED)" = 1 ] && PREV_COMPLETED=1

  local prev_domain prev_email prev_tls
  prev_domain=$(state_get DOMAIN)
  prev_email=$(state_get EMAIL)
  prev_tls=$(state_get TLS)

  DOMAIN=$(normalize_domain "$ARG_DOMAIN")
  [ -n "$DOMAIN" ] || DOMAIN=$prev_domain
  EMAIL=${ARG_EMAIL:-$prev_email}
  STAGING=$ARG_STAGING

  if [ "$ARG_NO_TLS" = 1 ]; then
    TLS=0
  elif [ -n "$ARG_DOMAIN" ]; then
    TLS=1
  elif [ -n "$prev_tls" ]; then
    TLS=$prev_tls
  else
    TLS=1
  fi
  if [ "$TLS" = 1 ] && [ "$ARG_STAGING" = 0 ] && [ -z "$ARG_DOMAIN" ] && [ "$(state_get STAGING)" = 1 ]; then
    STAGING=1   # обновление установки с тестовым сертификатом: остаёмся на нём, пока не попросят иначе
  fi

  if [ "$TLS" = 1 ]; then
    if [ -z "$DOMAIN" ]; then
      die "Укажите домен: --domain tracker.example.ru (его A-запись должна указывать на IP этого сервера).
       Нет домена? Для первой пробы можно без HTTPS: --no-tls (адрес — IP сервера, пароль идёт открытым текстом)."
    fi
    [ -n "$EMAIL" ] || die "Укажите почту для Let's Encrypt: --email admin@example.ru (на неё придёт письмо, если сертификат не продлится)."
    printf '%s\n' "$EMAIL" | grep -Eq '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' \
      || die "Похоже, «$EMAIL» — не адрес почты."
  fi

  validate_inputs

  if [ "$MODE" = update ]; then info "режим: ОБНОВЛЕНИЕ (данные, настройки и пароль сохраняются)"; else info "режим: новая установка"; fi
  info "версия трекера: ${VERSION:-?}"
  if [ "$TLS" = 1 ]; then
    info "адрес: https://$DOMAIN"
    [ "$STAGING" = 1 ] && info "сертификат: ТЕСТОВЫЙ Let's Encrypt (--staging) — браузер будет ругаться, это ожидаемо"
  else
    info "адрес: http://${DOMAIN:-<IP сервера>} — БЕЗ шифрования (--no-tls)"
    printf '\n  !!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!\n' >&2
    printf '  !!  БЕЗ HTTPS: пароль команды и все задачи пойдут по интернету ОТКРЫТЫМ\n' >&2
    printf '  !!  ТЕКСТОМ — их может прочитать любой на пути (Wi-Fi в кафе, провайдер).\n' >&2
    printf '  !!  Только для первой пробы, без настоящих данных. На телефон приложение\n' >&2
    printf '  !!  не установится. Домен появится — запустите с --domain и --email.\n' >&2
    printf '  !!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!\n\n' >&2
    WARNINGS+=("Режим --no-tls: пароль и данные передаются без шифрования. Только для пробы.")
  fi
  if [ -n "$prev_domain" ] && [ -n "$DOMAIN" ] && [ "$prev_domain" != "$DOMAIN" ]; then
    info "домен меняется: $prev_domain → $DOMAIN"
  fi
  save_state 0
}

save_state() {
  local completed=$1 installed_at
  installed_at=$(state_get INSTALLED_AT)
  [ -n "$installed_at" ] || installed_at=$(date -Is)
  [ -d "$ETC_DIR" ] || install -d -m 0750 -o root -g root "$ETC_DIR"   # группу kch даст create_user_and_dirs
  local tmp
  tmp=$(mktemp "$ETC_DIR/.install.conf.XXXXXX")
  {
    printf '# КЧ Трекер — параметры установки (install-vps.sh). Секретов здесь нет.\n'
    printf 'DOMAIN=%s\n' "$DOMAIN"
    printf 'EMAIL=%s\n' "$EMAIL"
    printf 'TLS=%s\n' "$TLS"
    printf 'STAGING=%s\n' "$STAGING"
    printf 'VERSION=%s\n' "$VERSION"
    printf 'INSTALLED_AT=%s\n' "$installed_at"
    printf 'UPDATED_AT=%s\n' "$(date -Is)"
    if [ "$completed" = 1 ] || [ "$PREV_COMPLETED" = 1 ]; then printf 'COMPLETED=1\n'; else printf 'COMPLETED=0\n'; fi
  } > "$tmp"
  chmod 0640 "$tmp"
  mv -f "$tmp" "$STATE_FILE"
}

# ─── пакеты ──────────────────────────────────────────────────────────────────────────────────
apt_get() {
  DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a NEEDRESTART_SUSPEND=1 \
    apt-get -y -q -o DPkg::Lock::Timeout=600 \
      -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold "$@"
}

install_packages() {
  step "Системные пакеты"
  if [ "$TEST_SKIP_APT" = 1 ]; then
    info "ТЕСТ: apt пропущен (KCH_INSTALL_TEST_SKIP_APT=1)"
  else
    local missing=() p
    for p in "${PACKAGES[@]}"; do
      [ "$(dpkg-query -W -f='${db:Status-Status}' "$p" 2>/dev/null || true)" = installed ] || missing+=("$p")
    done
    if [ "${#missing[@]}" -eq 0 ]; then
      info "все нужные пакеты уже установлены"
    else
      info "ставлю: ${missing[*]}"
      if apt_get update && apt_get install "${missing[@]}"; then
        info "пакеты установлены"
      elif [ "$MODE" = update ]; then
        # обновление трекера не должно зависеть от зеркала пакетов: всё основное уже стоит
        warn "Не удалось доустановить пакеты (${missing[*]}): нет доступа к репозиторию? Обновляю трекер дальше; позже выполните: sudo apt-get install ${missing[*]}"
      else
        die "Не удалось установить пакеты: ${missing[*]}. Проверьте доступ сервера в интернет (подробности выше) и повторите через пару минут — возможно, сейчас идут автоматические обновления."
      fi
    fi
  fi
  PYTHON=""
  local cand
  for cand in /usr/bin/python3 "$(command -v python3 2>/dev/null || true)"; do
    [ -n "$cand" ] && [ -x "$cand" ] || continue
    if "$cand" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)' 2>/dev/null; then
      PYTHON=$cand; break
    fi
  done
  [ -n "$PYTHON" ] || die "Не найден Python 3.11+ (python3). На Ubuntu 24.04 / Debian 12 он есть в системе — проверьте установку пакета python3."
  "$PYTHON" -c 'import venv, ensurepip' 2>/dev/null \
    || die "Нет модуля venv/ensurepip: установите пакет python3-venv (sudo apt install python3-venv) и повторите."
  info "Python: $("$PYTHON" -V 2>&1) ($PYTHON)"
  command -v nginx >/dev/null 2>&1 || die "nginx не установлен (пакет nginx)."
  info "nginx: $(nginx_version)"
}

# ─── порты ───────────────────────────────────────────────────────────────────────────────────
# Кто слушает TCP-порт: имена процессов; «?» — порт занят, но кем — не узнать (нет ss).
port_listeners() {
  local port=$1
  if command -v ss >/dev/null 2>&1; then
    ss -H -ltnp "sport = :$port" 2>/dev/null | grep -o 'users:(("[^"]*"' | cut -d'"' -f2 | sort -u || true
  else
    local hex
    hex=$(printf ':%04X' "$port")
    if awk -v p="$hex" 'FNR > 1 && $4 == "0A" && substr($2, length($2) - 4) == p { f = 1 } END { exit !f }' \
         /proc/net/tcp /proc/net/tcp6 2>/dev/null; then
      echo "?"
    fi
  fi
}

nginx_running() {
  if [ "$TEST_MODE" != 1 ] && command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet nginx 2>/dev/null; then
    return 0
  fi
  local pid
  pid=$(cat /run/nginx.pid 2>/dev/null || true)
  [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null
}

app_running() {
  if [ "$TEST_MODE" = 1 ]; then
    local pid
    pid=$(cat "$TEST_PIDFILE" 2>/dev/null || true)
    [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null
  else
    systemctl is-active --quiet kch-tracker 2>/dev/null
  fi
}

check_ports() {
  step "Проверка портов 80, 443, $APP_PORT"
  local port who w
  for port in 80 443; do
    who=$(port_listeners "$port")
    [ -n "$who" ] || continue
    for w in $who; do
      case "$w" in
        nginx) ;;
        "?") nginx_running || die "Порт $port уже занят другой программой. Освободите его (например: sudo systemctl disable --now apache2) и повторите." ;;
        apache2|httpd)
          die "Порт $port занят веб-сервером Apache ($w), его ставят некоторые шаблоны провайдеров. Если на сервере больше ничего нет: sudo systemctl disable --now apache2 — и запустите установку снова." ;;
        *) die "Порт $port занят программой «$w». Трекеру нужны порты 80 и 443 (nginx). Остановите её и повторите." ;;
      esac
    done
  done
  who=$(port_listeners "$APP_PORT")
  if [ -n "$who" ] && ! app_running; then
    die "Порт $APP_PORT (127.0.0.1) занят: ${who//$'\n'/, }. На нём должен работать трекер — остановите эту программу и повторите."
  fi
  info "порты свободны (или заняты nginx/трекером)"
}

# ─── пользователь, каталоги, приложение ──────────────────────────────────────────────────────
create_user_and_dirs() {
  step "Пользователь $APP_USER и каталоги"
  if ! id "$APP_USER" >/dev/null 2>&1; then
    useradd --system --user-group --home-dir "$DATA_DIR" --no-create-home \
            --shell /usr/sbin/nologin "$APP_USER"
    info "создан системный пользователь $APP_USER"
  fi
  install -d -m 0755 -o root -g root "$PREFIX"
  install -d -m 0750 -o "$APP_USER" -g "$APP_USER" "$DATA_DIR"
  install -d -m 0700 -o "$APP_USER" -g "$APP_USER" "$BACKUP_DIR"
  install -d -m 0750 -o root -g "$APP_USER" "$ETC_DIR"
  chown root:"$APP_USER" "$ETC_DIR"; chmod 0750 "$ETC_DIR"
  chown "$APP_USER:$APP_USER" "$DATA_DIR" "$BACKUP_DIR"
  chmod 0750 "$DATA_DIR"; chmod 0700 "$BACKUP_DIR"
  [ -f "$STATE_FILE" ] && chown root:root "$STATE_FILE"
  info "$PREFIX (программа), $DATA_DIR (данные, 0750), $BACKUP_DIR (бэкапы, 0700), $ETC_DIR (настройки)"
}

# Обновление: бэкап базы старой версией программы — до того, как что-то менять.
pre_update_backup() {
  [ "$MODE" = update ] || return 0
  if [ ! -f "$DATA_DIR/tracker.sqlite3" ] || [ ! -x "$VENV/bin/python" ]; then return 0; fi
  step "Бэкап базы перед обновлением"
  if ! (umask 077; run_as_app backup "$BACKUP_DIR" --keep "$BACKUP_KEEP"); then
    die "Бэкап перед обновлением не удался (сообщение выше) — обновление остановлено, ничего не изменено."
  fi
}

install_app() {
  step "Приложение (Python venv)"
  local want have
  want=$("$PYTHON" -c 'import sys; print("%d.%d" % sys.version_info[:2])')
  if [ -x "$VENV/bin/python" ]; then
    have=$("$VENV/bin/python" -c 'import sys; print("%d.%d" % sys.version_info[:2])' 2>/dev/null || echo "")
    if [ "$have" != "$want" ]; then
      info "venv на Python ${have:-?}, а в системе $want — пересоздаю (данные не затрагиваются)"
      rm -rf "$VENV"
    fi
  fi
  if [ ! -x "$VENV/bin/python" ]; then
    "$PYTHON" -m venv "$VENV"
    info "создан $VENV"
  fi
  local -a pip=("$VENV/bin/python" -m pip --quiet)
  export PIP_DISABLE_PIP_VERSION_CHECK=1 PIP_NO_CACHE_DIR=1 PIP_NO_INPUT=1
  if [ "$LAYOUT" = bundle ]; then
    compgen -G "$WHEELS/kch_tracker-*.whl" >/dev/null \
      || die "В архиве нет колеса kch_tracker (wheels/). Соберите архив заново: make vps-bundle."
    info "офлайн из $WHEELS (pip --no-index: интернет не нужен)"
    "${pip[@]}" install --no-index --find-links "$WHEELS" --upgrade "kch-tracker==$VERSION"
    # та же версия, но новая сборка (исправления без смены номера) — переставить сам пакет
    "${pip[@]}" install --no-index --find-links "$WHEELS" --force-reinstall --no-deps "kch-tracker==$VERSION"
  elif [ -d "$WHEELS" ] && compgen -G "$WHEELS/*.whl" >/dev/null; then
    info "из исходников $SRC_DIR, зависимости — офлайн из $WHEELS"
    "${pip[@]}" install --no-index --find-links "$WHEELS" --upgrade "$SRC_DIR"
    "${pip[@]}" install --no-index --find-links "$WHEELS" --force-reinstall --no-deps "$SRC_DIR"
  else
    info "каталога wheels/ нет — зависимости из PyPI (нужен интернет)"
    "${pip[@]}" install --upgrade "$SRC_DIR"
    "${pip[@]}" install --force-reinstall --no-deps "$SRC_DIR"
  fi
  "${pip[@]}" check >/dev/null 2>&1 || warn "pip check нашёл несовместимые зависимости: $VENV/bin/python -m pip check"
  info "пакеты: $("${pip[@]}" freeze 2>/dev/null | tr '\n' ' ')"
  local installed
  installed=$("$VENV/bin/python" -c 'import kch_tracker; print(kch_tracker.__version__)')
  info "kch_tracker $installed"
  if [ -z "$VERSION" ]; then VERSION=$installed; fi
  # документация рядом с программой (юнит ссылается на $PREFIX/README.md)
  [ -f "$SELF_DIR/README.md" ] && install -m 0644 "$SELF_DIR/README.md" "$PREFIX/README.md"
  if [ -f "$TEMPLATES/env.example" ]; then
    install -m 0644 "$TEMPLATES/env.example" "$PREFIX/env.example"
  elif [ -n "$SRC_DIR" ] && [ -f "$SRC_DIR/.env.example" ]; then
    install -m 0644 "$SRC_DIR/.env.example" "$PREFIX/env.example"
  fi
  printf '%s\n' "$VERSION" > "$PREFIX/VERSION"
}

gen_password() {
  # 4 группы по 5 знаков (буквы и цифры без похожих 0/o/1/l): ~100 бит, удобно набирать на телефоне
  "$PYTHON" -c 'import secrets
abc = "abcdefghijkmnpqrstuvwxyz23456789"
print("-".join("".join(secrets.choice(abc) for _ in range(5)) for _ in range(4)))'
}

# Записать KEY=VALUE в файл настроек (заменить строку или дописать). Значение не печатается.
env_set() {
  local key=$1 value=$2 tmp
  tmp=$(mktemp "$ETC_DIR/.kch-tracker.env.XXXXXX")
  KCH_K=$key KCH_V=$value awk '
    BEGIN { k = ENVIRON["KCH_K"]; v = ENVIRON["KCH_V"] }
    index($0, k "=") == 1 { if (!done) print k "=" v; done = 1; next }
    { print }
    END { if (!done) print k "=" v }
  ' "$ENV_FILE" > "$tmp"
  chown root:"$APP_USER" "$tmp"
  chmod 0640 "$tmp"
  mv -f "$tmp" "$ENV_FILE"
}

write_env() {
  step "Настройки $ENV_FILE"
  if [ ! -f "$ENV_FILE" ]; then
    local tmp
    tmp=$(mktemp "$ETC_DIR/.kch-tracker.env.XXXXXX")
    cat > "$tmp" <<EOF
# КЧ Трекер — настройки (создано install-vps.sh $(date +%F)). Права 0640 root:$APP_USER.
# Здесь пароль команды — не пересылайте этот файл. Все переменные с пояснениями:
# $PREFIX/env.example. После правки: sudo systemctl restart kch-tracker
# Формат: KEY=value без кавычек и пробелов вокруг «=».

# Общий пароль команды (вход: выбрать своё имя + этот пароль). Смена пароля разлогинивает всех.
TRACKER_PASSWORD=

# Администраторы (импорт, справочники, удаление задач): имена через запятую. Пусто — все.
TRACKER_ADMINS=

# Трекер слушает только localhost; снаружи — nginx (HTTPS). Верить X-Forwarded-* только от него.
TRACKER_HOST=127.0.0.1
TRACKER_PORT=$APP_PORT
TRACKER_FORWARDED_ALLOW_IPS=127.0.0.1

TRACKER_DATA_DIR=$DATA_DIR
TRACKER_TZ=$TRACKER_TZ_DEFAULT
TRACKER_LOG_LEVEL=INFO
TRACKER_DEMO=0
TRACKER_ALLOW_OPEN=0
EOF
    chown root:"$APP_USER" "$tmp"
    chmod 0640 "$tmp"
    mv -f "$tmp" "$ENV_FILE"
    info "создан (0640 root:$APP_USER)"
  else
    chown root:"$APP_USER" "$ENV_FILE"
    chmod 0640 "$ENV_FILE"
    info "уже есть — сохраняю"
  fi

  if [ "$PASSWORD_SET" = 1 ]; then
    TEAM_PASSWORD=$ARG_PASSWORD
    env_set TRACKER_PASSWORD "$TEAM_PASSWORD"
    SHOW_PASSWORD=1
    if [ "$MODE" = update ]; then info "пароль команды заменён (--password): все войдут заново"; else info "пароль команды: задан (--password)"; fi
  elif [ -z "$(env_get TRACKER_PASSWORD)" ]; then
    TEAM_PASSWORD=$(gen_password)
    env_set TRACKER_PASSWORD "$TEAM_PASSWORD"
    SHOW_PASSWORD=1
    info "пароль команды: сгенерирован (будет показан в конце)"
  else
    info "пароль команды: прежний"
    if [ "$PREV_COMPLETED" != 1 ]; then
      # прошлый запуск не дошёл до сводки — пароль ещё никто не видел
      TEAM_PASSWORD=$(env_get TRACKER_PASSWORD)
      SHOW_PASSWORD=1
    fi
  fi

  if [ "$ADMINS_SET" = 1 ]; then
    env_set TRACKER_ADMINS "$ARG_ADMINS"
    info "администраторы: ${ARG_ADMINS:-все участники}"
  fi
  # обязательные для работы за nginx — на случай ручной правки
  [ "$(env_get TRACKER_HOST)" = 127.0.0.1 ] || { env_set TRACKER_HOST 127.0.0.1; info "TRACKER_HOST → 127.0.0.1"; }
  [ "$(env_get TRACKER_PORT)" = "$APP_PORT" ] || { env_set TRACKER_PORT "$APP_PORT"; info "TRACKER_PORT → $APP_PORT"; }
  [ -n "$(env_get TRACKER_FORWARDED_ALLOW_IPS)" ] || env_set TRACKER_FORWARDED_ALLOW_IPS 127.0.0.1
  [ -n "$(env_get TRACKER_TZ)" ] || env_set TRACKER_TZ "$TRACKER_TZ_DEFAULT"
}

install_unit() {
  step "Служба systemd kch-tracker"
  local tmp
  tmp=$(mktemp)
  render_unit > "$tmp"
  install -m 0644 "$tmp" "$UNIT_FILE"
  rm -f "$tmp"
  if [ "$TEST_MODE" = 1 ]; then
    info "ТЕСТ: юнит записан в $UNIT_FILE, systemctl пропущен"
  else
    systemctl daemon-reload
    systemctl enable kch-tracker >/dev/null 2>&1
    info "юнит $UNIT_FILE включён (автозапуск)"
  fi
}

# Команда трекера от имени $APP_USER (импорт, бэкап).
run_as_app() {
  local tz
  tz=$(env_get TRACKER_TZ)
  (cd "$DATA_DIR" && setpriv --reuid="$APP_USER" --regid="$APP_USER" --init-groups -- \
     env -i PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin LANG=C.UTF-8 \
         HOME="$DATA_DIR" PYTHONUNBUFFERED=1 TRACKER_TZ="${tz:-$TRACKER_TZ_DEFAULT}" \
         "$VENV/bin/python" -m kch_tracker --data-dir "$DATA_DIR" "$@")
}

# Значение директивы из установленного юнита (Environment= может повторяться).
unit_values() {
  awk -v k="$1" 'index($0, k "=") == 1 { sub(/^[^=]*=/, ""); print }' "$UNIT_FILE"
}

# ТЕСТ: запуск той же командой, что в юните (User=, WorkingDirectory=, Environment=,
# EnvironmentFile=, ExecStart=), без systemd.
test_start_app() {
  local user wd envfile exec_line line
  user=$(unit_values User | tail -n 1)
  wd=$(unit_values WorkingDirectory | tail -n 1)
  envfile=$(unit_values EnvironmentFile | tail -n 1)
  envfile=${envfile#-}
  exec_line=$(unit_values ExecStart | tail -n 1)
  local -a envs=(PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin LANG=C.UTF-8 HOME="$wd")
  while IFS= read -r line; do envs+=("$line"); done < <(unit_values Environment)
  while IFS= read -r line || [ -n "$line" ]; do
    line=$(printf '%s' "$line" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')
    case "$line" in ''|'#'*|';'*) continue ;; *=*) envs+=("$line") ;; esac
  done < "$envfile"
  local -a cmd
  read -r -a cmd <<< "$exec_line"
  info "ТЕСТ: запуск как в юните: User=$user WorkingDirectory=$wd ExecStart=$exec_line"
  (cd "$wd" && exec setsid setpriv --reuid="$user" --regid="$user" --init-groups -- \
      env -i "${envs[@]}" "${cmd[@]}" </dev/null >>"$TEST_APP_LOG" 2>&1) &
  echo $! > "$TEST_PIDFILE"
}

stop_app() {
  if [ "$TEST_MODE" = 1 ]; then
    local pid
    pid=$(cat "$TEST_PIDFILE" 2>/dev/null || true)
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      kill -INT "$pid" 2>/dev/null || true          # KillSignal=SIGINT, как в юните
      for _ in $(seq 1 30); do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
      kill -KILL "$pid" 2>/dev/null || true
    fi
    rm -f "$TEST_PIDFILE"
  else
    systemctl stop kch-tracker 2>/dev/null || true
  fi
}

# GET на 127.0.0.1 (трекер или nginx) с заданным Host/SNI; печатает «код тело» одной строкой.
# Сертификат здесь не проверяется: это локальная проверка, что цепочка nginx → трекер работает.
#   local_get http|https ПОРТ ПУТЬ [ИМЯ_ХОСТА]
local_get() {
  "$VENV/bin/python" - "$@" <<'PY'
import http.client, socket, ssl, sys
kind, port, path = sys.argv[1], int(sys.argv[2]), sys.argv[3]
host = sys.argv[4] if len(sys.argv) > 4 and sys.argv[4] else "127.0.0.1"

class LocalTLS(http.client.HTTPSConnection):
    def connect(self):
        ctx = ssl.create_default_context()
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        raw = socket.create_connection(("127.0.0.1", port), 10)
        self.sock = ctx.wrap_socket(raw, server_hostname=host)   # SNI = домен, как у браузера

try:
    conn = LocalTLS(host, port, timeout=10) if kind == "https" else http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    conn.request("GET", path, headers={"Host": host})
    r = conn.getresponse()
    print(r.status, r.read(1_000_000).decode("utf-8", "replace").replace("\n", " "))
except Exception as e:  # noqa: BLE001
    print(0, type(e).__name__, e)
PY
}

wait_app_health() {
  local out
  for _ in $(seq 1 60); do
    out=$(local_get http "$APP_PORT" /api/health)
    case "$out" in 200\ *'"ok":true'*) info "трекер отвечает: $out"; return 0 ;; esac
    app_running || break
    sleep 0.5
  done
  if [ "$TEST_MODE" = 1 ]; then
    tail -n 30 "$TEST_APP_LOG" >&2 || true
  else
    journalctl -u kch-tracker -n 30 --no-pager >&2 || true
  fi
  die "Трекер не запустился (нет ответа на 127.0.0.1:$APP_PORT/api/health). Журнал выше и: journalctl -u kch-tracker -n 100"
}

start_app() {
  step "Запуск трекера"
  if [ "$TEST_MODE" = 1 ]; then
    stop_app
    test_start_app
  else
    systemctl restart kch-tracker
  fi
  wait_app_health
}

do_import() {
  [ -n "$IMPORT_FILE" ] || return 0
  step "Импорт из Excel: $(basename "$IMPORT_FILE")"
  local tmpd
  tmpd=$(mktemp -d /tmp/kch-import.XXXXXX)
  chgrp "$APP_USER" "$tmpd"; chmod 0750 "$tmpd"
  install -m 0640 -o root -g "$APP_USER" "$IMPORT_FILE" "$tmpd/import.xlsx"
  say "--- пробный разбор (база не меняется) ---"
  if ! run_as_app import-xlsx "$tmpd/import.xlsx" --dry-run; then
    rm -rf "$tmpd"
    die "Файл не удалось разобрать (сообщение выше). Проверьте, что это выгрузка Google-таблицы в .xlsx. Данные трекера не изменены."
  fi
  say "--- конец отчёта ---"
  stop_app
  if [ -f "$DATA_DIR/tracker.sqlite3" ]; then
    info "бэкап текущей базы перед заменой:"
    (umask 077; run_as_app backup "$BACKUP_DIR" --keep "$BACKUP_KEEP") \
      || { rm -rf "$tmpd"; die "Не удалось сделать бэкап перед импортом — импорт отменён, база не тронута."; }
  fi
  local out
  # отчёт тот же, что при пробном разборе выше, — показываем только итог импорта
  if ! out=$(run_as_app import-xlsx "$tmpd/import.xlsx" --replace 2>&1); then
    printf '%s\n' "$out"
    rm -rf "$tmpd"
    die "Импорт не выполнен (сообщение выше)."
  fi
  printf '%s\n' "$out" | sed -n '/^Импорт выполнен/,$p' | sed 's/^/    /'
  rm -rf "$tmpd"
}

check_admin_names() {
  local admins out
  admins=$(env_get TRACKER_ADMINS)
  [ -n "$admins" ] || return 0
  out=$(local_get http "$APP_PORT" /api/login-options)
  case "$out" in 200\ *) ;; *) return 0 ;; esac
  local missing
  missing=$(KCH_ADMINS=$admins KCH_OUT=${out#200 } "$VENV/bin/python" -c '
import json, os
people = {p["value"] for p in json.loads(os.environ["KCH_OUT"]).get("people", [])}
print(", ".join(a.strip() for a in os.environ["KCH_ADMINS"].split(",") if a.strip() and a.strip() not in people))
' 2>/dev/null || true)
  if [ -n "$missing" ]; then
    warn "Администраторы не найдены среди участников трекера: $missing. Имена должны совпадать со списком исполнителей (после импорта — как в таблице). Исправить: sudo bash install-vps.sh --admins \"Имя1,Имя2\""
  fi
}

# ─── сеть: фаервол, nginx, сертификат ────────────────────────────────────────────────────────
# Порты SSH — из всех источников сразу (лучше открыть лишний, чем отрезать себе доступ):
# sshd -T, строки Port в sshd_config, ssh.socket (Ubuntu 24.04), что слушает sshd сейчас, и
# порт текущего подключения.
ssh_ports() {
  {
    if command -v sshd >/dev/null 2>&1; then
      sshd -T 2>/dev/null | awk '$1 == "port" { print $2 }' || true
    fi
    cat /etc/ssh/sshd_config /etc/ssh/sshd_config.d/*.conf 2>/dev/null \
      | awk 'tolower($1) == "port" { print $2 }' || true
    if command -v systemctl >/dev/null 2>&1 && [ "$TEST_MODE" != 1 ]; then
      systemctl show ssh.socket -p Listen 2>/dev/null | grep -o ':[0-9]\+ ' | tr -d ': ' || true
    fi
    if command -v ss >/dev/null 2>&1; then
      ss -H -ltnp 2>/dev/null | awk '/"sshd"/ { n = split($4, a, ":"); print a[n] }' || true
    fi
    if [ -n "${SSH_CONNECTION:-}" ]; then
      printf '%s\n' "$SSH_CONNECTION" | awk '{ print $4 }'
    fi
    echo 22
  } | grep -E '^[0-9]+$' | sort -un | tr '\n' ' ' | sed 's/ $//'
}

configure_firewall() {
  step "Фаервол (ufw): SSH, 80, 443"
  if [ "$TEST_MODE" = 1 ]; then
    info "ТЕСТ: ufw пропущен (в контейнере нет iptables); в бою: allow SSH $(ssh_ports)/tcp, 80/tcp, 443/tcp; enable"
    return 0
  fi
  command -v ufw >/dev/null 2>&1 || { warn "ufw не установлен — фаервол не настроен."; return 0; }
  local p
  for p in $(ssh_ports); do
    ufw allow "$p/tcp" comment 'SSH' >/dev/null
  done
  ufw app info OpenSSH >/dev/null 2>&1 && ufw allow OpenSSH >/dev/null
  ufw allow 80/tcp comment 'kch-tracker http' >/dev/null
  ufw allow 443/tcp comment 'kch-tracker https' >/dev/null
  ufw --force enable >/dev/null
  info "включён: открыты SSH ($(ssh_ports)), 80, 443; остальное закрыто"
  info "если у провайдера есть свой фаервол/группы безопасности — откройте там 80 и 443"
}

disable_default_sites() {
  if [ -L /etc/nginx/sites-enabled/default ] || [ -f /etc/nginx/sites-enabled/default ]; then
    rm -f /etc/nginx/sites-enabled/default
    info "выключен сайт nginx по умолчанию (sites-enabled/default)"
  fi
  if [ -f /etc/nginx/conf.d/default.conf ]; then
    mv -f /etc/nginx/conf.d/default.conf /etc/nginx/conf.d/default.conf.kch-disabled
    info "выключен conf.d/default.conf (переименован в default.conf.kch-disabled)"
  fi
}

reload_nginx() {
  nginx -t 2>&1 | sed 's/^/    /' || true
  nginx -t >/dev/null 2>&1 || die "Конфигурация nginx с ошибкой (вывод nginx -t выше). Файл: $NGINX_SITE"
  if [ "$TEST_MODE" = 1 ]; then
    if nginx_running; then nginx -s reload; else nginx </dev/null >/dev/null 2>&1; fi
  else
    systemctl enable nginx >/dev/null 2>&1 || true
    if systemctl is-active --quiet nginx; then systemctl reload nginx; else systemctl restart nginx; fi
  fi
  sleep 1
}

NGINX_ROLLBACK=""          # прежний конфиг, если этот запуск заменил его временным (ACME)

write_nginx_site() {   # новое содержимое — со stdin
  local tmp
  tmp=$(mktemp)
  cat > "$tmp"
  if [ -f "$NGINX_SITE" ] && ! cmp -s "$tmp" "$NGINX_SITE"; then
    cp -p "$NGINX_SITE" "$ETC_DIR/nginx-kch-tracker.conf.prev"
  fi
  install -m 0644 "$tmp" "$NGINX_SITE"
  rm -f "$tmp"
}

# Текущий конфиг уже отвечает на проверку Let's Encrypt для любого имени (порт 80,
# default_server, location acme-challenge) — временный конфиг не нужен, сайт не прерывается.
nginx_serves_acme() {
  [ -f "$NGINX_SITE" ] && grep -q 'acme-challenge' "$NGINX_SITE" && grep -q 'listen 80 default_server' "$NGINX_SITE"
}

# Сертификат не выпущен — вернуть прежний рабочий конфиг (если его заменил временный).
nginx_rollback() {
  [ -n "$NGINX_ROLLBACK" ] && [ -f "$NGINX_ROLLBACK" ] || return 0
  install -m 0644 "$NGINX_ROLLBACK" "$NGINX_SITE"
  rm -f "$NGINX_ROLLBACK"
  NGINX_ROLLBACK=""
  if nginx -t >/dev/null 2>&1; then
    if [ "$TEST_MODE" = 1 ]; then nginx -s reload 2>/dev/null || true; else systemctl reload nginx 2>/dev/null || true; fi
    printf '  nginx: возвращён прежний конфиг — сайт работает как до запуска.\n' >&2
  fi
}

cert_failed() {   # $1 — код выхода
  nginx_rollback
  exit "$1"
}

cert_path() { printf '%s/%s/fullchain.pem' "$LE_LIVE" "$DOMAIN"; }

cert_is_staging() {
  openssl x509 -in "$(cert_path)" -noout -issuer 2>/dev/null | grep -qi 'staging\|fake'
}

public_ipv4() {
  [ "$TEST_MODE" = 1 ] && return 0
  command -v curl >/dev/null 2>&1 || return 0
  local u ip
  for u in https://ipv4-internet.yandex.net/api/v0/ip https://api.ipify.org https://ifconfig.me/ip; do
    ip=$(curl -4 -fsS --max-time 5 "$u" 2>/dev/null | tr -d '"[:space:]' || true)
    if printf '%s\n' "$ip" | grep -Eq '^[0-9]{1,3}(\.[0-9]{1,3}){3}$'; then
      printf '%s\n' "$ip"; return 0
    fi
  done
}

local_ipv4s() {
  if command -v ip >/dev/null 2>&1; then
    ip -4 -o addr show scope global 2>/dev/null | awk '{ sub(/\/.*/, "", $4); print $4 }'
  else
    hostname -I 2>/dev/null | tr ' ' '\n' | grep -E '^[0-9]+\.' || true
  fi
}

server_ip_for_url() {
  local ip
  ip=$(public_ipv4)
  [ -n "$ip" ] || ip=$(local_ipv4s | head -n 1)
  printf '%s\n' "${ip:-IP-адрес-сервера}"
}

explain_dns() {
  local server_ips=$1 name=@
  # поддомен tracker.example.ru → запись «tracker» в зоне example.ru; сам example.ru → «@»
  case "$DOMAIN" in *.*.*) name=${DOMAIN%%.*} ;; esac
  cat >&2 <<EOF

  Как настроить DNS: в панели, где куплен домен (или у DNS-хостинга), добавьте запись
      Тип: A    Имя: $name    Значение: ${server_ips:-<IP этого сервера>}
  и подождите, пока она разойдётся (обычно 5–30 минут, иногда до суток). Проверить:
      getent hosts $DOMAIN      → должен показать IP этого сервера
  Если у провайдера сервера есть свой фаервол / группы безопасности — откройте там порты 80 и 443.
  Затем запустите установщик ещё раз (данные и пароль сохранятся).
  Нет домена? Для первой пробы: sudo bash install-vps.sh --no-tls (без шифрования!).
  Уверены, что всё настроено (например, домен за прокси провайдера)? Добавьте --skip-dns-check.
EOF
}

check_dns() {
  if [ "$TEST_MODE" = 1 ] && [ -z "$TEST_ACME_SERVER" ]; then info "ТЕСТ: проверка DNS пропущена"; return 0; fi
  if [ "$SKIP_DNS_CHECK" = 1 ]; then warn "Проверка DNS пропущена (--skip-dns-check)."; return 0; fi
  info "проверяю DNS: $DOMAIN → этот сервер?"
  local a_records mine pub
  a_records=$(getent ahostsv4 "$DOMAIN" 2>/dev/null | awk '{ print $1 }' | sort -u || true)
  pub=$(public_ipv4)
  mine=$( { local_ipv4s; if [ -n "$pub" ]; then printf '%s\n' "$pub"; fi; } | sort -u)
  if [ -z "$a_records" ]; then
    printf '\nОШИБКА: у домена %s нет A-записи (DNS не знает этот адрес).\n' "$DOMAIN" >&2
    explain_dns "$(printf '%s' "${pub:-$mine}" | tr '\n' ' ')"
    cert_failed 3
  fi
  local ok=0 ip
  for ip in $a_records; do
    if printf '%s\n' "$mine" | grep -qxF "$ip"; then ok=1; fi
  done
  if [ "$ok" = 0 ]; then
    # Сервер за NAT провайдера (внутренний IP на интерфейсе): проверяем как Let's Encrypt — по HTTP.
    local token
    token=kch-check-$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')
    install -d -m 0755 "$ACME_ROOT/.well-known/acme-challenge"
    printf '%s\n' "$token" > "$ACME_ROOT/.well-known/acme-challenge/$token"
    if curl -fsS --max-time 10 "http://$DOMAIN/.well-known/acme-challenge/$token" 2>/dev/null | grep -qxF "$token"; then
      ok=1
    fi
    rm -f "$ACME_ROOT/.well-known/acme-challenge/$token"
  fi
  if [ "$ok" = 0 ]; then
    printf '\nОШИБКА: домен %s указывает на %s, а у этого сервера адрес %s.\n' \
      "$DOMAIN" "$(printf '%s' "$a_records" | tr '\n' ' ')" "$(printf '%s' "${pub:-$mine}" | tr '\n' ' ')" >&2
    printf '  Let'"'"'s Encrypt не сможет проверить домен, сертификат не выпустить.\n' >&2
    explain_dns "$(printf '%s' "${pub:-$mine}" | tr '\n' ' ')"
    cert_failed 3
  fi
  info "A-запись: $(printf '%s' "$a_records" | tr '\n' ' ' | sed 's/ $//') — это этот сервер"
  local aaaa
  aaaa=$(getent ahostsv6 "$DOMAIN" 2>/dev/null | awk '$1 !~ /^::ffff:/ { print $1 }' | sort -u | tr '\n' ' ' || true)
  if [ -n "$aaaa" ] && ! has_global_ipv6; then
    warn "У домена есть AAAA-запись (IPv6: $aaaa), а у сервера IPv6 нет. Let's Encrypt проверяет сначала IPv6 — удалите AAAA-запись в DNS, иначе сертификат может не выпуститься."
  fi
}

install_renew_hook() {
  install -d -m 0755 "$(dirname "$LE_HOOK")"
  cat > "$LE_HOOK" <<'EOF'
#!/bin/sh
# КЧ Трекер (install-vps.sh): после продления сертификата nginx перечитывает его.
systemctl reload nginx 2>/dev/null || nginx -s reload
EOF
  chmod 0755 "$LE_HOOK"
}

issue_cert() {
  install -d -m 0755 "$ACME_ROOT"
  if [ "$TEST_MODE" = 1 ] && [ -z "$TEST_ACME_SERVER" ]; then
    if [ ! -s "$(cert_path)" ]; then
      install -d -m 0700 "$LE_LIVE/$DOMAIN"
      openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj "/CN=$DOMAIN" \
        -addext "subjectAltName=DNS:$DOMAIN" \
        -keyout "$LE_LIVE/$DOMAIN/privkey.pem" -out "$LE_LIVE/$DOMAIN/fullchain.pem" 2>/dev/null
      info "ТЕСТ: самоподписанный сертификат вместо Let's Encrypt: $(cert_path)"
    else
      info "ТЕСТ: сертификат уже есть"
    fi
    install_renew_hook
    return 0
  fi
  command -v certbot >/dev/null 2>&1 || die "certbot не установлен (пакет certbot)."
  local -a args=(certonly --webroot -w "$ACME_ROOT" -d "$DOMAIN" --cert-name "$DOMAIN"
                 --email "$EMAIL" --agree-tos --non-interactive --no-eff-email)
  if [ "$STAGING" = 1 ]; then args+=(--staging); fi
  if [ -n "$TEST_ACME_SERVER" ]; then args+=(--server "$TEST_ACME_SERVER" --no-verify-ssl); fi
  if [ -s "$(cert_path)" ] && [ "$STAGING" = 0 ] && cert_is_staging; then
    info "сейчас тестовый сертификат (--staging) — выпускаю настоящий"
    args+=(--force-renewal)
  else
    args+=(--keep-until-expiring)
  fi
  info "certbot ${args[*]}"
  if ! certbot "${args[@]}"; then
    printf '\nОШИБКА: Let'"'"'s Encrypt не выдал сертификат для %s (причина — в выводе certbot выше).\n' "$DOMAIN" >&2
    explain_dns "$(server_ip_for_url)"
    cert_failed 4
  fi
  install_renew_hook
  if [ "$TEST_MODE" = 1 ]; then
    info "ТЕСТ: certbot.timer не включается (нет systemd)"
  else
    systemctl enable --now certbot.timer >/dev/null 2>&1 \
      || warn "Не удалось включить certbot.timer — проверьте автопродление: sudo certbot renew --dry-run"
  fi
  info "сертификат: $(openssl x509 -in "$(cert_path)" -noout -enddate | sed 's/notAfter=/действует до /'); продление — certbot.timer"
}

configure_nginx() {
  if [ "$TLS" = 1 ]; then
    step "nginx + HTTPS (Let's Encrypt) для $DOMAIN"
  else
    step "nginx (ТОЛЬКО HTTP, --no-tls)"
  fi
  install -d -m 0755 /etc/nginx/conf.d
  disable_default_sites
  local tmp
  if [ "$TLS" = 1 ]; then
    install -d -m 0755 "$ACME_ROOT"
    if [ ! -s "$(cert_path)" ] || { [ "$STAGING" = 0 ] && cert_is_staging; } \
       || { [ "$TEST_MODE" = 1 ] && [ -z "$TEST_ACME_SERVER" ]; }; then
      if [ ! -s "$(cert_path)" ]; then
        if nginx_serves_acme; then
          info "1) проверку Let's Encrypt обслуживает текущий конфиг — сайт не прерывается"
        else
          info "1) временный конфиг: только проверка Let's Encrypt на порту 80"
          if [ -f "$NGINX_SITE" ]; then
            NGINX_ROLLBACK=$(mktemp)
            cp -p "$NGINX_SITE" "$NGINX_ROLLBACK"
          fi
          render_nginx_acme | write_nginx_site
          reload_nginx
        fi
      fi
      check_dns
      info "2) сертификат Let's Encrypt"
      issue_cert
    else
      info "сертификат уже есть: $(openssl x509 -in "$(cert_path)" -noout -enddate | sed 's/notAfter=/действует до /')"
      install_renew_hook
      [ "$TEST_MODE" = 1 ] || systemctl enable --now certbot.timer >/dev/null 2>&1 || true
    fi
    info "3) полный конфиг HTTPS из deploy/nginx.conf → $NGINX_SITE"
    tmp=$(mktemp)
    render_nginx tls > "$tmp" || { rm -f "$tmp"; die "Не удалось сгенерировать конфиг nginx."; }
    write_nginx_site < "$tmp"
    rm -f "$tmp"
    if [ -n "$NGINX_ROLLBACK" ]; then rm -f "$NGINX_ROLLBACK"; NGINX_ROLLBACK=""; fi
  else
    tmp=$(mktemp)
    render_nginx http > "$tmp" || { rm -f "$tmp"; die "Не удалось сгенерировать конфиг nginx."; }
    write_nginx_site < "$tmp"
    rm -f "$tmp"
  fi
  reload_nginx
  info "nginx перезагружен"
}

configure_fail2ban() {
  step "fail2ban (защита SSH от подбора пароля)"
  if [ ! -d /etc/fail2ban ]; then
    if [ "$TEST_MODE" = 1 ]; then info "ТЕСТ: fail2ban не установлен — пропущено"; return 0; fi
    warn "fail2ban не установлен — пропущено."; return 0
  fi
  install -d -m 0755 /etc/fail2ban/jail.d
  cat > "$FAIL2BAN_JAIL" <<'EOF'
# КЧ Трекер (install-vps.sh): стандартная защита SSH. Журнал SSH берётся из systemd-journald
# (в Debian 12 по умолчанию нет /var/log/auth.log). Забаненные: sudo fail2ban-client status sshd
[sshd]
enabled = true
backend = systemd
EOF
  chmod 0644 "$FAIL2BAN_JAIL"
  if [ "$TEST_MODE" = 1 ]; then info "ТЕСТ: $FAIL2BAN_JAIL записан, служба не перезапускается"; return 0; fi
  systemctl enable fail2ban >/dev/null 2>&1 || true
  systemctl restart fail2ban || warn "fail2ban не запустился: journalctl -u fail2ban -n 50"
  sleep 2
  if fail2ban-client status sshd >/dev/null 2>&1; then
    info "работает: jail sshd"
  else
    warn "fail2ban запущен, но jail sshd не отвечает: sudo fail2ban-client status sshd"
  fi
}

configure_auto_updates() {
  step "Автоматические обновления безопасности"
  if [ ! -d /etc/apt/apt.conf.d ]; then return 0; fi
  cat > "$AUTO_UPGRADES" <<'EOF'
// КЧ Трекер (install-vps.sh): ежедневно обновлять списки пакетов и ставить обновления
// безопасности (unattended-upgrades, настройки — 50unattended-upgrades).
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
EOF
  chmod 0644 "$AUTO_UPGRADES"
  if [ "$TEST_MODE" = 1 ]; then info "ТЕСТ: $AUTO_UPGRADES записан, служба не включается"; return 0; fi
  if dpkg-query -W -f='${db:Status-Status}' unattended-upgrades 2>/dev/null | grep -qx installed; then
    systemctl enable --now unattended-upgrades >/dev/null 2>&1 || true
    info "включены (unattended-upgrades)"
  else
    warn "пакет unattended-upgrades не установлен — обновления безопасности не автоматические."
  fi
}

install_backup_cron() {
  step "Ночной бэкап (cron)"
  install -d -m 0755 /etc/cron.d
  local tmp
  tmp=$(mktemp)
  render_cron > "$tmp"
  install -m 0644 "$tmp" "$CRON_FILE"
  rm -f "$tmp"
  info "$CRON_FILE: каждую ночь в $BACKUP_HHMM по времени сервера ($(date +%Z)), $BACKUP_KEEP последних → $BACKUP_DIR"
  if [ "$TEST_MODE" != 1 ] && ! systemctl is-active --quiet cron 2>/dev/null; then
    systemctl enable --now cron >/dev/null 2>&1 || warn "служба cron не запущена — ночной бэкап не сработает: sudo systemctl enable --now cron"
  fi
}

final_checks() {
  step "Проверка"
  local out
  if [ "$TLS" = 1 ]; then
    out=$(local_get https 443 /api/health "$DOMAIN")
  else
    out=$(local_get http 80 /api/health "${DOMAIN:-127.0.0.1}")
  fi
  case "$out" in
    200\ *'"ok":true'*) info "через nginx: $out" ;;
    *) warn "Проверка через nginx не прошла: $out. Смотрите: sudo nginx -t; journalctl -u kch-tracker -n 50" ;;
  esac
  check_admin_names
}

# ─── журнал и итог ───────────────────────────────────────────────────────────────────────────
start_logging() {
  touch "$LOG_FILE"
  chmod 0600 "$LOG_FILE"
  exec 3>&1 4>&2
  exec > >(tee -a "$LOG_FILE") 2>&1
  TEE_PID=$!
  LOGGING=1
  printf '\n===== %s  install-vps.sh %s\n' "$(date -Is)" "$(masked_args "$@")" >> "$LOG_FILE"
}

stop_logging() {
  [ "$LOGGING" = 1 ] || return 0
  exec 1>&3 2>&4
  for _ in $(seq 1 30); do kill -0 "$TEE_PID" 2>/dev/null || break; sleep 0.1; done
  LOGGING=0
}

# Итоговая сводка. $1 — как показать пароль (в терминал — сам пароль, в журнал — звёздочки).
print_summary() {
  local shown_password=$1 url admins title
  if [ "$TLS" = 1 ]; then url="https://$DOMAIN"; else url="http://${DOMAIN:-$(server_ip_for_url)}"; fi
  admins=$(env_get TRACKER_ADMINS)
  if [ "$MODE" = update ] && [ "$PREV_COMPLETED" = 1 ]; then title="КЧ Трекер обновлён (версия $VERSION)"; else title="КЧ Трекер установлен (версия $VERSION)"; fi
  local line="════════════════════════════════════════════════════════════════════════════"
  printf '\n%s\n  %s\n%s\n\n' "$line" "$title" "$line"
  printf '  Адрес:              %s\n' "$url"
  if [ "$SHOW_PASSWORD" = 1 ]; then
    printf '  Пароль команды:     %s\n' "$shown_password"
    printf '                      ↑ показан ОДИН раз — сохраните в менеджере паролей и передайте\n'
    printf '                        команде лично или в рабочем мессенджере (не в публичном чате)\n'
  else
    printf '  Пароль команды:     прежний. Посмотреть: sudo grep TRACKER_PASSWORD %s\n' "$ENV_FILE"
  fi
  if [ -n "$admins" ]; then
    printf '  Администраторы:     %s\n' "${admins//,/, }"
  else
    printf '  Администраторы:     все участники (ограничить: sudo bash install-vps.sh --admins "Имя1,Имя2")\n'
  fi
  printf '\n'
  printf '  Данные:             %s (база tracker.sqlite3)\n' "$DATA_DIR"
  printf '  Бэкапы:             %s — каждую ночь в %s по времени сервера, %s последних\n' "$BACKUP_DIR" "$BACKUP_HHMM" "$BACKUP_KEEP"
  printf '  Настройки:          %s\n' "$ENV_FILE"
  printf '  Журнал трекера:     journalctl -u kch-tracker -f\n'
  printf '  Журнал установки:   %s\n' "$LOG_FILE"
  printf '  Состояние:          systemctl status kch-tracker\n'
  printf '\n'
  printf '  Обновить:           загрузите новый архив, распакуйте и запустите в его каталоге\n'
  printf '                        sudo bash install-vps.sh\n'
  printf '  Импорт позже:       в трекере «Настройки → Данные → Импорт» (администратор) или\n'
  printf '                        sudo bash install-vps.sh --import /путь/Backlog.xlsx\n'
  printf '                        (заменяет ВСЕ задачи; перед заменой делается бэкап)\n'
  printf '  Сменить пароль:     sudo bash install-vps.sh --password '"'"'новый-длинный-пароль'"'"' (все войдут заново)\n'
  printf '  Бэкап вручную:      sudo -u %s %s/bin/python -m kch_tracker --data-dir %s backup %s\n' "$APP_USER" "$VENV" "$DATA_DIR" "$BACKUP_DIR"
  printf '\n  Безопасность:\n'
  if [ "$TLS" = 1 ]; then
    if [ "$STAGING" = 1 ]; then
      printf '   • сертификат ТЕСТОВЫЙ (--staging): браузер ему не доверяет. Для настоящего запустите\n'
      printf '     установщик ещё раз без --staging: sudo bash install-vps.sh --domain %s --email %s\n' "$DOMAIN" "$EMAIL"
    else
      printf '   • HTTPS Let'"'"'s Encrypt — продлевается сам (certbot.timer); телефоны доверяют ему сразу\n'
    fi
  else
    printf '   • !!! БЕЗ HTTPS: пароль и задачи идут по сети ОТКРЫТЫМ ТЕКСТОМ. Только для пробы.\n'
    printf '     Купите домен и запустите: sudo bash install-vps.sh --domain … --email …\n'
  fi
  printf '   • вход — общий пароль: кто его знает, может войти под любым именем. Держите его\n'
  printf '     внутри команды; при утечке смените пароль (команда выше)\n'
  printf '   • подбор пароля ограничен: nginx — 10 попыток в минуту с адреса, плюс счётчик в трекере\n'
  if [ "$TEST_MODE" = 1 ]; then
    printf '   • ТЕСТ: ufw/fail2ban/автообновления не включались (контейнер)\n'
  else
    printf '   • открыты только SSH, 80 и 443 (ufw); fail2ban защищает SSH; обновления безопасности\n'
    printf '     ставятся автоматически (unattended-upgrades)\n'
  fi
  printf '   • настройте вход по SSH-ключу и отключите вход по паролю (README.md, раздел\n'
  printf '     «Безопасность») — установщик этого НЕ делает, чтобы не отрезать вам доступ\n'
  printf '   • копируйте бэкапы с сервера к себе или включите снапшоты у провайдера\n'
  if [ "${#WARNINGS[@]}" -gt 0 ]; then
    printf '\n  Предупреждения этого запуска:\n'
    local w
    for w in "${WARNINGS[@]}"; do printf '   • %s\n' "$w"; done
  fi
  printf '%s\n' "$line"
}

main() {
  parse_args "$@"
  locate_bundle
  if [ -n "$RENDER" ]; then
    do_render
    exit 0
  fi
  require_root
  start_logging "$@"
  say "КЧ Трекер — установка на внешний сервер (install-vps.sh, $LAYOUT)"
  check_os
  verify_bundle
  resolve_settings
  check_resources
  install_packages
  check_ports
  create_user_and_dirs
  pre_update_backup
  install_app
  write_env
  install_unit
  do_import
  start_app
  configure_firewall
  configure_nginx
  configure_fail2ban
  configure_auto_updates
  install_backup_cron
  final_checks
  save_state 1
  CURRENT_STEP="итог"
  stop_logging
  print_summary "$TEAM_PASSWORD"
  print_summary "******** (не пишется в журнал)" >> "$LOG_FILE"
}

# KCH_INSTALL_SOURCED=1 — только загрузить функции (для тестов: tests/test_vps_installer.py).
if [ "${KCH_INSTALL_SOURCED:-0}" != 1 ]; then
  main "$@"
fi

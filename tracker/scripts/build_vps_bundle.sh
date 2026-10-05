#!/usr/bin/env bash
# КЧ Трекер — офлайн-архив для установки на VPS: dist/kch-tracker-vps-<версия>.tar.gz
#
#   make vps-bundle                    (или: bash scripts/build_vps_bundle.sh)
#   PIP_CERT=/path/ca.pem make vps-bundle      # pip за корпоративным прокси/УЦ
#
# В архиве:
#   install-vps.sh   установщик (deploy/vps/install-vps.sh)
#   README.md        инструкция (deploy/vps/README.md)
#   templates/       nginx.conf, kch-tracker.service, backup.cron (из deploy/), env.example
#   wheels/          колесо kch-tracker + ВСЕ зависимости (manylinux x86_64) для CPython 3.11
#                    (Debian 12) и 3.12 (Ubuntu 24.04) — на сервере pip ставит их без интернета
#   VERSION, SHA256SUMS
#
# Нужны: Python 3.11+ с pip и доступ к PyPI (или зеркалу: PIP_INDEX_URL). Если в системе есть
# python3.11 / python3.12, архив дополнительно проверяется: установка из wheels/ с --no-index в
# чистые venv и импорт всех модулей.
set -euo pipefail

cd "$(dirname "$0")/.."                      # каталог tracker/
ROOT=$(pwd)
PY=${PY:-python3}

VERSION=$("$PY" -c 'import tomllib; print(tomllib.load(open("pyproject.toml", "rb"))["project"]["version"])')
NAME=kch-tracker-vps-$VERSION
OUT_DIR=$ROOT/dist
OUT=$OUT_DIR/$NAME.tar.gz

WORK=$(mktemp -d "${TMPDIR:-/tmp}/kch-vps-bundle.XXXXXX")
trap 'rm -rf "$WORK"' EXIT
STAGE=$WORK/$NAME
mkdir -p "$STAGE/templates" "$STAGE/wheels" "$OUT_DIR"

echo "==> файлы установщика ($NAME)"
install -m 0755 deploy/vps/install-vps.sh "$STAGE/install-vps.sh"
install -m 0644 deploy/vps/README.md "$STAGE/README.md"
install -m 0644 deploy/nginx.conf deploy/kch-tracker.service deploy/backup.cron "$STAGE/templates/"
install -m 0644 .env.example "$STAGE/templates/env.example"
printf '%s\n' "$VERSION" > "$STAGE/VERSION"
bash -n "$STAGE/install-vps.sh"

export PIP_DISABLE_PIP_VERSION_CHECK=1 PIP_NO_INPUT=1

echo "==> колесо kch-tracker $VERSION"
# сборка из копии исходников: в рабочем дереве не остаются build/ и *.egg-info
mkdir -p "$WORK/src"
cp -r pyproject.toml kch_tracker "$WORK/src/"
find "$WORK/src" -name '__pycache__' -type d -prune -exec rm -rf {} +
"$PY" -m pip wheel --no-cache-dir --no-deps -q -w "$STAGE/wheels" "$WORK/src"
APP_WHEEL=$(ls "$STAGE"/wheels/kch_tracker-"$VERSION"-*.whl)

for pyver in 3.11 3.12; do
  echo "==> зависимости для CPython $pyver (manylinux x86_64, только колёса)"
  "$PY" -m pip download --no-cache-dir -q --only-binary=:all: \
    --platform manylinux2014_x86_64 --platform manylinux_2_17_x86_64 --platform manylinux_2_28_x86_64 \
    --implementation cp --python-version "$pyver" \
    -d "$STAGE/wheels" "$APP_WHEEL"
done

# Проверка: офлайн-установка в чистые venv теми интерпретаторами, что есть на этой машине
# (glibc здесь должна быть не старше, чем у Debian 12 / Ubuntu 24.04 — для manylinux это так).
for pyver in 3.11 3.12; do
  if command -v "python$pyver" >/dev/null 2>&1 && "python$pyver" -c 'import venv, ensurepip' 2>/dev/null; then
    echo "==> проверка: python$pyver -m pip install --no-index --find-links wheels/ kch-tracker"
    "python$pyver" -m venv "$WORK/venv$pyver"
    "$WORK/venv$pyver/bin/python" -m pip install -q --no-index --find-links "$STAGE/wheels" "kch-tracker==$VERSION"
    "$WORK/venv$pyver/bin/python" -c 'import kch_tracker, fastapi, uvicorn, openpyxl, tzdata, uvloop, httptools, websockets, watchfiles, yaml, dotenv; print("    OK: kch_tracker", kch_tracker.__version__)'
  else
    echo "==> (python$pyver не найден — офлайн-проверку для $pyver пропускаю)"
  fi
done

echo "==> SHA256SUMS"
(cd "$STAGE" && find . -type f -printf '%P\n' | LC_ALL=C sort | xargs sha256sum > "$WORK/SHA256SUMS")
mv "$WORK/SHA256SUMS" "$STAGE/SHA256SUMS"
(cd "$STAGE" && sha256sum --quiet --strict -c SHA256SUMS)

echo "==> архив"
MTIME=${SOURCE_DATE_EPOCH:-$(git log -1 --format=%ct 2>/dev/null || date +%s)}
tar --sort=name --owner=0 --group=0 --numeric-owner --mtime="@$MTIME" \
    -C "$WORK" -cf - "$NAME" | gzip -n -9 > "$OUT.tmp"
mv -f "$OUT.tmp" "$OUT"
(cd "$OUT_DIR" && sha256sum "$NAME.tar.gz" > "$NAME.tar.gz.sha256")

echo
echo "Готово: $OUT"
echo "  размер:  $(du -h "$OUT" | cut -f1) ($(stat -c %s "$OUT") байт), колёс: $(find "$STAGE/wheels" -name '*.whl' | wc -l)"
echo "  sha256:  $(cut -d' ' -f1 "$OUT.sha256")"
echo "На сервер:  scp $OUT root@IP-сервера:~/   →   tar xzf $NAME.tar.gz && cd $NAME"
echo "            sudo bash install-vps.sh --domain tracker.example.ru --email admin@example.ru"

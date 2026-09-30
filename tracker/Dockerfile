# КЧ Трекер — образ для внутреннего сервера (корп-VPN, возможно без интернета).
#
# Сборка (есть доступ к PyPI):
#   docker build -t kch-tracker:1.0.0 .
#
# Корпоративное зеркало PyPI (Nexus/Artifactory/devpi):
#   docker build -t kch-tracker:1.0.0 \
#     --build-arg PIP_INDEX_URL=https://nexus.corp.local/repository/pypi/simple \
#     --build-arg PIP_TRUSTED_HOST=nexus.corp.local .
#   Если прокси/зеркало подписаны внутренним УЦ — передайте его сертификат
#   секретом (в образ он не попадёт):
#     docker build --secret id=pip_cert,src=/etc/pki/corp-root-ca.pem -t kch-tracker:1.0.0 .
#
# Без интернета (офлайн):
#   1) на машине с интернетом соберите колёса ПОД ЭТОТ ЖЕ образ Python:
#        make wheels            # = docker run python:3.12-slim pip wheel -w wheels . setuptools wheel
#      или просто соберите образ там и перенесите его:
#        docker save kch-tracker:1.0.0 | gzip > kch-tracker-1.0.0.tar.gz
#        (на сервере)  gunzip -c kch-tracker-1.0.0.tar.gz | docker load
#   2) скопируйте каталог tracker/ вместе с wheels/ на сервер и соберите как обычно —
#      если в контексте есть wheels/*.whl, pip ставит ТОЛЬКО из них (--no-index).
#
# Во время работы контейнеру сеть наружу не нужна.
#
# Не используем строку "# syntax=docker/dockerfile:…": она скачивает фронтенд
# сборки из Docker Hub, а на сервере без интернета это невозможно. Встроенного
# фронтенда BuildKit (Docker ≥ 23, по умолчанию) достаточно для RUN --mount.

ARG PYTHON_IMAGE=python:3.12-slim

# ─── сборка: venv со всеми зависимостями ─────────────────────────────────────
FROM ${PYTHON_IMAGE} AS build

ARG PIP_INDEX_URL
ARG PIP_EXTRA_INDEX_URL
ARG PIP_TRUSTED_HOST

ENV PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_ROOT_USER_ACTION=ignore \
    PYTHONDONTWRITEBYTECODE=1

RUN python -m venv /opt/venv
ENV PATH=/opt/venv/bin:$PATH

WORKDIR /src
# Контекст отфильтрован .dockerignore: pyproject.toml, kch_tracker/, deploy/, wheels/ (если есть)
COPY . .

RUN --mount=type=secret,id=pip_cert \
    set -eu; \
    # пустой build-arg (docker compose передаёт "") = не задан: иначе pip получит пустой URL
    [ -n "${PIP_INDEX_URL:-}" ] || unset PIP_INDEX_URL; \
    [ -n "${PIP_EXTRA_INDEX_URL:-}" ] || unset PIP_EXTRA_INDEX_URL; \
    [ -n "${PIP_TRUSTED_HOST:-}" ] || unset PIP_TRUSTED_HOST; \
    if [ -s /run/secrets/pip_cert ]; then export PIP_CERT=/run/secrets/pip_cert; fi; \
    if ls wheels/*.whl >/dev/null 2>&1; then \
      echo "pip: офлайн-установка из wheels/ (--no-index)"; \
      pip install --no-cache-dir --no-index --find-links=wheels .; \
    else \
      pip install --no-cache-dir .; \
    fi; \
    python -c "import kch_tracker, fastapi, uvicorn, openpyxl, tzdata; print('kch_tracker', kch_tracker.__version__)"

# ─── рабочий образ ───────────────────────────────────────────────────────────
FROM ${PYTHON_IMAGE}

# UID/GID владельца данных. Каталог ./data на хосте должен принадлежать ему:
#   sudo mkdir -p data backups && sudo chown 10001:10001 data backups
ARG APP_UID=10001
ARG APP_GID=10001

RUN groupadd --system --gid "${APP_GID}" kch \
 && useradd --system --uid "${APP_UID}" --gid kch --no-create-home \
      --home-dir /nonexistent --shell /usr/sbin/nologin kch \
 && mkdir -p /data /backups \
 && chown kch:kch /data /backups

COPY --from=build /opt/venv /opt/venv
COPY deploy/docker-entrypoint.sh /usr/local/bin/kch-entrypoint

ENV PATH=/opt/venv/bin:$PATH \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    TRACKER_DATA_DIR=/data \
    TRACKER_HOST=0.0.0.0 \
    TRACKER_PORT=8080

USER kch
WORKDIR /data
VOLUME ["/data"]
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["python", "-c", "import os,sys,urllib.request as u; r=u.urlopen('http://127.0.0.1:%s/api/health' % os.environ.get('TRACKER_PORT','8080'), timeout=4); sys.exit(0 if r.status == 200 else 1)"]

ENTRYPOINT ["kch-entrypoint"]
CMD ["python", "-m", "kch_tracker", "serve"]

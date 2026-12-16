# КЧ Трекер — короткие команды (запускать из каталога tracker/).
#   make dev                     локальный сервер с демо-данными: http://127.0.0.1:8080
#   make test                    юнит-тесты (pytest без e2e + node --test)
#   make e2e                     браузерные тесты (Playwright)
#   make demo                    статическое демо без сервера: demo/index.html (Node 22 + Python)
#   make docker                  собрать образ kch-tracker:1.0.0
#   make wheels                  колёса для офлайн-сборки образа (python:3.12-slim)
#   make wheels-host             колёса для офлайн-установки в venv на такой же ОС/Python
#   make vps-bundle              офлайн-архив для VPS: dist/kch-tracker-vps-<версия>.tar.gz
#   make loadtest USERS=100      нагрузочный тест против URL (по умолчанию локальный dev)
#
# Корпоративное зеркало/УЦ: make docker PIP_INDEX_URL=… PIP_TRUSTED_HOST=… PIP_CERT=/path/ca.pem

PY        ?= python3
PORT      ?= 8080
DATA      ?= data/dev
IMAGE     ?= kch-tracker:1.0.0
BASE      ?= python:3.12-slim
URL       ?= http://127.0.0.1:$(PORT)/
USERS     ?= 30
EDITS     ?= 50
PIP_INDEX_URL    ?=
PIP_TRUSTED_HOST ?=
PIP_CERT         ?=

# $(if …) splits its arguments on commas: the secret's "id=…,src=…" needs $(comma)
comma := ,
BUILD_ARGS = $(if $(PIP_INDEX_URL),--build-arg PIP_INDEX_URL=$(PIP_INDEX_URL)) \
             $(if $(PIP_TRUSTED_HOST),--build-arg PIP_TRUSTED_HOST=$(PIP_TRUSTED_HOST)) \
             $(if $(PIP_CERT),--secret id=pip_cert$(comma)src=$(abspath $(PIP_CERT)))
PIP_ENV    = $(if $(PIP_INDEX_URL),-e PIP_INDEX_URL=$(PIP_INDEX_URL)) \
             $(if $(PIP_TRUSTED_HOST),-e PIP_TRUSTED_HOST=$(PIP_TRUSTED_HOST)) \
             $(if $(PIP_CERT),-v $(abspath $(PIP_CERT)):/tmp/pip-ca.pem:ro -e PIP_CERT=/tmp/pip-ca.pem)

.PHONY: help dev test e2e demo docker wheels wheels-host vps-bundle loadtest

help:
	@sed -n '2,11p' Makefile

dev:
	TRACKER_DATA_DIR=$(DATA) $(PY) -m kch_tracker serve --demo --host 127.0.0.1 --port $(PORT)

test:
	$(PY) -m pytest -q -m "not e2e"
	@if command -v node >/dev/null 2>&1 && [ -d tests/js ]; then node --test tests/js/; fi

e2e:
	$(PY) -m pytest -q -m e2e tests/e2e

# Один самодостаточный файл demo/index.html (открывается двойным щелчком, без Python и сервера).
# Данные — kch_tracker/demo.py на сегодняшнюю дату (или DEMO_ANCHOR=ГГГГ-ММ-ДД); esbuild — через npx.
demo:
	PYTHON=$(PY) node scripts/build_demo.mjs $(if $(DEMO_ANCHOR),--anchor $(DEMO_ANCHOR))

docker:
	docker build $(BUILD_ARGS) -t $(IMAGE) .

# Колёса собираются В ТОМ ЖЕ образе Python, что и рабочий образ (cp312, manylinux):
# на сервере без интернета `make docker` / `docker build` поставит только из wheels/.
wheels:
	mkdir -p wheels
	docker run --rm --user "$$(id -u):$$(id -g)" -e HOME=/tmp -v "$(CURDIR)":/src:ro -v "$(CURDIR)/wheels":/wheels \
	  $(PIP_ENV) $(BASE) sh -c 'cp -r /src/pyproject.toml /src/kch_tracker /tmp/ && cd /tmp && \
	    pip wheel --no-cache-dir --disable-pip-version-check -w /wheels . "setuptools>=64" wheel'
	@ls wheels | sed 's/^/  /'

wheels-host:
	$(PY) -m pip wheel --no-cache-dir -w wheels . "setuptools>=64" wheel

# Архив для установки на внешний сервер одной командой (deploy/vps/README.md): установщик,
# шаблоны и колёса всех зависимостей для Debian 12 (cp311) и Ubuntu 24.04 (cp312).
VPS_PIP_ENV = $(if $(PIP_INDEX_URL),PIP_INDEX_URL=$(PIP_INDEX_URL)) \
              $(if $(PIP_TRUSTED_HOST),PIP_TRUSTED_HOST=$(PIP_TRUSTED_HOST)) \
              $(if $(PIP_CERT),PIP_CERT=$(abspath $(PIP_CERT)))
vps-bundle:
	env PY=$(PY) $(strip $(VPS_PIP_ENV)) bash scripts/build_vps_bundle.sh

loadtest:
	$(PY) scripts/loadtest.py --url $(URL) --users $(USERS) --edits $(EDITS)

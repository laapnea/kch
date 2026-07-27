# RUNBOOK — КЧ релиз 2026Q2

Операционный гайд для прогона релиза в боевой Teradata. Для **методологии** см. `methodology.md`.

---

## Быстрый старт (с нуля)

```bash
cd kch_release_2026q2
pip install -e .[db]                       # установка зависимостей + Teradata-клиент
python3 check_sessions.py                  # посмотреть нет ли висящих сессий
python3 run_all.py --force-prepare-dicts   # полный e2e прогон
```

После завершения:
- `data/df_fte_*.parquet × 8` — FTE на магазин по 8 сценариям
- `release_effects.xlsx` — сводка эффектов
- `viz/*.png × 7` — графики для презентации

**Время:** ~2 часа на workers=2, ~3 часа на workers=1.

---

## Команды-шпаргалка

| Что | Команда |
|---|---|
| Полный прогон с нуля | `python3 run_all.py --force-prepare-dicts` |
| Полный прогон (parquet'ы свежие) | `python3 run_all.py` |
| Один сценарий (smoke-test) | `python3 run_all.py --only s0_baseline --force-prepare-dicts` |
| Несколько сценариев | `python3 run_all.py --only s5_1733_box s7_all_combined` |
| Без Teradata, только xlsx+viz | `python3 run_all.py --skip-prog` |
| Другой месяц | `python3 run_all.py --month 202607` |
| Меньше параллельности (если TDWM abort часто) | `python3 run_all.py --force-prepare-dicts --workers 1` |
| Перезаписать эталоны методологии | `python3 run_all.py --refresh-refs` (⚠ см. ниже) |
| Только справочники | `python3 prepare_dicts.py` |
| Только эффекты + viz | `python3 effects.py --month 202605 && python3 viz_effects.py` |
| Cross-review L1 | `python3 validate.py` |
| Список своих Teradata-сессий | `python3 check_sessions.py` |
| Прибить висящие сессии | `python3 check_sessions.py --kill-old` |

---

## Архитектура запуска

```
run_all.py (orchestrator)
   │
   ├─ pre-flight план — что будет перезаписано (защита от случайных правок)
   │
   ├─ prepare_dicts.py — если parquet'ы отсутствуют или --force-prepare-dicts
   │   ├─ PHASE 0: DROP store42.kch_dict_*  (Error 3807 игнорируется)
   │   ├─ PHASE 1: CREATE 17 справочников (последовательно)
   │   ├─ PHASE 2: chunked INSERT (параллельно × workers, retry на 3134/3153)
   │   ├─ EXPORT-A: 17 kch_dict_*.parquet  (ВСЕГДА перезаписываются)
   │   └─ EXPORT-B: chrono_1 + v_whs_attrs (только если файла нет ИЛИ --refresh-refs)
   │
   ├─ 8 сценариев (для каждого):
   │   ├─ pre-drop tmp_prihods_<tag> и retro_test45_d_<tag>  (3807 игнорится)
   │   ├─ drivers.sql: seq-группы + par-группы (chunked INSERT параллельно)
   │   ├─ algo.sql: последний SELECT → DataFrame
   │   ├─ save → data/df_fte_<tag>.parquet
   │   └─ post-cleanup (finally): dropнуть intermediate-таблицы
   │
   ├─ effects.py → release_effects.xlsx
   └─ viz_effects.py → viz/*.png
```

---

## Структура `data/`

| Файл | Источник | Перезапись |
|---|---|---|
| `kch_dict_whs.parquet` | `store42.kch_dict_whs` | при каждом prepare_dicts |
| `kch_dict_whs_days.parquet` | `store42.kch_dict_whs_days` | при каждом prepare_dicts |
| `kch_dict_shb.parquet` | `store42.kch_dict_shb` | при каждом prepare_dicts |
| `kch_dict_indic.parquet` | `store42.kch_dict_indic` | при каждом prepare_dicts |
| ... (всего 17 daily) | | |
| **`chrono_1.parquet`** | `store42.chrono_1` | **только `--refresh-refs`** — это ЭТАЛОН методологии |
| **`v_whs_attrs.parquet`** | `select ... from v_whs` | **только `--refresh-refs`** — атрибуты редко меняются |
| `df_fte_<tag>.parquet × 8` | SELECT из algo.sql | при каждом прогоне сценария |

⚠ **chrono_1 = эталон методологии** (драйверы, time_sec, dr_name). При случайной перезаписи теряется база для validate.py и сверки с методологом. Защита: по умолчанию не трогается.

---

## Возможные проблемы и решения

### Error 3134 `request was aborted by an ABORT SESSION command`

**Причина:** TDWM watchdog Teradata прибил долгую сессию. Чаще ночью (~02:00-06:00 — окно maintenance).

**Что делает скрипт:** retry × 3 с паузой 30с + переподключение сессии. Видно в логах `↻ aborted (TDWM), retry через 30с`.

**Если retry не помог:**
1. Снизить параллелизм: `--workers 1`
2. Перенести прогон на дневное время (10:00-18:00)
3. Подождать окончания maintenance

### Error 3153 `Insufficient resources` (throttle)

**Причина:** превышен лимит TDWM-сессий или CPU.

**Что делает скрипт:** retry × 3 с паузой 30с.

**Если retry не помог:**
- `python3 check_sessions.py --kill-old` — прибить свои висящие сессии (если есть)
- `--workers 1`

### Error 3803 `Table already exists`

**Причина:** intermediate-таблица от прошлого прогона осталась (Ctrl+C, network drop).

**Решение:** pre-drop в `run_scenario` автоматически дропает таблицы до создания. Не должно повторяться. Если повторяется → `python3 check_sessions.py --kill-old` + перезапуск.

### Error 3807 `Object does not exist`

**Причина:** DROP несуществующей таблицы (например, в cleanup-блоке).

**Что делает скрипт:** `_safe_drop` игнорирует 3807. Не должно вызывать падения. Если упало с 3807 на SELECT/INSERT → значит таблица не создалась на предыдущем шаге, смотри логи выше.

### Error 2646 `No more spool space`

**Причина:** запрос съел спул-лимит юзера.

**Решение:**
- `--workers 1` (меньше параллельных INSERT — меньше спула)
- Если на конкретном сценарии — увеличить chunking (32 chunks вместо 16) — требует regenerate generate.py

### Прогон висит на одном chunk > 10 минут

**Причина:** TDWM или другой пользователь съел ресурс.

**Решение:**
- Подождать ~5 минут — retry на 3134 сработает если abort
- `Ctrl+C` → finally подчистит intermediate → перезапустить

### `Hostname lookup failed for teradata`

**Причина:** VPN отключён или нет сетевого доступа.

**Решение:** включить VPN, проверить `ping teradata` (или вместо teradata — название хоста из `db`-config).

### parquet'ы пропали из data/

**Причина:** `rm -rf data/` или случайный `cp -r` без `cp -r data/` обратно.

**Решение:**
1. Если есть backup в `/tmp/kch_release_BACKUP/data/` — `cp -r /tmp/kch_release_BACKUP/data/*.parquet data/`
2. Если нет — `python3 run_all.py --force-prepare-dicts --refresh-refs` (полная пересборка ~25 мин + scenarios)

---

## Чек-лист перед прогоном на боевой

- [ ] VPN включён, доступ к Teradata есть (`ping teradata`)
- [ ] `pip install -e .[db]` отработал (есть библиотека `db`)
- [ ] `python3 check_sessions.py` — нет старых сессий (если есть → `--kill-old`)
- [ ] `python3 validate.py` → 86/86 PASS
- [ ] Время суток: 08:00-22:00 (избегать ночного maintenance)
- [ ] `df_fte_*.parquet` от прошлого прогона backup'нуты если нужно: `cp -r data/ data_$(date +%Y%m%d)/`
- [ ] Свободно ≥ 5GB на диске для parquet + xlsx + viz

---

## Чек-лист после прогона

- [ ] Все 8 `df_fte_*.parquet` есть в `data/`
- [ ] `release_effects.xlsx` сгенерирован, открывается без ошибок
- [ ] 7 PNG в `viz/`
- [ ] `python3 validate.py` всё ещё 86/86 PASS
- [ ] Sanity check: `s5a_1731_forecast` Δ FTE ≈ 0 (placeholder)
- [ ] Sanity check: Δ FTE по магазинам распределены разумно (нет outliers > 50% FTE)
- [ ] Backup: `cp -r data/ data_$(date +%Y%m%d)/` если результаты важны

---

## Контакты при поломке

1. Логи прогона — `python3 run_all.py 2>&1 | tee log_$(date +%Y%m%d).txt`
2. Полная диагностика — приложить `log_*.txt` + содержимое `data/` (ls) + что ввели
3. Срочный rollback — восстановить `/tmp/kch_release_BACKUP/` если есть, иначе git checkout

---

## TLDR

```bash
python3 check_sessions.py && python3 run_all.py --force-prepare-dicts --workers 2
```

Если упадёт — `python3 check_sessions.py --kill-old` и перезапустить с тем же. Если опять упадёт — `--workers 1`.

# КЧ — релиз 2026Q2

5 методологических правок Калькулятора численности + 1 архитектурный фикс. 8 сценариев.

## С нуля → готовые эффекты + датавиз

**Один заход, нулевая ручная работа:**

```bash
pip install -e .              # установка зависимостей
python3 run_all.py            # всё остальное само
```

`run_all.py` делает 4 шага автоматически:

| # | Шаг | Что делает | Куда пишет |
|---|---|---|---|
| 1 | `prepare_dicts.py` | если parquet'ов нет — прогон `prepare_dicts.sql` + выгрузка 19 таблиц из Teradata | `data/kch_dict_*.parquet` × 17, `v_whs_attrs.parquet`, `chrono_1.parquet` |
| 2 | прогон 8 сценариев | `scenarios/sN/drivers.sql + algo.sql` каждый | `data/df_fte_<tag>.parquet` × 8 |
| 3 | `effects.py` | подсчёт Δ FTE по сценариям, регионам, форматам, store-level | `release_effects.xlsx` |
| 4 | `viz_effects.py` | 5 PNG-чартов: waterfall, по сценариям, по регионам, по форматам, распределение | `viz/*.png` |

## Опции

```bash
python3 run_all.py --month 202605                       # другой месяц
python3 run_all.py --only s0_baseline s7_all_combined   # только 2 сценария
python3 run_all.py --skip-prog                          # parquets уже есть → effects + viz
python3 run_all.py --force-prepare-dicts                # пересобрать справочники
```

## Шаги по отдельности

```bash
python3 prepare_dicts.py              # SQL + выгрузка → data/*.parquet
python3 prepare_dicts.py --skip-sql   # только выгрузка (SQL уже прогнан)

python3 effects.py --month 202604     # parquets → release_effects.xlsx
python3 viz_effects.py                # parquets → viz/*.png
python3 validate.py                   # L1 cross-review (83 проверки)
```

## Структура

```
kch_release_2026q2/
├── data/                — 26 parquet (17 dict + v_whs_attrs + chrono_1 + 8 df_fte)
├── scenarios/sN/        — 8 сценариев (drivers.sql + algo.sql, bench-codestyle)
├── viz/                 — 5 PNG-чартов
│
├── prepare_dicts.sql    — DDL: drop+create+chunked insert 17 справочников
├── prepare_dicts.py     — Python-обёртка: SQL + выгрузка в parquet
│
├── run_all.py           — оркестратор end-to-end
├── effects.py           — расчёт эффектов → release_effects.xlsx
├── viz_effects.py       — PNG-чарты → viz/
├── validate.py          — L1 cross-review (83 проверки)
│
├── methodology.md       — методология + 8 сценариев + sanity checks
├── README.md            — этот файл
├── pyproject.toml       — pandas + pyarrow + openpyxl + matplotlib + db
│
└── release_effects.xlsx — итоговая выгрузка (генерируется)
```

## Требования

- Python 3.11+
- Teradata-доступ + корпоративная библиотека `db` (см. `pyproject.toml[db]`)
- Свободные TDWM-слоты (для PHASE 2 chunked INSERT в `prepare_dicts.py`)

## Документация

- **`methodology.md`** — методология 5 правок и 8 сценариев (для методолога + аналитиков)
- **`RUNBOOK.md`** — операционный гайд: команды, ошибки, чек-листы (для запуска в проде)
- **`CHANGELOG.md`** — хронология изменений в релизе (что/когда/почему правили)

## Таск-трекер команды → [tracker/README.md](tracker/README.md)

«КЧ Трекер» — замена Google-таблицы «Бэклог» в стиле Notion: одна база задач с представлениями «Таблица», «Доска» и «Хронология», личные страницы в эрах Тейлор Свифт, «Статистика», совместная работа в реальном времени, приложение на телефоне, развёртывание под корп-VPN.
Как запустить, перенести данные и развернуть — [tracker/README.md](tracker/README.md). Как устроена асинхронная обработка событий — [tracker/ARCHITECTURE.md](tracker/ARCHITECTURE.md).

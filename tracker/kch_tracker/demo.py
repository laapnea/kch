"""Synthetic demo data (invented tasks of an analytics team — NOT real data).

`build_demo(today)` returns an ImportResult-shaped dict that is loaded through
the same `import.replace` path as an Excel import (so it emits `import.done`).
Dates are relative to `today`: past, current and future work, some overdue,
some due within 3 days, some without dates, some archived, some depending on
other tasks, plus a few deliberate data-quality issues for the checks view.
"""

from __future__ import annotations

import random
from datetime import date, datetime, time, timedelta, UTC
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from . import db, domain

PEOPLE = list(domain.DEFAULT_ERA_MAP)  # Иван, Аида, Катя, Андрей, Юля, Артем, Соня, Данила, Даня, Саша

# (stream, type, title) — invented titles
_CATALOG: list[tuple[str | None, str, str]] = [
    ("КЧ ММ", "Реализация первой версии", "Модель нормативов численности для магазинов у дома"),
    ("КЧ ММ", "Доработка методологии", "Учесть сезонность трафика в расчёте смен"),
    ("КЧ ММ", "Change", "Перевести справочник форматов на новую классификацию"),
    ("КЧ ММ", "BugFix", "Двойной учёт возвратов в витрине операций касс"),
    ("КЧ ММ", "Расчет эффекта", "Оценить эффект пилота самокасс в 12 магазинах"),
    ("КЧ ММ", "Сверка", "Сверить фактические часы с табелем за квартал"),
    ("КЧ ММ", "Исследование", "Зависимость времени выкладки от площади торгового зала"),
    ("КЧ МК", "Реализация первой версии", "Норматив численности для магазинов косметики"),
    ("КЧ МК", "Доработка методологии", "Пересмотреть коэффициенты для консультантов зала"),
    ("КЧ МК", "Формирование БТ", "Бизнес-требования к отчёту по загрузке смен"),
    ("КЧ МК", "Сверка", "Сверка численности с HR-системой по регионам"),
    ("КЧ МК", "BugFix", "Пропуски данных по новым магазинам в расчёте"),
    ("КЧ БФ", "Реализация первой версии", "Первичная модель для большого формата"),
    ("КЧ БФ", "Исследование", "Кластеризация гипермаркетов по профилю трафика"),
    ("КЧ БФ", "Расчет эффекта", "Эффект перераспределения персонала между отделами"),
    ("КЧ БФ", "Формирование БТ", "Требования к витрине производительности отделов"),
    ("Марафон", "Change", "Обновить методику подсчёта баллов марафона"),
    ("Марафон", "Расчет эффекта", "Итоги марафона эффективности за месяц"),
    ("Марафон", "AdHoc", "Выгрузка лидеров марафона для коммуникации"),
    ("Марафон", "Сверка", "Проверка корректности метрик участников марафона"),
    ("Автоматизация AdminPEX", "Реализация первой версии", "Автозагрузка графиков смен в AdminPEX"),
    ("Автоматизация AdminPEX", "Change", "Параметризовать выгрузку по филиалам"),
    ("Автоматизация AdminPEX", "BugFix", "Падение ночной выгрузки при пустом справочнике"),
    ("Автоматизация AdminPEX", "Формирование БТ", "БТ на интеграцию расчёта с AdminPEX"),
    ("Ad-hoc КЧ ММ", "AdHoc", "Запрос региона: численность по 30 магазинам"),
    ("Ad-hoc КЧ ММ", "AdHoc", "Срез по переработкам за праздничные дни"),
    ("Ad-hoc КЧ ММ", "AdHoc", "Сравнить нормативы двух форматов для дирекции"),
    ("Ad-hoc КЧ ММ", "AdHoc", "Подготовить цифры к операционному комитету"),
    ("Режимы работы", "Исследование", "Влияние ночного режима на выручку и численность"),
    ("Режимы работы", "Расчет эффекта", "Эффект сокращения часов работы в малых городах"),
    ("Режимы работы", "Доработка методологии", "Учесть режимы работы в расчёте норматива"),
    ("Прочие задачи", "AdHoc", "Обновить шаблон ежемесячного отчёта"),
    ("Прочие задачи", "Исследование", "Обзор open-source инструментов планирования смен"),
    ("Прочие задачи", "Change", "Перенести расчёты из ноутбуков в пакет"),
    ("Доступы", "AdHoc", "Доступ к схеме витрин для новых аналитиков"),
    ("Доступы", "AdHoc", "Продлить сервисную учётку для ночных расчётов"),
    ("Доступы", "AdHoc", "Права на чтение данных HR-системы"),
    ("Инфраструктура", "Change", "Переезд расчётов на новый сервер"),
    ("Инфраструктура", "BugFix", "Нехватка памяти при полном пересчёте сети"),
    ("Инфраструктура", "Реализация первой версии", "Мониторинг длительности ночных джобов"),
    ("Инфраструктура", "Change", "Обновить версии библиотек в окружении расчётов"),
    ("Наем", "AdHoc", "Тестовое задание для кандидатов в аналитики"),
    ("Наем", "AdHoc", "Провести интервью с кандидатами на позицию junior"),
    ("Наем", "Формирование БТ", "Онбординг-план для нового сотрудника"),
    ("Планировщик", "Реализация первой версии", "Прототип планировщика смен на неделю"),
    ("Планировщик", "Доработка методологии", "Ограничения по минимальной смене в планировщике"),
    ("Планировщик", "Исследование", "Сравнить эвристику и оптимизатор на 50 магазинах"),
    ("Планировщик", "BugFix", "Планировщик ставит смены в выходной магазина"),
    ("Образовательный проекты", "Стрим", "Внутренний семинар по SQL-оконным функциям"),
    ("Образовательный проекты", "Стрим", "Курс по A/B-тестам для команды"),
    ("Образовательный проекты", "Исследование", "Разбор статьи о прогнозировании трафика"),
    ("КЧ ММ", "Change", "Добавить в отчёт разрез по типу населённого пункта"),
    ("КЧ ММ", "Доработка методологии", "Новая формула для времени приёмки товара"),
    ("КЧ ММ", "Формирование БТ", "БТ на дашборд отклонений факта от норматива"),
    ("КЧ МК", "Change", "Обновить список магазинов-исключений"),
    ("КЧ МК", "Расчет эффекта", "Оценка эффекта новой схемы смен косметики"),
    ("КЧ БФ", "Сверка", "Сверка площадей торговых залов с реестром"),
    ("КЧ БФ", "Change", "Выделить отдел кулинарии в отдельный драйвер"),
    ("Марафон", "Формирование БТ", "Требования к рейтингу филиалов"),
    ("Автоматизация AdminPEX", "Change", "Логирование и алерты для загрузки графиков"),
    ("Ad-hoc КЧ ММ", "AdHoc", "Срочный расчёт численности для новых открытий"),
    ("Режимы работы", "Сверка", "Сверить режимы работы с картографическим сервисом"),
    ("Прочие задачи", "AdHoc", "Актуализировать глоссарий метрик команды"),
    ("Инфраструктура", "Реализация первой версии", "Резервное копирование результатов расчётов"),
    ("Планировщик", "Change", "Экспорт плана смен в Excel для управляющих"),
    ("КЧ ММ", "Исследование", "Анализ выбросов в данных о длительности операций"),
    ("КЧ ММ", "BugFix", "Некорректные даты открытия у части магазинов"),
    ("КЧ МК", "Исследование", "Профиль спроса на консультации по часам"),
    ("КЧ БФ", "Доработка методологии", "Норматив для зоны самообслуживания фреш"),
    ("Марафон", "AdHoc", "Презентация итогов квартала для руководства"),
    ("Доступы", "AdHoc", "Отозвать доступы у завершивших проект"),
    ("Наем", "AdHoc", "Подготовить описание вакансии middle-аналитика"),
    ("Автоматизация AdminPEX", "Сверка", "Сверка загруженных графиков с исходным планом"),
    ("Планировщик", "Формирование БТ", "Сценарии использования планировщика директором"),
    ("Режимы работы", "AdHoc", "Список магазинов с круглосуточным режимом"),
    ("Образовательный проекты", "Стрим", "Воркшоп по визуализации данных"),
    ("Прочие задачи", "Change", "Единый стиль графиков в отчётах"),
    (None, "AdHoc", "Разобрать входящие запросы за неделю"),
    (None, "Исследование", "Идеи для автоматизации рутинных выгрузок"),
    ("КЧ ММ", "Расчет эффекта", "Пересчитать эффект после обновления данных трафика"),
]

_PROGRESS = [
    "Собраны исходные данные", "Черновик расчёта готов", "Ждём данные от смежной команды",
    "Согласовываем подход", "Готово на 70%", "Осталось оформить выводы", "Код на ревью",
    "Прогнан на тестовой выборке",
]
_COMMENTS = [
    "Уточнить у заказчика формат результата", "Приоритет подтверждён на планёрке",
    "Нужна встреча с владельцем данных", "Есть риск сдвига из-за отпуска",
    "Результат нужен к операционному комитету", "Связано с задачей соседней команды",
]
_DEP_NOTES = ["данные от ДИТ", "согласование методологии", "доступы к витрине"]


def build_demo(today: date | None = None, *, seed: int = 20260730) -> dict:
    """Deterministic (for a given `today` and seed) ImportResult-shaped data."""
    today = today or date.today()
    rnd = random.Random(seed)
    dicts = domain.default_dicts()
    types = [it["value"] for it in dicts["type"]]
    priorities = [it["value"] for it in dicts["priority"]]

    def d(offset: int) -> str:
        return (today + timedelta(days=offset)).isoformat()

    # status plan (80 tasks): covers every status, plus a few without one
    plan = (["Done"] * 18 + ["Cancelled"] * 4 + ["In Progress"] * 20 + ["Review"] * 8
            + ["Blocked"] * 6 + ["Backlog"] * 20 + [None] * 4)
    rnd.shuffle(plan)
    tasks: list[dict[str, Any]] = []
    for i, (stream, typ, title) in enumerate(_CATALOG[:80]):
        num = i + 1
        status = plan[i]
        owner = PEOPLE[i % len(PEOPLE)] if i not in (17, 58) else None
        if typ not in types:
            typ = rnd.choice(types)
        priority = rnd.choice(priorities) if i % 9 != 4 else None
        start = end = deadline = None
        if status in ("Done", "Cancelled"):
            s = -rnd.randint(15, 80)
            start, end = d(s), d(s + rnd.randint(2, 14))
            deadline = end if rnd.random() < 0.6 else None
        elif status == "In Progress":
            s = -rnd.randint(1, 25)
            start, end = d(s), d(rnd.randint(1, 25))
            deadline = d(rnd.randint(-8, -1)) if i % 5 == 0 else d(rnd.randint(0, 3)) if i % 5 == 1 else end
        elif status == "Review":
            start, end = d(-rnd.randint(5, 20)), d(rnd.randint(-2, 2))
            deadline = d(rnd.randint(0, 3))
        elif status == "Blocked":
            start = d(-rnd.randint(3, 30))
            deadline = d(rnd.randint(-10, 10))
        elif status == "Backlog":
            if i % 3:
                s = rnd.randint(3, 45)
                start, end = d(s), d(s + rnd.randint(3, 20))
                deadline = end if rnd.random() < 0.5 else None
        else:  # no status — some without dates at all
            if i % 2:
                start = d(rnd.randint(-5, 5))
        created_days_ago = rnd.randint(0, 84)
        if start and date.fromisoformat(start) < today:
            created_days_ago = max(created_days_ago, (today - date.fromisoformat(start)).days)
        created_local = datetime.combine(today - timedelta(days=created_days_ago),
                                         time(9 + rnd.randint(0, 8), rnd.randint(0, 59)))
        tasks.append({
            "id": f"T-{num}", "num": num, "title": title, "stream": stream,
            "jira": f"https://jira.example.local/browse/DEMO-{100 + num}" if rnd.random() < 0.4 else None,
            "type": typ, "status": status, "owner": owner, "priority": priority,
            "start_date": start, "end_date": end, "deadline": deadline,
            "depends_on": None,
            "progress": rnd.choice(_PROGRESS) if status in ("In Progress", "Review", "Blocked") and rnd.random() < 0.7 else None,
            "comment": rnd.choice(_COMMENTS) if rnd.random() < 0.3 else None,
            "archived": False, "rank": float(num),
            "created_at": created_local.replace(tzinfo=ZoneInfo("Europe/Moscow")).astimezone(UTC),
            "created_by": rnd.choice(PEOPLE),
        })

    # dependencies on earlier tasks
    for i in (6, 11, 20, 26, 33, 40, 47, 52, 61, 70):
        ref = rnd.randint(1, i)
        text = f"T-{ref}"
        if i % 2 == 0:
            text += f", {rnd.choice(_DEP_NOTES)}"
        tasks[i]["depends_on"] = text
    # archive a few old finished tasks
    finished = [t for t in tasks if t["status"] in ("Done", "Cancelled")]
    for t in finished[:6]:
        t["archived"] = True
    # deliberate data-quality issues (end < start, deadline < end)
    for t in tasks:
        if t["status"] == "Backlog" and t["start_date"] and t["end_date"]:
            t["end_date"], t["start_date"] = t["start_date"], t["end_date"]
            break
    for t in reversed(tasks):
        if t["status"] == "In Progress" and t["end_date"] and t["deadline"] and t["deadline"] >= t["end_date"]:
            t["deadline"] = (date.fromisoformat(t["end_date"]) - timedelta(days=2)).isoformat()
            break

    return {
        "tasks": tasks,
        "dicts": dicts,
        "warnings": [],
        "drift": [],
        "summary": {"source": "demo", "tasks": len(tasks),
                    "archived": sum(1 for t in tasks if t["archived"])},
    }


def seed(db_path: str | Path, *, tz: str = "Europe/Moscow", replace: bool = False,
         today: date | None = None) -> dict | None:
    """Load demo data via import.replace. Returns the response, or None if the
    DB already has tasks and replace is False. Server must be stopped (CLI) or
    not yet started (lifespan)."""
    from .processor import apply_import, run_offline

    if today is None:
        today = datetime.now(ZoneInfo(tz)).date()

    def fn(conn):
        if db.count_tasks(conn) and not replace:
            return None
        resp, _ = apply_import(conn, build_demo(today), "demo", domain.now_iso(), tz)
        return resp

    return run_offline(db_path, fn)


def seed_if_empty(db_path: str | Path, *, tz: str = "Europe/Moscow") -> dict | None:
    """--demo / TRACKER_DEMO=1: seed only a pristine DB (no tasks, no events)."""
    db.init_db(db_path)
    with db.read_conn(db_path) as conn:
        if db.count_tasks(conn) or db.max_seq(conn):
            return None
    return seed(db_path, tz=tz, replace=False)

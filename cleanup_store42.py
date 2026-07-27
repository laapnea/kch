"""Зачистка store42 от служебных таблиц КЧ перед сборкой с нуля.

Дропает ТОЛЬКО таблицы проекта КЧ по маскам (пересоздаются прогоном):
  kch_dict_%          словари (пересоберёт prepare_dicts)
  tmp_prihods_%       времянки сценариев (могли остаться от упавших прогонов)
  tmp_whs_%           времянки сценариев
  tmp_fact_inc_%      времянки s5/s7
  retro_test45_%      витрины сценариев
  kch_data_%          прод-витрины s7

НЕ трогает всё остальное (например aaa_grad_% — другой проект).

Запуск (VPN): python3 cleanup_store42.py            # показать план и дропнуть
              python3 cleanup_store42.py --dry-run  # только показать
"""
import argparse
import time

MASKS = ["KCH_DICT_%", "TMP_PRIHODS_%", "TMP_WHS_%", "TMP_FACT_INC_%",
         "RETRO_TEST45_%", "KCH_DATA_%"]


def _exec(td, sql):
    for attempt in range(6):
        try:
            return td.exec(sql=sql, close_con=False)
        except Exception as e:
            if any(x in str(e) for x in ("395", "493", "3153", "3134")) and attempt < 5:
                print(f"  ↻ ретрай ({str(e)[:50]}…), жду 60с"); time.sleep(60)
                continue
            raise


def main(dry: bool):
    import db
    td = db.Teradata()
    try:
        like = " or ".join(f"t.tablename like '{m}'" for m in MASKS)
        df = _exec(td, f"""
            select t.tablename
                ,cast(sum(s.currentperm)/1024/1024 as decimal(12,1)) as mb
            from dbc.tablesv t
            join dbc.tablesizev s
                on s.databasename = t.databasename and s.tablename = t.tablename
            where t.databasename = 'STORE42' and ({like})
            group by 1 order by 2 desc""")
        df.columns = [c.lower() for c in df.columns]
        if df.empty:
            print("store42: подходящих таблиц нет — уже чисто"); return
        total = df["mb"].sum()
        print(f"К удалению {len(df)} таблиц, {total:,.0f} МБ:")
        print(df.to_string(index=False))
        if dry:
            print("\n--dry-run: ничего не дропаю"); return
        ok = fail = 0
        for t in df["tablename"]:
            try:
                _exec(td, f"drop table store42.{t.strip()}")
                ok += 1; print(f"  ✓ drop {t.strip()}")
            except Exception as e:
                if "3807" in str(e):
                    ok += 1; continue
                fail += 1; print(f"  ✗ {t.strip()}: {str(e)[:80]}")
        print(f"\nИтог: дропнуто {ok}, ошибок {fail}; освобождено ~{total:,.0f} МБ")
    finally:
        try: td.close()
        except Exception: pass


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--dry-run", action="store_true")
    main(p.parse_args().dry_run)

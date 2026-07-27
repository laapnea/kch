"""Проверка открытых сессий Teradata для текущего пользователя.

Зачем: после прерывания прогона (Ctrl+C, разрыв сети, падение Teradata)
могут остаться висящие сессии. Они занимают TDWM-слот → будущие
запуски ловят throttle 3153 "Insufficient resources".

Запуск:
    python3 check_sessions.py                # список своих сессий
    python3 check_sessions.py --all          # все сессии (если есть права)
    python3 check_sessions.py --kill 12345   # abort конкретную сессию
    python3 check_sessions.py --kill-old     # abort сессии старше 10 минут
"""
import argparse
from datetime import datetime, timedelta


def _now() -> str:
    return datetime.now().strftime("%H:%M:%S")


def list_sessions(scope: str = "me") -> "pd.DataFrame | None":
    """Возвращает DataFrame со списком сессий.

    scope='me'  — только текущего пользователя
    scope='all' — все (если есть права на dbc.sessioninfovx)

    Колонки dbc.sessioninfovx (Teradata 17+):
      HostNo, SessionNo, UserName, AccountName, LogonDate, LogonTime,
      ClientIpAddress, LogonSource, ...
    """
    import db
    td = db.Teradata()
    try:
        where_user = "" if scope == "all" else " and lower(username) = lower(user)"
        sql = f"""
            select
                sessionno     as session_id
                ,username
                ,accountname  as account_name
                ,logondate    as logon_date
                ,logontime    as logon_time
                ,logonsource  as logon_source
            from dbc.sessioninfovx
            where 1=1{where_user}
            order by logondate desc, logontime desc
        """
        df = td.exec(sql=sql, close_con=False)
        df.columns = [c.lower() for c in df.columns]
        return df
    finally:
        try: td.close()
        except Exception: pass


def kill_session(session_id: int) -> bool:
    """Abort session по ID. Возвращает True при успехе."""
    import db
    td = db.Teradata()
    try:
        td.exec(sql=f"abort session {session_id}", close_con=False)
        print(f"  ✓ session {session_id} aborted")
        return True
    except Exception as e:
        print(f"  ✗ session {session_id}: {str(e)[:200]}")
        return False
    finally:
        try: td.close()
        except Exception: pass


def kill_old(threshold_min: int = 10) -> int:
    """Abort все сессии текущего пользователя старше threshold_min минут.

    Считается logon_dt + logon_tm vs now. Возвращает число прибитых сессий.
    Текущая сессия (этого скрипта) защищена — она самая свежая.
    """
    df = list_sessions(scope="me")
    if df is None or df.empty:
        print("  Нет активных сессий")
        return 0

    now = datetime.now()
    killed = 0
    for _, row in df.iterrows():
        try:
            t = row["logon_time"]
            d = row["logon_date"]
            logon = datetime.combine(d, t) if hasattr(d, "year") else datetime.strptime(f"{d} {t}", "%Y-%m-%d %H:%M:%S")
            age_min = (now - logon).total_seconds() / 60
        except Exception:
            age_min = 999

        if age_min < threshold_min:
            print(f"  ↷ skip session {row['session_id']} (age {age_min:.1f}min — свежая)")
            continue

        print(f"  → kill session {row['session_id']} (age {age_min:.1f}min)")
        if kill_session(int(row["session_id"])):
            killed += 1
    return killed


def print_sessions(df) -> None:
    if df is None or df.empty:
        print("  Нет активных сессий")
        return
    print(f"  Найдено: {len(df)} сессий\n")
    # Pretty-print: id, user, age, account
    now = datetime.now()
    for _, row in df.iterrows():
        try:
            t = row["logon_time"]
            d = row["logon_date"]
            logon = datetime.combine(d, t) if hasattr(d, "year") else datetime.strptime(f"{d} {t}", "%Y-%m-%d %H:%M:%S")
            age = now - logon
            age_str = f"{int(age.total_seconds() // 60)}m {int(age.total_seconds() % 60)}s"
        except Exception:
            age_str = "?"
        print(f"    session={row['session_id']:<10} user={row['username']:<20} age={age_str:<10} "
              f"src={(row.get('logon_source') or '')[:30]}")


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--all", action="store_true", help="все сессии (не только свои)")
    p.add_argument("--kill", type=int, metavar="ID", help="abort session по id")
    p.add_argument("--kill-old", action="store_true", help="abort свои сессии старше --threshold минут")
    p.add_argument("--threshold", type=int, default=10, help="минут для --kill-old (default 10)")
    a = p.parse_args()

    if a.kill is not None:
        print(f"[{_now()}] Kill session {a.kill}:")
        return 0 if kill_session(a.kill) else 1

    if a.kill_old:
        print(f"[{_now()}] Kill своих сессий старше {a.threshold} мин:")
        n = kill_old(threshold_min=a.threshold)
        print(f"\n  Прибито: {n}")
        return 0

    scope = "all" if a.all else "me"
    print(f"[{_now()}] Сессии Teradata ({scope}):")
    df = list_sessions(scope=scope)
    print_sessions(df)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

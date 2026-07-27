#!/bin/zsh
# Автовосстановление после VPN-дауна 2026-07-20:
# ждёт VPN → достраивает kch_dict_sku_in_rest (prepare_dicts --resume) → прогон июня (run_june_1733 --run)
cd "/Users/arslanovaaida/Desktop/Задачи/help_meee/kch_release_2026q2"
LOG="_auto_resume_1733.log"
echo "[$(date +%H:%M:%S)] жду VPN (nslookup teradata), проверка раз в 60с, максимум 3 ч" >> "$LOG"
for i in {1..180}; do
  if nslookup -timeout=5 teradata >/dev/null 2>&1; then
    echo "[$(date +%H:%M:%S)] VPN поднялся (попытка $i) — стартую prepare_dicts --resume" >> "$LOG"
    python3 prepare_dicts.py --resume >> "$LOG" 2>&1
    rc=$?
    echo "[$(date +%H:%M:%S)] prepare_dicts rc=$rc" >> "$LOG"
    if [ $rc -eq 0 ]; then
      echo "[$(date +%H:%M:%S)] стартую run_june_1733 --run" >> "$LOG"
      cd review_1733_june && python3 run_june_1733.py --run >> "../$LOG" 2>&1
      echo "[$(date +%H:%M:%S)] run_june_1733 rc=$?" >> "../$LOG"
    fi
    exit 0
  fi
  sleep 60
done
echo "[$(date +%H:%M:%S)] VPN так и не поднялся за 3 ч — выходим" >> "$LOG"

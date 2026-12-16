#!/usr/bin/env python3
"""Нагрузочный тест КЧ Трекера: N виртуальных пользователей правят задачи одновременно.

Каждый виртуальный пользователь (ВП) ведёт себя как вкладка браузера:
  1) входит (api/login), берёт снимок (api/bootstrap), открывает SSE-поток
     (api/stream?since=<seq>) и строит СВОЁ локальное состояние из снимка +
     событий потока (та же семантика, что у фронтенда: версия задачи растёт →
     снимок заменяется);
  2) делает M правок с паузами «на подумать»: правки «горячего» набора общих
     задач (разные поля → должны слиться; одно поле → конфликт), правки любых
     задач, создание задач, иногда смену своей эры (person.prefs);
     часть правок моделирует офлайн-очередь телефона: значение «from» берётся
     сейчас, а команда уходит через 1–4 с (так и возникают настоящие конфликты);
     конфликт разрешается как в диалоге: «Перезаписать моим» (force) или
     «Оставить их значение»; часть команд повторяется с тем же cmd_id
     (ожидается result=duplicate с тем же seq);
  3) в конце проверяется СХОДИМОСТЬ: состояние каждого клиента == api/bootstrap;
     журнал событий без пропусков seq, все применённые cmd_id на месте, и
     журнал, проигранный поверх начального снимка, даёт итоговое состояние.

Меряются: задержка команд p50/p95/p99, задержка доставки события остальным
клиентам (fan-out: от ответа отправителю до прихода события каждому другому
клиенту и до ВСЕХ клиентов), конфликты.

Запуск (сервер — тестовый: тест создаёт задачи «НТ …» и меняет поля!):
    python -m kch_tracker --data-dir /tmp/kch-lt serve --demo --port 8080 &
    python scripts/loadtest.py --url http://127.0.0.1:8080 --users 30 --edits 50
    python scripts/loadtest.py --url https://tracker.corp.local/tracker/ --cacert ca.pem \
        --password "$TRACKER_PASSWORD" --users 100

ВП входят под именами активных исполнителей по кругу (в демо их 10). Трекер держит не больше
TRACKER_MAX_STREAMS_PER_USER (20) потоков на имя: для --users больше 200 поднимите лимит на
тестовом сервере (TRACKER_MAX_STREAMS_PER_USER=100), иначе лишние потоки закроются с resync.

Зависимости: только httpx (dev-зависимость проекта); uvloop — если установлен.
Код выхода: 0 — всё сошлось, 1 — расхождения/пропуски/ошибки, 2 — ошибка запуска.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import math
import os
import random
import sys
import time
import uuid
from collections import Counter, defaultdict
from datetime import date, timedelta
from typing import Any

try:
    import httpx
except ImportError:  # pragma: no cover
    sys.exit("Нужен httpx: pip install httpx")

now = time.perf_counter


# ─── локальное состояние клиента (семантика reducer.js) ──────────────────────

class State:
    """Задачи + справочники + seq, собранные из снимка и событий."""

    def __init__(self, boot: dict):
        self.load(boot)
        self.gaps: list[tuple[int, int]] = []   # (ожидали, пришло)
        self.stale = 0                          # события с seq ≤ текущего
        self.applied = 0
        self.need_resync = False

    def load(self, boot: dict) -> None:
        self.tasks: dict[str, dict] = {t["id"]: t for t in boot["tasks"]}
        self.dicts: dict[str, dict[str, dict]] = {
            k: {it["value"]: it for it in items} for k, items in boot["dicts"].items()}
        self.seq: int = int(boot["seq"])

    def apply_task(self, t: dict) -> None:
        cur = self.tasks.get(t["id"])
        if cur is None or t["version"] > cur["version"]:
            self.tasks[t["id"]] = t

    def apply_event(self, ev: dict) -> None:
        seq = int(ev["seq"])
        if seq <= self.seq:
            self.stale += 1
            return
        if seq != self.seq + 1:
            self.gaps.append((self.seq + 1, seq))
        self.seq = seq
        self.applied += 1
        typ, p = ev["type"], ev.get("payload") or {}
        if typ in ("task.created", "task.updated"):
            self.apply_task(p["task"])
        elif typ == "task.deleted":
            self.tasks.pop(ev["entity_id"], None)
        elif typ == "dict.changed":
            for it in p.get("items", []):
                self.dicts.setdefault(it["kind"], {})[it["value"]] = it
        elif typ == "dict.renamed":
            d = self.dicts.setdefault(p["kind"], {})
            d.pop(p["old"], None)
            d[p["new"]] = p["item"]
            for t in p.get("tasks", []):
                self.apply_task(t)
        elif typ == "dict.deleted":
            self.dicts.get(p["kind"], {}).pop(p["value"], None)
        elif typ == "import.done":
            self.need_resync = True

    def diff(self, boot: dict, limit: int = 3) -> list[str]:
        """Отличия от серверного снимка (пусто = сошлось)."""
        out: list[str] = []
        srv_tasks = {t["id"]: t for t in boot["tasks"]}
        if self.seq != boot["seq"]:
            out.append(f"seq {self.seq} ≠ сервер {boot['seq']}")
        missing = srv_tasks.keys() - self.tasks.keys()
        extra = self.tasks.keys() - srv_tasks.keys()
        if missing:
            out.append(f"нет задач: {sorted(missing)[:5]}")
        if extra:
            out.append(f"лишние задачи: {sorted(extra)[:5]}")
        for tid in sorted(srv_tasks.keys() & self.tasks.keys()):
            a, b = self.tasks[tid], srv_tasks[tid]
            if a != b:
                fields = [k for k in b if a.get(k) != b.get(k)]
                out.append(f"{tid}: {', '.join(f'{k} {a.get(k)!r}≠{b.get(k)!r}' for k in fields[:3])}")
                if len(out) >= limit:
                    break
        srv_dicts = {k: {it["value"]: it for it in items} for k, items in boot["dicts"].items()}
        if self.dicts != srv_dicts:
            kinds = [k for k in srv_dicts if self.dicts.get(k) != srv_dicts[k]]
            out.append(f"справочники отличаются: {kinds}")
        return out[:limit + 2]


# ─── общая статистика ────────────────────────────────────────────────────────

class Stats:
    def __init__(self) -> None:
        self.lat: dict[str, list[float]] = defaultdict(list)       # мс по типам команд
        self.sent: dict[int, tuple[int, float, float, str]] = {}  # seq -> (vu, t_send, t_resp, cmd_id)
        self.results: Counter = Counter()
        self.errors: Counter = Counter()
        self.conflict_fields: Counter = Counter()
        self.conflicts = 0
        self.conflict_cmds = 0
        self.resolved_force = 0
        self.resolved_keep = 0
        self.dup_ok = 0
        self.dup_bad = 0
        self.retries = 0
        self.ops: Counter = Counter()
        self.loop_lag: list[float] = []


def pct(values: list[float], p: float) -> float:
    if not values:
        return float("nan")
    s = sorted(values)
    k = max(0, min(len(s) - 1, math.ceil(p / 100 * len(s)) - 1))
    return s[k]


# ─── виртуальный пользователь ────────────────────────────────────────────────

FIELD_WEIGHTS = [("status", 30), ("priority", 12), ("comment", 15), ("progress", 15),
                 ("deadline", 10), ("stream", 10), ("owner", 8)]


class VU:
    def __init__(self, idx: int, name: str, args: argparse.Namespace, stats: Stats,
                 rng: random.Random, verify: Any):
        self.idx, self.name, self.args, self.stats, self.rng = idx, name, args, stats, rng
        self.client = httpx.AsyncClient(
            base_url=args.url, verify=verify, trust_env=not args.no_proxy,
            timeout=httpx.Timeout(30.0, connect=10.0),
            limits=httpx.Limits(max_connections=4, max_keepalive_connections=4),
            headers={"User-Agent": f"kch-loadtest/{idx}"})
        self.cid = f"lt-{idx}-{uuid.uuid4().hex[:8]}"
        self.state: State | None = None
        self.arrivals: dict[int, float] = {}
        self.hello = asyncio.Event()
        self.stream_task: asyncio.Task | None = None
        self.stopping = False
        self.resyncs = 0
        self.reconnects = 0
        self.presence_frames = 0

    # ── вход, снимок, поток ────────────────────────────────────────────────
    async def connect(self, delay: float) -> None:
        await asyncio.sleep(delay)
        r = await self.client.post("api/login", json={"name": self.name, "password": self.args.password or ""})
        if r.status_code != 200:
            raise SystemExit(f"Вход «{self.name}» не удался: HTTP {r.status_code} {r.text[:200]}")
        self.state = State(await self.bootstrap())
        self.stream_task = asyncio.create_task(self.stream_loop(), name=f"sse-{self.idx}")
        await asyncio.wait_for(self.hello.wait(), 30)
        await self.presence(None)

    async def bootstrap(self) -> dict:
        r = await self.client.get("api/bootstrap")
        r.raise_for_status()
        return r.json()

    async def presence(self, viewing: str | None) -> None:
        try:
            r = await self.client.post("api/presence", json={"client_id": self.cid, "viewing": viewing})
            if r.status_code != 200:
                self.stats.errors[f"presence HTTP {r.status_code}"] += 1
        except httpx.HTTPError as e:
            self.stats.errors[f"presence {type(e).__name__}"] += 1

    async def stream_loop(self) -> None:
        assert self.state is not None
        while not self.stopping:
            try:
                async with self.client.stream(
                        "GET", "api/stream", params={"since": self.state.seq, "client_id": self.cid},
                        headers={"Accept": "text/event-stream"},
                        timeout=httpx.Timeout(10.0, read=65.0)) as r:
                    if r.status_code != 200:
                        self.stats.errors[f"stream HTTP {r.status_code}"] += 1
                        await asyncio.sleep(1)
                        continue
                    buf = bytearray()
                    async for chunk in r.aiter_raw():
                        t = now()
                        buf += chunk
                        while True:
                            i = buf.find(b"\n\n")
                            if i < 0:
                                break
                            frame = bytes(buf[:i])
                            del buf[:i + 2]
                            self.on_frame(frame, t)
                        if self.state.need_resync:
                            break
                if self.state.need_resync:
                    self.resyncs += 1
                    self.state.load(await self.bootstrap())
                    self.state.need_resync = False
                elif not self.stopping:
                    self.reconnects += 1
            except asyncio.CancelledError:
                raise
            except (httpx.HTTPError, OSError) as e:
                if self.stopping:
                    return
                self.reconnects += 1
                self.stats.errors[f"stream {type(e).__name__}"] += 1
                await asyncio.sleep(0.5)

    def on_frame(self, frame: bytes, t: float) -> None:
        event, data = "message", []
        for line in frame.split(b"\n"):
            if not line or line[:1] == b":":
                continue
            k, _, v = line.partition(b":")
            if v[:1] == b" ":
                v = v[1:]
            if k == b"event":
                event = v.decode()
            elif k == b"data":
                data.append(v)
        if event == "tx":
            ev = json.loads(b"\n".join(data))
            self.arrivals.setdefault(int(ev["seq"]), t)
            self.state.apply_event(ev)
        elif event == "presence":
            self.presence_frames += 1
        elif event == "hello":
            self.hello.set()
        elif event == "resync":
            self.state.need_resync = True

    # ── команды ────────────────────────────────────────────────────────────
    async def send(self, cmd: dict, label: str) -> dict | None:
        """POST api/commands; сетевые ошибки и 502/503/504 — повтор с тем же cmd_id."""
        for attempt in range(6):
            t_send = now()
            try:
                r = await self.client.post("api/commands", json=cmd)
            except httpx.TransportError as e:
                self.stats.errors[f"сеть {type(e).__name__}"] += 1
                self.stats.retries += 1
                await asyncio.sleep(0.3 * (attempt + 1))
                continue
            t_resp = now()
            if r.status_code in (502, 503, 504):
                self.stats.errors[f"HTTP {r.status_code} (повтор)"] += 1
                self.stats.retries += 1
                await asyncio.sleep(0.3 * (attempt + 1))
                continue
            if r.status_code != 200:
                try:
                    code = r.json().get("error")
                except ValueError:
                    code = r.text[:60]
                self.stats.errors[f"HTTP {r.status_code} {code} ({label})"] += 1
                return None
            body = r.json()
            self.stats.lat[label].append(1000 * (t_resp - t_send))
            self.stats.results[body["result"]] += 1
            if body["result"] in ("applied", "partial") and body.get("seq"):
                self.stats.sent[int(body["seq"])] = (self.idx, t_send, t_resp, cmd["cmd_id"])
            if body.get("task"):
                self.state.apply_task(body["task"])
            return body
        self.stats.errors[f"сдались после повторов ({label})"] += 1
        return None

    def pick_value(self, field: str, cur: Any, i: int) -> Any:
        rng, d = self.rng, self.state.dicts
        def choose(kind: str, allow_none: bool = False) -> Any:
            opts = [v for v, it in d.get(kind, {}).items() if it.get("active")]
            if allow_none:
                opts.append(None)
            opts = [v for v in opts if v != cur] or [None]
            return rng.choice(opts)
        if field == "status":
            return choose("status")
        if field == "priority":
            return choose("priority", True)
        if field == "stream":
            return choose("stream")
        if field == "owner":
            return choose("person", True)
        if field == "deadline":
            v = (date.today() + timedelta(days=rng.randint(-3, 40))).isoformat()
            return v if v != cur else (date.today() + timedelta(days=41)).isoformat()
        return f"НТ {self.name}#{self.idx}.{i}: {rng.choice(['ждём данные', 'на ревью', 'готово на 80%', 'правки'])}"

    def pick_task(self, hot: list[str]) -> str | None:
        if hot and self.rng.random() < self.args.hot_share:
            return self.rng.choice(hot)
        alive = [tid for tid, t in self.state.tasks.items() if not t["archived"]]
        return self.rng.choice(alive) if alive else None

    def pick_fields(self) -> list[str]:
        names = [f for f, _ in FIELD_WEIGHTS]
        weights = [w for _, w in FIELD_WEIGHTS]
        k = 2 if self.rng.random() < 0.2 else 1
        out: list[str] = []
        while len(out) < k:
            f = self.rng.choices(names, weights)[0]
            if f not in out:
                out.append(f)
        return out

    async def think(self) -> None:
        lo, hi = self.args.think
        if hi > 0:
            await asyncio.sleep(self.rng.uniform(lo, hi))

    async def run(self, hot: list[str]) -> None:
        a = self.args
        for i in range(a.edits):
            await self.think()
            roll = self.rng.random()
            if roll < a.create_share:
                await self.op_create(i)
            elif roll < a.create_share + 0.02:
                await self.op_era()
            else:
                await self.op_update(i, hot, offline=self.rng.random() < a.offline_share)
            if i % 10 == 9:
                await self.presence(self.rng.choice(hot) if hot else None)

    async def op_create(self, i: int) -> None:
        self.stats.ops["create"] += 1
        d = self.state.dicts
        data = {"title": f"НТ {self.name}#{self.idx}.{i}: новая задача",
                "owner": self.name if self.name in d.get("person", {}) else None,
                "stream": self.rng.choice([v for v, it in d.get("stream", {}).items() if it["active"]] or [None]),
                "priority": self.rng.choice(list(d.get("priority", {})) + [None])}
        cmd = {"cmd_id": uuid.uuid4().hex, "type": "task.create", "data": data}
        body = await self.send(cmd, "task.create")
        if body and self.rng.random() < self.args.retry_share:
            await self.op_retry(cmd, body)

    async def op_era(self) -> None:
        self.stats.ops["person.prefs"] += 1
        eras = ["debut", "fearless", "speaknow", "red", "1989", "reputation", "lover",
                "folklore", "evermore", "midnights", "ttpd", "showgirl"]
        await self.send({"cmd_id": uuid.uuid4().hex, "type": "person.prefs",
                         "patch": {"era": self.rng.choice(eras)}}, "person.prefs")

    async def op_update(self, i: int, hot: list[str], offline: bool) -> None:
        tid = self.pick_task(hot)
        if tid is None:
            return
        task = self.state.tasks[tid]
        changes = {}
        for f in self.pick_fields():
            changes[f] = {"from": task[f], "to": self.pick_value(f, task[f], i)}
        if offline:
            # телефон без VPN: правка сделана сейчас, команда уйдёт из очереди позже
            self.stats.ops["update (офлайн-очередь)"] += 1
            await asyncio.sleep(self.rng.uniform(1.0, 4.0))
            label = "task.update офлайн"
        else:
            self.stats.ops["update"] += 1
            label = "task.update"
        cmd = {"cmd_id": uuid.uuid4().hex, "type": "task.update", "task_id": tid, "changes": changes}
        body = await self.send(cmd, label)
        if not body:
            return
        if body["conflicts"]:
            self.stats.conflict_cmds += 1
            self.stats.conflicts += len(body["conflicts"])
            for c in body["conflicts"]:
                self.stats.conflict_fields[c["field"]] += 1
            if self.rng.random() < 0.5:  # «Перезаписать моим»
                self.stats.resolved_force += 1
                cur = self.state.tasks.get(tid, task)
                force = {"cmd_id": uuid.uuid4().hex, "type": "task.update", "task_id": tid, "force": True,
                         "changes": {c["field"]: {"from": cur.get(c["field"]), "to": c["yours"]}
                                     for c in body["conflicts"]}}
                await self.send(force, "task.update force")
            else:                        # «Оставить их значение»
                self.stats.resolved_keep += 1
        elif body["result"] == "applied" and self.rng.random() < self.args.retry_share:
            await self.op_retry(cmd, body)

    async def op_retry(self, cmd: dict, first: dict) -> None:
        """Повтор с тем же cmd_id (обрыв связи до ответа) → ожидаем duplicate с тем же seq."""
        self.stats.ops["повтор cmd_id"] += 1
        again = await self.send(cmd, "повтор (duplicate)")
        if again and again["result"] == "duplicate" and again["seq"] == first["seq"]:
            self.stats.dup_ok += 1
        else:
            self.stats.dup_bad += 1

    async def close(self) -> None:
        self.stopping = True
        if self.stream_task:
            self.stream_task.cancel()
            try:
                await self.stream_task
            except (asyncio.CancelledError, Exception):
                pass
        await self.client.aclose()


# ─── проверки после прогона ──────────────────────────────────────────────────

async def fetch_events(client: httpx.AsyncClient, since: int, upto: int) -> list[dict]:
    """Все события (since, upto] через ?before= (постранично, без лимита отставания)."""
    out: dict[int, dict] = {}
    before = upto + 1
    while before > since + 1:
        r = await client.get("api/events", params={"before": before, "limit": 1000})
        r.raise_for_status()
        page = r.json()["events"]
        if not page:
            break
        for ev in page:
            if ev["seq"] > since:
                out[ev["seq"]] = ev
        before = min(ev["seq"] for ev in page)
    return [out[k] for k in sorted(out)]


async def loop_lag_monitor(stats: Stats, stop: asyncio.Event) -> None:
    step = 0.05
    while not stop.is_set():
        t = now()
        await asyncio.sleep(step)
        stats.loop_lag.append(1000 * (now() - t - step))


# ─── основной сценарий ───────────────────────────────────────────────────────

def parse_think(s: str) -> tuple[float, float]:
    if ":" in s:
        a, b = s.split(":", 1)
        lo, hi = float(a), float(b)
    else:
        lo = hi = float(s)
    if lo < 0 or hi < lo:
        raise argparse.ArgumentTypeError("ожидается «мин:макс» в секундах, например 0.2:1.5")
    return lo, hi


def build_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description="Нагрузочный тест КЧ Трекера (asyncio + httpx)")
    p.add_argument("--url", default=os.environ.get("TRACKER_URL", "http://127.0.0.1:8080/"),
                   help="адрес трекера, можно с подпутём: https://host/tracker/")
    p.add_argument("--users", type=int, default=30, help="виртуальных пользователей (30)")
    p.add_argument("--edits", type=int, default=50, help="правок на пользователя (50)")
    p.add_argument("--think", type=parse_think, default=(0.2, 1.5),
                   help="пауза между правками, с: «мин:макс» (0.2:1.5); 0 — без пауз")
    p.add_argument("--hot", type=int, default=10, help="размер «горячего» набора общих задач (10)")
    p.add_argument("--hot-share", type=float, default=0.7, help="доля правок горячих задач (0.7)")
    p.add_argument("--create-share", type=float, default=0.1, help="доля созданий задач (0.1)")
    p.add_argument("--offline-share", type=float, default=0.12,
                   help="доля правок из «офлайн-очереди» с устаревшим from (0.12)")
    p.add_argument("--retry-share", type=float, default=0.03,
                   help="доля повторов с тем же cmd_id (0.03)")
    p.add_argument("--password", default=os.environ.get("TRACKER_PASSWORD", ""),
                   help="пароль команды (или env TRACKER_PASSWORD)")
    p.add_argument("--ramp", type=float, default=3.0, help="за сколько секунд подключить всех (3)")
    p.add_argument("--seed", type=int, default=1, help="зерно случайности (1)")
    p.add_argument("--cacert", help="PEM внутреннего УЦ для https")
    p.add_argument("--no-proxy", action="store_true", help="игнорировать HTTP(S)_PROXY из окружения")
    p.add_argument("--settle", type=float, default=30.0, help="сколько ждать доставки хвоста событий, с (30)")
    p.add_argument("--json", metavar="FILE", help="сохранить сводку в JSON")
    a = p.parse_args(argv)
    if not a.url.endswith("/"):
        a.url += "/"
    return a


async def run(args: argparse.Namespace) -> int:
    stats = Stats()
    rng = random.Random(args.seed)
    verify: Any = args.cacert if args.cacert else True
    probe = httpx.AsyncClient(base_url=args.url, verify=verify, trust_env=not args.no_proxy, timeout=15)
    try:
        health = (await probe.get("api/health")).json()
        opts = (await probe.get("api/login-options")).json()
    except (httpx.HTTPError, ValueError) as e:
        print(f"Трекер недоступен по {args.url}: {e}", file=sys.stderr)
        return 2
    if opts.get("password_required") and not args.password:
        print("На сервере задан пароль команды: передайте --password или TRACKER_PASSWORD", file=sys.stderr)
        return 2
    people = [p["value"] for p in opts.get("people", [])]
    if not people:
        print("Нет активных исполнителей для входа", file=sys.stderr)
        return 2

    stop_mon = asyncio.Event()
    mon = asyncio.create_task(loop_lag_monitor(stats, stop_mon))
    vus = [VU(i, people[i % len(people)], args, stats, random.Random(rng.random()), verify)
           for i in range(args.users)]
    t_conn = now()
    try:
        await asyncio.gather(*(vu.connect(args.ramp * i / max(1, args.users)) for i, vu in enumerate(vus)))
        conn_s = now() - t_conn
        # начальный снимок (для проверки «журнал воспроизводит состояние») и горячий набор
        boot0 = await vus[0].bootstrap()
        alive = sorted((t for t in boot0["tasks"] if not t["archived"]), key=lambda t: (t["rank"], t["num"]))
        hot = [t["id"] for t in alive[:args.hot]]
        seq0 = boot0["seq"]

        t_start = now()
        await asyncio.gather(*(vu.run(hot) for vu in vus))
        edit_s = now() - t_start

        # ── дождаться, пока все клиенты получат хвост событий
        end_seq = (await probe.get("api/health")).json()["seq"]
        deadline = now() + args.settle
        while now() < deadline and any(vu.state.seq < end_seq for vu in vus):
            await asyncio.sleep(0.05)
        settle_s = now() - t_start - edit_s
        boot_end = await vus[0].bootstrap()
        health_end = (await probe.get("api/health")).json()

        # ── проверки
        diverged = {vu.idx: vu.state.diff(boot_end) for vu in vus}
        diverged = {k: v for k, v in diverged.items() if v}
        events = await fetch_events(vus[0].client, seq0, boot_end["seq"])
        seqs = [ev["seq"] for ev in events]
        log_gapless = seqs == list(range(seq0 + 1, boot_end["seq"] + 1))
        by_seq = {ev["seq"]: ev for ev in events}
        cmd_missing = [s for s, (_, _, _, cid) in stats.sent.items()
                       if s not in by_seq or by_seq[s].get("cmd_id") != cid]
        replay = State(boot0)
        for ev in events:
            replay.apply_event(ev)
        replay_diff = replay.diff(boot_end)
        sse_gaps = sum(len(vu.state.gaps) for vu in vus)
        sse_stale = sum(vu.state.stale for vu in vus)
    finally:
        stop_mon.set()
        await mon
        await asyncio.gather(*(vu.close() for vu in vus), return_exceptions=True)
        await probe.aclose()

    # ── fan-out: от ответа отправителю до прихода события к каждому другому клиенту
    per_delivery: list[float] = []
    per_event_all: list[float] = []
    e2e: list[float] = []
    missed = 0
    for seq, (src, t_send, t_resp, _) in stats.sent.items():
        worst = -math.inf
        for vu in vus:
            if vu.idx == src:
                continue
            t = vu.arrivals.get(seq)
            if t is None:
                missed += 1
                continue
            per_delivery.append(1000 * (t - t_resp))
            e2e.append(1000 * (t - t_send))
            worst = max(worst, t - t_resp)
        if worst > -math.inf:
            per_event_all.append(1000 * worst)

    all_lat = [x for v in stats.lat.values() for x in v]
    n_cmds = len(all_lat)
    unexpected_errors = {k: v for k, v in stats.errors.items() if "(повтор)" not in k}
    ok = (not diverged and log_gapless and not cmd_missing and not replay_diff and sse_gaps == 0
          and missed == 0 and stats.dup_bad == 0 and not unexpected_errors)

    # ── отчёт
    def row(name: str, v: list[float]) -> str:
        return (f"  {name:<34}{len(v):>7}{pct(v, 50):>9.1f}{pct(v, 95):>9.1f}"
                f"{pct(v, 99):>9.1f}{(max(v) if v else float('nan')):>9.1f}")

    lo, hi = args.think
    print()
    print("КЧ Трекер — нагрузочный тест")
    print(f"  сервер {args.url} (версия {health.get('version')}), исполнителей для входа: {len(people)}")
    print(f"  пользователей {args.users}, правок на каждого {args.edits}, пауза {lo:g}–{hi:g} с, "
          f"горячих задач {len(hot)}, офлайн-доля {args.offline_share:g}")
    print(f"  подключение всех: {conn_s:.1f} с; правки: {edit_s:.1f} с; "
          f"команд {n_cmds} ({n_cmds / edit_s:.1f}/с); событий {len(events)} (seq {seq0 + 1}…{boot_end['seq']})")
    print()
    print(f"  {'Задержка команд, мс':<34}{'n':>7}{'p50':>9}{'p95':>9}{'p99':>9}{'max':>9}")
    for label in sorted(stats.lat):
        print(row(label, stats.lat[label]))
    print(row("все команды", all_lat))
    print()
    print(f"  {'Доставка событий (SSE), мс':<34}{'n':>7}{'p50':>9}{'p95':>9}{'p99':>9}{'max':>9}")
    print(row("ответ отправителю → каждый клиент", per_delivery))
    print(row("ответ отправителю → ВСЕ клиенты", per_event_all))
    print(row("отправка команды → каждый клиент", e2e))
    print("  (отрицательное значение = событие пришло другим раньше, чем ответ отправителю)")
    print()
    res = ", ".join(f"{k} {v}" for k, v in stats.results.most_common())
    print(f"  Результаты команд: {res}")
    print(f"  Операции: {', '.join(f'{k} {v}' for k, v in stats.ops.most_common())}")
    cf = ", ".join(f"{k} {v}" for k, v in stats.conflict_fields.most_common()) or "—"
    print(f"  Конфликты: {stats.conflicts} полей в {stats.conflict_cmds} командах (по полям: {cf}); "
          f"«перезаписать моим» {stats.resolved_force}, «оставить их» {stats.resolved_keep}")
    print(f"  Повтор с тем же cmd_id → duplicate с тем же seq: {stats.dup_ok} из {stats.dup_ok + stats.dup_bad}")
    errs = ", ".join(f"{k}: {v}" for k, v in stats.errors.most_common()) or "нет"
    print(f"  Ошибки: {errs}")
    reconn = sum(vu.reconnects for vu in vus)
    resyncs = sum(vu.resyncs for vu in vus)
    print(f"  SSE: пропусков seq {sse_gaps}, повторов {sse_stale}, resync {resyncs}, переподключений {reconn}, "
          f"недоставлено {missed}; очередь сервера в конце {health_end.get('queue')}, "
          f"подписчиков {health_end.get('subscribers')}")
    print()
    mark = lambda good: "OK" if good else "ОШИБКА"  # noqa: E731
    print(f"  Сходимость клиентов с api/bootstrap: {args.users - len(diverged)}/{args.users} "
          f"[{mark(not diverged)}] (ожидание хвоста {settle_s:.2f} с)")
    for idx, d in list(diverged.items())[:3]:
        print(f"    ВП {idx}: {'; '.join(d)}")
    print(f"  Журнал событий: seq без пропусков [{mark(log_gapless)}], "
          f"все cmd_id применённых команд на месте [{mark(not cmd_missing)}], "
          f"журнал поверх начального снимка = итог [{mark(not replay_diff)}]")
    if replay_diff:
        print(f"    {'; '.join(replay_diff)}")
    lag99 = pct(stats.loop_lag, 99)
    print(f"  Лаг цикла событий клиента: p99 {lag99:.1f} мс, max {max(stats.loop_lag or [0]):.1f} мс"
          + ("  ← клиент перегружен, задержки завышены" if lag99 > 20 else ""))
    print(f"\n  ИТОГ: {'OK' if ok else 'ЕСТЬ ПРОБЛЕМЫ'}")

    if args.json:
        summary = {
            "url": args.url, "users": args.users, "edits": args.edits, "think": [lo, hi],
            "connect_s": conn_s, "edit_s": edit_s, "commands": n_cmds, "commands_per_s": n_cmds / edit_s,
            "events": len(events),
            "latency_ms": {k: {"n": len(v), "p50": pct(v, 50), "p95": pct(v, 95), "p99": pct(v, 99),
                               "max": max(v)} for k, v in {**stats.lat, "all": all_lat}.items() if v},
            "fanout_ms": {name: {"n": len(v), "p50": pct(v, 50), "p95": pct(v, 95), "p99": pct(v, 99),
                                 "max": max(v) if v else None}
                          for name, v in (("per_client", per_delivery), ("all_clients", per_event_all),
                                          ("send_to_client", e2e))},
            "results": dict(stats.results), "conflicts": stats.conflicts, "conflict_cmds": stats.conflict_cmds,
            "conflict_fields": dict(stats.conflict_fields), "errors": dict(stats.errors),
            "converged": args.users - len(diverged), "log_gapless": log_gapless,
            "cmd_missing": len(cmd_missing), "replay_ok": not replay_diff, "sse_gaps": sse_gaps,
            "sse_missed": missed, "resyncs": resyncs, "reconnects": reconn,
            "client_loop_lag_p99_ms": lag99, "ok": ok,
        }
        with open(args.json, "w", encoding="utf-8") as f:
            json.dump(summary, f, ensure_ascii=False, indent=2)
    return 0 if ok else 1


def main(argv: list[str] | None = None) -> int:
    args = build_args(argv)
    loop_factory = None
    try:
        import uvloop  # type: ignore  # необязательно: быстрее клиентский цикл при 100+ ВП
        loop_factory = uvloop.new_event_loop
    except ImportError:
        pass
    try:
        with asyncio.Runner(loop_factory=loop_factory) as runner:
            return runner.run(run(args))
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    sys.exit(main())

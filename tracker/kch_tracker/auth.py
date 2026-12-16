"""Authentication (SPEC §6).

- Cookie `kch_session` = base64url("name|issued_epoch|#nonce") + "." + hex(HMAC-SHA256)
  (the random nonce makes two logins in the same second distinct sessions — see
  logout below; tokens without it, "name|issued_epoch", are still accepted)
  (stdlib hmac/hashlib, constant-time comparison), HttpOnly, SameSite=Lax,
  Secure per settings / request scheme (X-Forwarded-Proto via uvicorn
  proxy_headers), 180 days.
- Optional shared team password; wrong password / unknown name → 401 after
  ~0.5 s. Failed logins are budgeted (LoginGuard): per client IP (after the
  trusted proxy headers) and for the whole server; an exhausted budget → 429
  `rate_limited` + Retry-After, the password is then not even checked. The
  0.5 s delays of failed attempts run one after another (a lock), so parallel
  guessing gains nothing.
- Optional trusted SSO header (TRACKER_AUTH_HEADER): when present it wins;
  matched against person extra.login or the person value; unknown → 403.
  With TRACKER_AUTH_HEADER_SECRET the header only counts when the request
  also carries `X-Tracker-Proxy-Secret: <that secret>` (set by the proxy);
  otherwise it is ignored (a client that reaches the port directly cannot
  pick an identity by sending the header itself).
  In SSO mode WITHOUT a team password, cookie login is disabled: a request
  that reaches the app without the header (anonymous proxy path, direct
  access) must not be able to pick any identity. With a password, cookie
  login stays available as a password-protected fallback.
- The session MAC key is derived from the secret AND the team password:
  changing TRACKER_PASSWORD (e.g. after someone leaves) invalidates every
  issued cookie; rotating secret.key does too. (Sessions are stateless:
  logout clears the browser's cookie and closes the live SSE streams that were
  opened with that same cookie — they are tagged with `session_fingerprint`,
  a hash of the cookie, see hub.end_session; a copy of the cookie kept
  elsewhere stays valid until it expires or the password/secret changes.)
- Admins: TRACKER_ADMINS; empty → everyone is admin.
"""

from __future__ import annotations

import asyncio
import base64
import binascii
import hashlib
import hmac
import logging
import secrets
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from starlette.requests import Request

from . import db, domain
from .config import Settings
from .processor import CommandError
from .ratelimit import RateLimiter, retry_after_seconds

log = logging.getLogger("kch_tracker.auth")

COOKIE_NAME = "kch_session"
COOKIE_MAX_AGE = 180 * 24 * 3600
FAILED_LOGIN_DELAY = 0.5
_CLOCK_SKEW = 300
# The SSO proxy proves itself with this header (value = TRACKER_AUTH_HEADER_SECRET).
PROXY_SECRET_HEADER = "X-Tracker-Proxy-Secret"
# Failed-login budget: per client IP a burst of LOGIN_FAILS_PER_IP, then one more
# every LOGIN_FAIL_REFILL_S seconds; for the whole server LOGIN_FAILS_TOTAL, then
# one per LOGIN_FAIL_TOTAL_REFILL_S. Beyond it: 429 rate_limited + Retry-After.
LOGIN_FAILS_PER_IP = 10
LOGIN_FAIL_REFILL_S = 30.0
LOGIN_FAILS_TOTAL = 100
LOGIN_FAIL_TOTAL_REFILL_S = 1.0


def _b64e(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64d(text: str) -> bytes:
    pad = "=" * (-len(text) % 4)
    return base64.urlsafe_b64decode(text + pad)


def _mac(secret: str, payload: bytes) -> str:
    # surrogatepass: env values with non-UTF-8 bytes arrive surrogate-escaped
    return hmac.new(secret.encode("utf-8", "surrogatepass"), payload, hashlib.sha256).hexdigest()


def sign_session(secret: str, name: str, issued: int | None = None, nonce: str | None = None) -> str:
    issued = int(time.time()) if issued is None else int(issued)
    nonce = secrets.token_hex(8) if nonce is None else nonce
    payload = f"{name}|{issued}|#{nonce}".encode()
    return f"{_b64e(payload)}.{_mac(secret, payload)}"


def verify_session(secret: str, token: str | None, *, max_age: int = COOKIE_MAX_AGE,
                   now: float | None = None) -> str | None:
    """Return the session name if the token is authentic and fresh, else None."""
    if not token or "." not in token or len(token) > 4096:
        return None
    body, _, mac = token.rpartition(".")
    try:
        payload = _b64d(body)
    except (binascii.Error, ValueError):
        return None
    if not hmac.compare_digest(_mac(secret, payload), mac):
        return None
    try:
        text = payload.decode("utf-8")
        head, sep, last = text.rpartition("|")
        if sep and last.startswith("#"):  # session nonce (the issued part never starts with "#")
            text = head
        name, _, issued_s = text.rpartition("|")
        issued = int(issued_s)
    except (UnicodeDecodeError, ValueError):
        return None
    now = time.time() if now is None else now
    if not name or issued > now + _CLOCK_SKEW or now - issued > max_age:
        return None
    return name


def session_fingerprint(token: str | None) -> str | None:
    """Non-reversible tag of a session cookie value, used to find the SSE
    streams of one session on logout. Never log or send the cookie itself."""
    if not token:
        return None
    return hashlib.sha256(b"kch-session-tag\x00" + token.encode("utf-8", "surrogatepass")).hexdigest()


def passwords_equal(given: Any, expected: str) -> bool:
    if not isinstance(given, str):
        given = ""
    return hmac.compare_digest(given.encode("utf-8", "surrogatepass"),
                               expected.encode("utf-8", "surrogatepass"))


@dataclass(frozen=True)
class Identity:
    name: str
    is_admin: bool
    era: str

    def to_json(self) -> dict:
        return {"name": self.name, "is_admin": self.is_admin, "era": self.era}


class PeopleCache:
    """In-memory copy of the `person` dictionary.

    Invalidated by hub events (dict.* for kind person, import.done) so auth
    checks never hit SQLite on the hot path.
    """

    def __init__(self, db_path: Path):
        self.db_path = db_path
        self._items: dict[str, dict] | None = None

    def invalidate(self) -> None:
        self._items = None

    @staticmethod
    def affects_people(event: dict) -> bool:
        """Can this event change who is an active person? (dict.* of kind person, import.done)"""
        typ = event.get("type", "")
        return typ == "import.done" or (typ.startswith("dict.")
                                        and (event.get("payload") or {}).get("kind") == "person")

    def on_event(self, event: dict) -> None:
        if self.affects_people(event):
            self.invalidate()

    def items(self) -> dict[str, dict]:
        if self._items is None:
            with db.read_conn(self.db_path) as conn:
                self._items = {it["value"]: it for it in db.list_dict_kind(conn, "person")}
        return self._items

    def active(self) -> list[dict]:
        return [it for it in self.items().values() if it["active"]]

    def get_active(self, name: str) -> dict | None:
        it = self.items().get(name)
        return it if it and it["active"] else None


def header_text(value: str | None) -> str | None:
    """A request header as the proxy meant it: ASGI decodes headers as latin-1,
    proxies send UTF-8 (Cyrillic logins) — re-decode when possible."""
    if value is None:
        return None
    try:
        return value.encode("latin-1").decode("utf-8")
    except (UnicodeEncodeError, UnicodeDecodeError):
        return value


def client_ip(request: Request) -> str:
    """The client's address as the app sees it (X-Forwarded-For is applied by
    uvicorn only for TRACKER_FORWARDED_ALLOW_IPS proxies)."""
    client = request.client
    return client.host if client and client.host else "unknown"


class LoginGuard:
    """Budget of failed logins (per client IP + global) and serialized delays.

    `check(ip)` reserves one attempt BEFORE the credentials are checked (so a
    burst of parallel requests cannot all get through before the first failure
    is counted) and raises 429 when the budget is exhausted; `succeeded(ip)`
    gives the reservation back; `failed()` sleeps FAILED_LOGIN_DELAY behind a
    lock — failed attempts are answered one after another."""

    def __init__(self, *, clock: Callable[[], float] = time.monotonic, delay: float | None = None):
        self.per_ip = RateLimiter(LOGIN_FAILS_PER_IP, 1.0 / LOGIN_FAIL_REFILL_S, clock=clock)
        self.total = RateLimiter(LOGIN_FAILS_TOTAL, 1.0 / LOGIN_FAIL_TOTAL_REFILL_S, clock=clock)
        self.delay = FAILED_LOGIN_DELAY if delay is None else delay
        self._lock: asyncio.Lock | None = None
        self.refused = 0
        self._last_log = 0.0

    def check(self, ip: str) -> None:
        wait = self.per_ip.acquire(ip)
        scope = "ip"
        if not wait:
            wait = self.total.acquire("*")
            scope = "total"
            if wait:
                self.per_ip.refund(ip)
        if not wait:
            return
        self.refused += 1
        secs = retry_after_seconds(wait)
        now = time.monotonic()
        if now - self._last_log > 60:  # one line a minute, not one per attempt
            self._last_log = now
            log.warning("вход: слишком много неудачных попыток (%s, %s) — отвечаем 429 ещё ~%d с",
                        "с адреса " + ip if scope == "ip" else "на весь сервер", f"отказов всего {self.refused}", secs)
        msg = ("Слишком много неудачных попыток входа. Попробуйте снова через "
               if scope == "ip" else
               "Слишком много неудачных попыток входа на сервер. Попробуйте снова через ")
        raise CommandError(429, "rate_limited", msg + _seconds_ru(secs) + ".", {"retry_after": secs},
                           headers={"Retry-After": str(secs)})

    def succeeded(self, ip: str) -> None:
        # only the reservation comes back: a success does not wipe earlier failures
        # (else a teammate logging in behind the same NAT would hand an attacker a fresh budget)
        self.per_ip.refund(ip)
        self.total.refund("*")

    async def failed(self) -> None:
        if self._lock is None:
            self._lock = asyncio.Lock()
        async with self._lock:
            await asyncio.sleep(self.delay)


def _seconds_ru(n: int) -> str:
    if n >= 120:
        m = (n + 59) // 60
        return f"{m} {_plural(m, ('минуту', 'минуты', 'минут'))}"
    return f"{n} {_plural(n, ('секунду', 'секунды', 'секунд'))}"


def _plural(n: int, forms: tuple[str, str, str]) -> str:
    n = abs(n) % 100
    if 11 <= n <= 14:
        return forms[2]
    return forms[0] if n % 10 == 1 else forms[1] if 2 <= n % 10 <= 4 else forms[2]


def session_key(secret: str, password: str | None) -> str:
    """Cookie MAC key: the secret, bound to the current team password (if any)."""
    if not password:
        return secret
    fp = hashlib.sha256(("kch-session-pw\x00" + password).encode("utf-8", "surrogatepass")).hexdigest()
    return f"{secret}|pw:{fp}"


class Auth:
    def __init__(self, settings: Settings, people: PeopleCache):
        self.settings = settings
        self.people = people
        self._key = session_key(settings.secret, settings.password)
        self._untrusted_logged = 0.0

    @property
    def cookie_login(self) -> bool:
        """POST api/login allowed? Not in SSO-header mode without a password."""
        return not self.settings.auth_header or bool(self.settings.password)

    # ── helpers ────────────────────────────────────────────────────────────
    def is_admin(self, name: str) -> bool:
        return not self.settings.admins or name in self.settings.admins

    def identity(self, item: dict) -> Identity:
        name = item["value"]
        return Identity(name=name, is_admin=self.is_admin(name), era=domain.era_for_person(item, name))

    def match_header(self, value: str) -> dict | None:
        v = value.strip()
        if not v:
            return None
        items = self.people.items()
        low = v.lower()
        for it in items.values():  # extra.login first (exact, case-insensitive)
            login = (it.get("extra") or {}).get("login")
            if isinstance(login, str) and login.strip().lower() == low:
                return it
        return items.get(v)

    def login_options(self) -> dict:
        return {
            "people": [{"value": it["value"], "color": it["color"],
                        "era": domain.era_for_person(it, it["value"])} for it in self.people.active()],
            "password_required": bool(self.settings.password),
            "auth_header": bool(self.settings.auth_header),
            "cookie_login": self.cookie_login,
        }

    def check_password(self, given: Any) -> bool:
        if not self.settings.password:
            return True
        return passwords_equal(given, self.settings.password)

    def cookie_secure(self, request: Request) -> bool:
        if self.settings.cookie_secure is not None:
            return self.settings.cookie_secure
        return request.url.scheme == "https"

    def session_token(self, name: str) -> str:
        return sign_session(self._key, name)

    def session_tag(self, request: Request) -> str | None:
        """session_fingerprint of the request's cookie; None when the identity
        comes from the SSO header (there is no cookie session to end)."""
        if self.sso_login(request) is not None:
            return None
        return session_fingerprint(request.cookies.get(COOKIE_NAME))

    def proxy_trusted(self, request: Request) -> bool:
        """Did the request come through the SSO proxy? Always, when no
        TRACKER_AUTH_HEADER_SECRET is configured (then only the network setup
        protects the header); else X-Tracker-Proxy-Secret must match."""
        secret = self.settings.auth_header_secret
        if not secret:
            return True
        given = header_text(request.headers.get(PROXY_SECRET_HEADER))
        return given is not None and passwords_equal(given, secret)

    def sso_login(self, request: Request) -> str | None:
        """The SSO header's value when it is present, non-blank AND trusted."""
        header = self.settings.auth_header
        if not header:
            return None
        value = header_text(request.headers.get(header))
        if value is None or not value.strip():
            return None
        if not self.proxy_trusted(request):
            now = time.monotonic()
            if now - self._untrusted_logged > 60:
                self._untrusted_logged = now
                log.warning("заголовок %s без верного %s (адрес %s) — проигнорирован: запрос пришёл не "
                            "через доверенный SSO-прокси", header, PROXY_SECRET_HEADER, client_ip(request))
            return None
        return value

    # ── request identity ───────────────────────────────────────────────────
    def resolve(self, request: Request) -> Identity:
        header = self.settings.auth_header
        if header:
            value = self.sso_login(request)
            if value is not None:
                item = self.match_header(value)
                if item is None or not item["active"]:
                    raise CommandError(403, "forbidden",
                                       "Пользователь из SSO не найден среди активных исполнителей",
                                       {"login": value.strip()[:100]})
                return self.identity(item)
            if not self.cookie_login:
                if (request.headers.get(header) or "").strip():  # present, but not from the proxy
                    raise CommandError(401, "unauthenticated",
                                       "Вход выполняется через корпоративный SSO: заголовок с логином "
                                       "пришёл не от доверенного прокси")
                raise CommandError(401, "unauthenticated",
                                   "Вход выполняется через корпоративный SSO: нет заголовка с логином")
        name = verify_session(self._key, request.cookies.get(COOKIE_NAME))
        if name is None:
            raise CommandError(401, "unauthenticated", "Нужно войти")
        item = self.people.get_active(name)
        if item is None:
            raise CommandError(401, "unauthenticated", "Пользователь не найден или неактивен — войдите заново")
        return self.identity(item)

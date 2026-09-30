"""Authentication (SPEC §6).

- Cookie `kch_session` = base64url("name|issued_epoch|#nonce") + "." + hex(HMAC-SHA256)
  (the random nonce makes two logins in the same second distinct sessions — see
  logout below; tokens without it, "name|issued_epoch", are still accepted)
  (stdlib hmac/hashlib, constant-time comparison), HttpOnly, SameSite=Lax,
  Secure per settings / request scheme (X-Forwarded-Proto via uvicorn
  proxy_headers), 180 days.
- Optional shared team password; wrong password → 401 after ~0.5 s.
- Optional trusted SSO header (TRACKER_AUTH_HEADER): when present it wins;
  matched against person extra.login or the person value; unknown → 403.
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

import base64
import binascii
import hashlib
import hmac
import secrets
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from starlette.requests import Request

from . import db, domain
from .config import Settings
from .processor import CommandError

COOKIE_NAME = "kch_session"
COOKIE_MAX_AGE = 180 * 24 * 3600
FAILED_LOGIN_DELAY = 0.5
_CLOCK_SKEW = 300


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

    def on_event(self, event: dict) -> None:
        typ = event.get("type", "")
        if typ == "import.done" or (typ.startswith("dict.")
                                    and (event.get("payload") or {}).get("kind") == "person"):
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
        header = self.settings.auth_header
        if header and (request.headers.get(header) or "").strip():
            return None
        return session_fingerprint(request.cookies.get(COOKIE_NAME))

    # ── request identity ───────────────────────────────────────────────────
    def resolve(self, request: Request) -> Identity:
        header = self.settings.auth_header
        if header:
            value = request.headers.get(header)
            if value is not None:
                # ASGI headers are latin-1 decoded; proxies send UTF-8 (Cyrillic names)
                try:
                    value = value.encode("latin-1").decode("utf-8")
                except (UnicodeEncodeError, UnicodeDecodeError):
                    pass
            if value is not None and value.strip():
                item = self.match_header(value)
                if item is None or not item["active"]:
                    raise CommandError(403, "forbidden",
                                       "Пользователь из SSO не найден среди активных исполнителей",
                                       {"login": value.strip()[:100]})
                return self.identity(item)
            if not self.cookie_login:
                raise CommandError(401, "unauthenticated",
                                   "Вход выполняется через корпоративный SSO: нет заголовка с логином")
        name = verify_session(self._key, request.cookies.get(COOKIE_NAME))
        if name is None:
            raise CommandError(401, "unauthenticated", "Нужно войти")
        item = self.people.get_active(name)
        if item is None:
            raise CommandError(401, "unauthenticated", "Пользователь не найден или неактивен — войдите заново")
        return self.identity(item)

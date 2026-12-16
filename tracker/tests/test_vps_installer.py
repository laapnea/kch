"""Static checks of the one-command VPS installer (deploy/vps/install-vps.sh).

No root, no network, nothing outside tmp_path is touched: the script is run only with
`--help` / `--render …` (prints generated files) or sourced with KCH_INSTALL_SOURCED=1 to call
single functions. The end-to-end run (the installer inside Debian 12 / Ubuntu 24.04 containers with
KCH_INSTALL_TEST=1) needs Docker and is not part of the unit tests.

Optional tools: `shellcheck` (pip install shellcheck-py) and `nginx` (or KCH_TEST_NGINX=/path/to/nginx)
— the corresponding tests are skipped when they are missing.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "deploy" / "vps" / "install-vps.sh"
TEMPLATE = ROOT / "deploy" / "nginx.conf"
BUILD = ROOT / "scripts" / "build_vps_bundle.sh"

pytestmark = pytest.mark.skipif(shutil.which("bash") is None, reason="bash is required")

# deterministic rendering: nginx 1.24 syntax (Ubuntu 24.04), no IPv6 on the "server"
BASE_ENV = {"KCH_IPV6": "0", "KCH_NGINX_VERSION": "1.24.0", "LC_ALL": "C.UTF-8"}
SECRET_VARS = re.compile(r"\$\{?(TEAM_PASSWORD|ARG_PASSWORD|shown_password)\b")


def run(*args: str, env: dict | None = None, check: bool = False) -> subprocess.CompletedProcess:
    full_env = {k: v for k, v in os.environ.items() if not k.startswith("KCH_")}
    full_env.update(BASE_ENV)
    full_env.update(env or {})
    r = subprocess.run(["bash", str(SCRIPT), *args], capture_output=True, text=True, env=full_env,
                       timeout=60)
    if check:
        assert r.returncode == 0, r.stderr
    return r


def sourced(snippet: str, env: dict | None = None) -> subprocess.CompletedProcess:
    """Source the installer (functions only) and run a bash snippet with them."""
    full_env = {k: v for k, v in os.environ.items() if not k.startswith("KCH_")}
    full_env.update(BASE_ENV)
    full_env.update({"KCH_INSTALL_SOURCED": "1"})
    full_env.update(env or {})
    code = f'source "{SCRIPT}"\nRENDER=test   # on_exit: no "installation not finished" footer\n{snippet}\n'
    return subprocess.run(["bash", "-c", code], capture_output=True, text=True, env=full_env, timeout=60)


def render_nginx(*args: str, env: dict | None = None) -> str:
    return run("--render", "nginx", *args, env=env, check=True).stdout


def code_lines(text: str) -> list[str]:
    """Non-empty lines without comments (the configs have no '#' inside strings)."""
    out = []
    for line in text.splitlines():
        line = line.split("#", 1)[0].strip()
        if line:
            out.append(line)
    return out


def block(text: str, header: str) -> str:
    """The `{ … }` block that starts at the line containing `header`."""
    start = text.index(header)
    depth, i = 0, text.index("{", start)
    for j in range(i, len(text)):
        if text[j] == "{":
            depth += 1
        elif text[j] == "}":
            depth -= 1
            if depth == 0:
                return text[start:j + 1]
    raise AssertionError(f"unbalanced block {header!r}")


def assert_balanced(conf: str) -> None:
    depth = 0
    for line in code_lines(conf):
        line = re.sub(r"'[^']*'|\"[^\"]*\"", "", line)   # the JSON 429 body has braces in quotes
        depth += line.count("{") - line.count("}")
        assert depth >= 0, line
    assert depth == 0


# ─── the script itself ──────────────────────────────────────────────────────────────────────

def test_bash_syntax():
    r = subprocess.run(["bash", "-n", str(SCRIPT)], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    r = subprocess.run(["bash", "-n", str(BUILD)], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr


@pytest.mark.skipif(shutil.which("shellcheck") is None, reason="shellcheck not installed")
def test_shellcheck_clean():
    r = subprocess.run(["shellcheck", "-x", str(SCRIPT), str(BUILD)], capture_output=True, text=True,
                       cwd=str(SCRIPT.parent))
    assert r.returncode == 0, r.stdout + r.stderr


def test_strict_mode_and_no_xtrace():
    text = SCRIPT.read_text(encoding="utf-8")
    assert "set -Eeuo pipefail" in text
    assert not re.search(r"^\s*set\s+-[a-zA-Z]*x", text, re.M), "xtrace would print the password"
    assert "set -o xtrace" not in text
    assert "/var/log/kch-tracker-install.log" in text


def test_help_lists_every_flag():
    r = run("--help")
    assert r.returncode == 0
    for flag in ("--domain", "--email", "--admins", "--password", "--import", "--no-tls", "--staging",
                 "--skip-dns-check", "--render"):
        assert flag in r.stdout, flag
    assert "Ubuntu 24.04" in r.stdout and "Debian 12" in r.stdout


def test_unknown_flag_and_missing_value_are_refused_in_russian():
    r = run("--frobnicate")
    assert r.returncode == 2 and "Неизвестный параметр: --frobnicate" in r.stderr
    r = run("--render", "nginx", "--domain")
    assert r.returncode == 1 and "нет значения" in r.stderr


def test_test_switches_only_work_in_test_mode():
    """KCH_INSTALL_TEST_* knobs must be inert unless KCH_INSTALL_TEST=1."""
    text = SCRIPT.read_text(encoding="utf-8")
    for knob in ("KCH_INSTALL_TEST_SKIP_APT", "KCH_INSTALL_TEST_ACME_SERVER"):
        uses = [ln for ln in text.splitlines() if "${" + knob in ln]
        assert uses, knob
        for ln in uses:
            assert ln.lstrip().startswith('[ "$TEST_MODE" = 1 ] &&'), ln
    r = sourced('echo "skip=$TEST_SKIP_APT acme=[$TEST_ACME_SERVER]"',
                env={"KCH_INSTALL_TEST_SKIP_APT": "1", "KCH_INSTALL_TEST_ACME_SERVER": "https://x/dir"})
    assert r.stdout.strip() == "skip=0 acme=[]", r.stderr


# ─── secrets ────────────────────────────────────────────────────────────────────────────────

def functions(text: str) -> dict[str, list[str]]:
    funcs, name = {}, None
    for line in text.splitlines():
        m = re.match(r"^([a-z_][a-z0-9_]*)\(\) \{", line)
        if m:
            name = m.group(1)
            funcs[name] = [line]
            if line.rstrip().endswith("}") and line.count("{") == line.count("}"):
                name = None
            continue
        if name:
            funcs[name].append(line)
            if line == "}":
                name = None
    return funcs


def test_password_is_printed_only_in_the_final_summary():
    text = SCRIPT.read_text(encoding="utf-8")
    funcs = functions(text)
    output = re.compile(r"\b(echo|printf|say|info|warn|die|cat|tee|logger)\b")
    allowed_print = {"print_summary"}
    # where the secret variables may appear at all
    allowed_use = {"parse_args", "validate_inputs", "write_env", "print_summary", "main"}
    for fname, lines in funcs.items():
        for line in lines:
            if not SECRET_VARS.search(line) or line.lstrip().startswith("#"):
                continue
            assert fname in allowed_use, f"{fname}: {line.strip()}"
            if output.search(line) and fname not in allowed_print:
                pytest.fail(f"secret may be printed in {fname}(): {line.strip()}")
    # the summary with the password goes to the terminal only after the log tee is closed;
    # the copy appended to the log gets a mask instead of the password
    main = "\n".join(funcs["main"])
    assert main.index("stop_logging") < main.index('print_summary "$TEAM_PASSWORD"')
    assert re.search(r'print_summary "\*{8}[^"]*" >> "\$LOG_FILE"', main)
    # the command line written to the log masks --password
    r = sourced('masked_args --domain x.ru --password "s3cr3t-pass-123" --password=other-secret-1')
    assert "s3cr3t" not in r.stdout and "other-secret" not in r.stdout and r.stdout.count("********") == 2


def test_bad_passwords_are_refused_without_echoing_them():
    cases = {
        "short-pass": "не меньше 12",
        "has space in it ok": "без пробелов",
        "quote'in-the-middle": "кавычки",
        "dollar$sign-long-enough": "кавычки",
        "back\\slash-long-enough": "кавычки",
    }
    for pw, msg in cases.items():
        r = sourced('ARG_PASSWORD=$KCH_T_PW; PASSWORD_SET=1; validate_inputs', env={"KCH_T_PW": pw})
        assert r.returncode == 1, pw
        assert msg in r.stderr, (pw, r.stderr)
        assert pw not in r.stdout + r.stderr
    r = sourced('ARG_PASSWORD="Kx7-long-enough-password!"; PASSWORD_SET=1; validate_inputs && echo ok')
    assert r.stdout.strip() == "ok", r.stderr


def test_admins_are_normalized():
    r = sourced('ARG_ADMINS=" Аида ,  Андрей,,"; ADMINS_SET=1; validate_inputs; echo "[$ARG_ADMINS]"')
    assert r.stdout.strip() == "[Аида,Андрей]", r.stderr


def test_generated_password_is_strong():
    r = sourced('PYTHON=python3; gen_password; gen_password')
    a, b = r.stdout.split()
    assert a != b
    assert re.fullmatch(r"[a-km-np-z2-9]{5}(-[a-km-np-z2-9]{5}){3}", a), a


# ─── OS checks ──────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("os_id, ver, ok, text", [
    ("ubuntu", "24.04", True, ""),
    ("debian", "12", True, ""),
    ("ubuntu", "22.04", False, "Python 3.10"),
    ("debian", "13", False, "Поддерживаются только Ubuntu 24.04 LTS и Debian 12"),
    ("centos", "9", False, "Поддерживаются только"),
])
def test_os_check(os_id, ver, ok, text):
    stub = (f'os_release() {{ case "$1" in ID) echo {os_id};; VERSION_ID) echo {ver};; '
            f'PRETTY_NAME) echo "{os_id} {ver}";; esac; }}\n'
            'uname() { echo x86_64; }\ndpkg() { :; }\ncheck_os && echo PASSED')
    r = sourced(stub)
    if ok:
        assert "PASSED" in r.stdout, r.stderr
    else:
        assert r.returncode == 1 and "PASSED" not in r.stdout
        assert text in r.stderr, r.stderr
    if (os_id, ver) == ("ubuntu", "22.04"):
        assert "Ubuntu 24.04" in r.stderr


def test_arm_is_refused():
    r = sourced('os_release() { case "$1" in ID) echo ubuntu;; VERSION_ID) echo 24.04;; esac; }\n'
                'uname() { echo aarch64; }\ncheck_os')
    assert r.returncode == 1 and "x86_64" in r.stderr


def test_domain_normalization():
    assert run("--render", "nginx-acme", "--domain", "HTTPS://Tracker.Example.RU/").stdout.count(
        "server_name tracker.example.ru;") == 1
    r = run("--render", "nginx", "--domain", "not a domain")
    assert r.returncode != 0 and "не доменное имя" in r.stderr
    r = run("--render", "nginx")
    assert r.returncode != 0 and "--domain" in r.stderr
    if shutil.which("python3"):
        out = run("--render", "nginx-acme", "--domain", "трекер.пример.рф", check=True).stdout
        assert "server_name xn--e1aaowdh.xn--e1afmkfd.xn--p1ai;" in out


# ─── generated files ────────────────────────────────────────────────────────────────────────

def test_nginx_tls_keeps_everything_from_the_template():
    conf = render_nginx("--domain", "tracker.example.ru")
    assert_balanced(conf)
    # every directive of deploy/nginx.conf survives, except the ones the generator replaces
    replaced = re.compile(r"^(listen 80;|server_name |return 301 https://\$host|ssl_certificate)")
    out_lines = set(code_lines(conf))
    template_text = TEMPLATE.read_text(encoding="utf-8")
    template_text = re.sub(r"# ── BEGIN sub-path.*?# ── END sub-path[^\n]*", "", template_text, flags=re.S)
    missing = [ln for ln in code_lines(template_text) if not replaced.match(ln) and ln not in out_lines]
    assert not missing, missing
    # substitutions
    assert conf.count("server_name tracker.example.ru;") == 2
    assert "ssl_certificate     /etc/letsencrypt/live/tracker.example.ru/fullchain.pem;" in conf
    assert "ssl_certificate_key /etc/letsencrypt/live/tracker.example.ru/privkey.pem;" in conf
    for gone in ("corp.local", "/etc/nginx/tls", "внутренн", "sub-path", "/tracker/"):
        assert gone not in conf, gone
    # port 80: ACME webroot for issue + renewals, everything else → canonical https URL
    http = block(conf, "listen 80 default_server;".join(["server {\n    ", ""]))
    assert "location ^~ /.well-known/acme-challenge/" in http and "root /var/www/kch-acme;" in http
    assert "return 301 https://tracker.example.ru$request_uri;" in http
    # HTTPS server: HSTS (also in the 429 location), SSE without buffering, login rate limit
    assert "listen 443 ssl http2;" in conf
    assert conf.count('add_header Strict-Transport-Security "max-age=31536000" always;') == 2
    stream = block(conf, "location = /api/stream")
    for d in ("proxy_buffering off;", "proxy_cache off;", "proxy_read_timeout 1h;", "gzip off;",
              "limit_conn kch_streams 40;", 'proxy_set_header X-Remote-User          "";'):
        assert d in stream, d
    login = block(conf, "location = /api/login")
    assert "limit_req zone=kch_login burst=10 nodelay;" in login
    assert "client_max_body_size 31m;" in conf
    assert "server 127.0.0.1:8080;" in conf


def test_nginx_staging_ipv6_and_new_http2_syntax():
    conf = render_nginx("--domain", "t.example.ru", "--staging",
                        env={"KCH_IPV6": "1", "KCH_NGINX_VERSION": "1.26.2"})
    assert_balanced(conf)
    assert "listen 443 ssl;" in conf and "http2 on;" in conf and "listen 443 ssl http2;" not in conf
    assert "listen [::]:443 ssl;" in conf and "listen [::]:80 default_server;" in conf
    assert conf.count('"max-age=300"') == 2 and "max-age=31536000" not in conf


def test_nginx_no_tls():
    conf = render_nginx("--no-tls")
    assert_balanced(conf)
    for gone in ("ssl_", "443", "Strict-Transport-Security", "letsencrypt", "return 301"):
        assert gone not in "\n".join(code_lines(conf)), gone
    assert conf.count("listen 80 default_server;") == 1
    assert "server_name _;" in conf
    stream = block(conf, "location = /api/stream")
    assert "proxy_buffering off;" in stream and "proxy_read_timeout 1h;" in stream
    assert "limit_req zone=kch_login" in conf and "client_max_body_size 31m;" in conf


def test_nginx_acme_bootstrap():
    conf = run("--render", "nginx-acme", "--domain", "tracker.example.ru", check=True).stdout
    assert_balanced(conf)
    assert "listen 80 default_server;" in conf and "server_name tracker.example.ru;" in conf
    assert "location ^~ /.well-known/acme-challenge/" in conf and "root /var/www/kch-acme;" in conf
    assert "return 503" in conf and "proxy_pass" not in conf   # nothing reaches the app over HTTP


def test_template_change_is_detected(tmp_path):
    """If deploy/nginx.conf changes shape, rendering fails loudly instead of producing junk."""
    bundle = tmp_path / "b"
    (bundle / "templates").mkdir(parents=True)
    shutil.copy(SCRIPT, bundle / "install-vps.sh")
    for name in ("kch-tracker.service", "backup.cron"):
        shutil.copy(ROOT / "deploy" / name, bundle / "templates" / name)
    broken = TEMPLATE.read_text(encoding="utf-8").replace("ssl_certificate_key", "ssl_cert_key_renamed")
    (bundle / "templates" / "nginx.conf").write_text(broken, encoding="utf-8")
    r = subprocess.run(["bash", str(bundle / "install-vps.sh"), "--render", "nginx", "--domain", "a.example.ru"],
                       capture_output=True, text=True, env={**os.environ, **BASE_ENV})
    assert r.returncode != 0 and "шаблон deploy/nginx.conf изменился" in r.stderr


def test_unit_from_template():
    unit = run("--render", "unit", check=True).stdout
    for line in ("User=kch", "Group=kch", "WorkingDirectory=/var/lib/kch-tracker",
                 "EnvironmentFile=/etc/kch-tracker/kch-tracker.env",
                 "ExecStart=/opt/kch-tracker/venv/bin/python -m kch_tracker serve",
                 "SuccessExitStatus=130 143", "RestartPreventExitStatus=2",
                 "ReadWritePaths=/var/lib/kch-tracker", "ProtectSystem=strict", "NoNewPrivileges=true"):
        assert line in unit.splitlines(), line


def test_backup_cron():
    cron = run("--render", "cron", check=True).stdout
    jobs = [ln for ln in cron.splitlines() if ln and not ln.startswith("#") and "=" not in ln.split()[0]]
    assert jobs == ["30 3 * * *  kch  umask 077; /opt/kch-tracker/venv/bin/python -m kch_tracker "
                    "--data-dir /var/lib/kch-tracker backup /var/backups/kch-tracker --keep 30 2>&1 "
                    "| logger -t kch-tracker-backup"]
    assert "docker" not in cron and "SHELL=/bin/sh" in cron and "PATH=" in cron


def _nginx_binary() -> str | None:
    cand = os.environ.get("KCH_TEST_NGINX") or shutil.which("nginx")
    return cand if cand and os.access(cand, os.X_OK) else None


@pytest.mark.skipif(_nginx_binary() is None or shutil.which("openssl") is None,
                    reason="nginx (or KCH_TEST_NGINX) and openssl needed")
@pytest.mark.parametrize("variant", ["tls", "tls-staging-new", "no-tls", "acme"])
def test_rendered_config_passes_nginx_t(tmp_path, variant):
    """`nginx -t` on the generated site inside a minimal http {} with a throwaway certificate."""
    nginx = _nginx_binary()
    version = subprocess.run([nginx, "-v"], capture_output=True, text=True).stderr
    m = re.search(r"nginx/(\d+\.\d+\.\d+)", version)
    env = {"KCH_NGINX_VERSION": m.group(1) if m else "1.24.0"}
    if variant == "tls":
        conf = render_nginx("--domain", "tracker.example.ru", env=env)
    elif variant == "tls-staging-new":
        conf = render_nginx("--domain", "tracker.example.ru", "--staging", env=env)
    elif variant == "no-tls":
        conf = render_nginx("--no-tls", env=env)
    else:
        conf = run("--render", "nginx-acme", "--domain", "tracker.example.ru", env=env, check=True).stdout
    live = tmp_path / "live"
    live.mkdir()
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                    "-subj", "/CN=tracker.example.ru", "-keyout", str(live / "privkey.pem"),
                    "-out", str(live / "fullchain.pem")], check=True, capture_output=True)
    conf = conf.replace("/etc/letsencrypt/live/tracker.example.ru", str(live))
    (tmp_path / "kch.conf").write_text(conf, encoding="utf-8")
    (tmp_path / "logs").mkdir()
    (tmp_path / "nginx.conf").write_text(
        f"pid {tmp_path}/nginx.pid;\nerror_log {tmp_path}/logs/error.log;\nevents {{}}\n"
        f"http {{\n  access_log off;\n  client_body_temp_path {tmp_path}/cb;\n  proxy_temp_path {tmp_path}/px;\n"
        f"  fastcgi_temp_path {tmp_path}/fc;\n  uwsgi_temp_path {tmp_path}/uw;\n  scgi_temp_path {tmp_path}/sc;\n"
        f"  include {tmp_path}/kch.conf;\n}}\n", encoding="utf-8")
    r = subprocess.run([nginx, "-t", "-q", "-p", str(tmp_path), "-e", str(tmp_path / "logs" / "error.log"),
                        "-c", str(tmp_path / "nginx.conf")], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr + (tmp_path / "logs" / "error.log").read_text()


def test_makefile_and_build_script():
    mk = (ROOT / "Makefile").read_text(encoding="utf-8")
    assert re.search(r"^vps-bundle:", mk, re.M) and "scripts/build_vps_bundle.sh" in mk
    build = BUILD.read_text(encoding="utf-8")
    for needle in ("--only-binary=:all:", "--platform manylinux2014_x86_64", "--platform manylinux_2_17_x86_64",
                   "--implementation cp", "for pyver in 3.11 3.12", "SHA256SUMS", "kch-tracker-vps-",
                   "--no-index"):
        assert needle in build, needle
    assert (ROOT / "deploy" / "vps" / "README.md").is_file()
    assert "dist/" in (ROOT / ".gitignore").read_text(encoding="utf-8").split()

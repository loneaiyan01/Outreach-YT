#!/usr/bin/env python3
"""
Local CRM Server & Launcher for Outreach Lead Tracker.
Zero external dependencies — uses Python standard library only.
Binds strictly to 127.0.0.1 and persists all CRM data to data/crm_data.json.
"""

from __future__ import annotations

import base64
import datetime
import errno
import hashlib
import hmac
import http.cookies
import json
import mimetypes
import os
import shutil
import signal
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Optional

BASE_DIR = Path(__file__).resolve().parent
DEFAULT_DATA_DIR = BASE_DIR / "data"
SEED_DATA_FILE = DEFAULT_DATA_DIR / "crm_data.json"
DATA_DIR = Path(os.environ["CRM_DATA_DIR"]).resolve() if os.environ.get("CRM_DATA_DIR") else DEFAULT_DATA_DIR
BACKUP_DIR = DATA_DIR / "backups"
DATA_FILE = DATA_DIR / "crm_data.json"
LOCK_FILE = DATA_DIR / ".crm_server.lock"
HTML_FILE = BASE_DIR / "outreach_lead_tracker.html"
VENDOR_DIR = BASE_DIR / "vendor"


def load_local_env_file() -> None:
    """Load key=value pairs from .env.local (or .env) without overriding real env vars."""
    for name in (".env.local", ".env"):
        env_path = BASE_DIR / name
        if not env_path.is_file():
            continue
        try:
            for raw_line in env_path.read_text(encoding="utf-8").splitlines():
                line = raw_line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                key, _, value = line.partition("=")
                key = key.strip()
                value = value.strip()
                if len(value) >= 2 and value[0] == value[-1] and value[0] in ('"', "'"):
                    value = value[1:-1]
                if key and key not in os.environ:
                    os.environ[key] = value
        except OSError:
            pass


load_local_env_file()

CLOUD_MODE = bool(os.environ.get("PORT")) or os.environ.get("CRM_CLOUD_MODE", "").strip().lower() in ("1", "true", "yes")
AUTH_USERNAME = os.environ.get("CRM_USERNAME", "admin")
AUTH_PASSWORD = os.environ.get("CRM_PASSWORD", "")
REMOTE_URL = os.environ.get("CRM_REMOTE_URL", "").strip().rstrip("/")
REMOTE_MODE = bool(REMOTE_URL) and not CLOUD_MODE
REMOTE_USERNAME = os.environ.get("CRM_REMOTE_USERNAME", AUTH_USERNAME)
REMOTE_PASSWORD = os.environ.get("CRM_REMOTE_PASSWORD", AUTH_PASSWORD)
REMOTE_TIMEOUT_SEC = float(os.environ.get("CRM_REMOTE_TIMEOUT_SEC", "20"))
LOCAL_AUTH_ENABLED = bool(AUTH_PASSWORD) and (
    CLOUD_MODE or os.environ.get("CRM_REQUIRE_LOCAL_AUTH", "").strip().lower() in ("1", "true", "yes")
)
SESSION_COOKIE_NAME = "crm_session"
SESSION_TTL_SEC = 30 * 24 * 60 * 60  # 30 days
SESSION_SECRET = os.environ.get("CRM_SESSION_SECRET") or hashlib.sha256(
    f"outreach-crm:{AUTH_USERNAME}:{AUTH_PASSWORD}".encode("utf-8")
).digest()

LOGIN_PAGE_HTML = """<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Outreach CRM — Sign In</title>
  <style>
    :root { color-scheme: light dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #0f172a;
      color: #f8fafc;
      padding: 20px;
    }
    .card {
      width: 100%;
      max-width: 380px;
      background: #1e293b;
      border: 1px solid #334155;
      border-radius: 14px;
      padding: 28px;
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.35);
    }
    h1 { margin: 0 0 6px; font-size: 22px; font-weight: 650; }
    p { margin: 0 0 22px; font-size: 14px; color: #94a3b8; }
    label { display: block; font-size: 13px; color: #cbd5e1; margin: 14px 0 6px; }
    input {
      width: 100%;
      padding: 10px 12px;
      border-radius: 8px;
      border: 1px solid #475569;
      background: #0f172a;
      color: #f8fafc;
      font-size: 15px;
      outline: none;
    }
    input:focus { border-color: #3b82f6; box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.25); }
    button {
      width: 100%;
      margin-top: 20px;
      padding: 11px 14px;
      border: 0;
      border-radius: 8px;
      background: #2563eb;
      color: #fff;
      font-size: 15px;
      font-weight: 600;
      cursor: pointer;
    }
    button:hover { background: #1d4ed8; }
    .err {
      background: rgba(239, 68, 68, 0.14);
      border: 1px solid rgba(239, 68, 68, 0.4);
      color: #fca5a5;
      border-radius: 8px;
      padding: 9px 12px;
      font-size: 13px;
      margin-bottom: 10px;
    }
  </style>
</head>
<body>
  <form class="card" method="POST" action="/login">
    <h1>Outreach CRM</h1>
    <p>Sign in to access your lead tracker.</p>
    __ERROR__
    <label for="username">Username</label>
    <input id="username" name="username" type="text" autocomplete="username" required autofocus />
    <label for="password">Password</label>
    <input id="password" name="password" type="password" autocomplete="current-password" required />
    <button type="submit">Sign In</button>
  </form>
</body>
</html>
"""

PREFERRED_PORTS = list(range(8765, 8776))
MAX_DAILY_BACKUPS = 30
HEARTBEAT_TIMEOUT_SEC = 120.0
WINDOW_CLOSE_GRACE_SEC = 6.0
NO_CLIENT_STARTUP_TIMEOUT_SEC = 45.0

DATA_LOCK = threading.Lock()
STATE_LOCK = threading.Lock()

SERVER_INSTANCE: Optional[ThreadingHTTPServer] = None
SERVER_PORT: int = 0
SHUTDOWN_EVENT = threading.Event()

CLIENT_STATE = {
    "has_seen_client": False,
    "last_heartbeat": time.monotonic(),
    "last_window_close": 0.0,
    "explicit_logoff": False,
}


def ensure_directories() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    # When using an external persistent volume (e.g., Railway /data), seed it once from the repo snapshot.
    if DATA_DIR != DEFAULT_DATA_DIR.resolve() and not DATA_FILE.exists() and SEED_DATA_FILE.is_file():
        with DATA_LOCK:
            if not DATA_FILE.exists():
                shutil.copy2(SEED_DATA_FILE, DATA_FILE)


REPAIR_MAP_FILE = DEFAULT_DATA_DIR / "note_repair_20261225.json"
NOTE_REPAIR_MARKER = "2026-12-25_v1"


def apply_one_time_note_repair() -> None:
    """Idempotent one-time startup migration that repairs shifted lead notes in DATA_FILE."""
    if not DATA_FILE.exists() or not REPAIR_MAP_FILE.is_file():
        return
    with DATA_LOCK:
        try:
            data = json.loads(DATA_FILE.read_text(encoding="utf-8"))
        except Exception as exc:
            print(f"[note-repair] skipped (could not read DATA_FILE): {exc}", flush=True)
            return
        if not isinstance(data, dict) or not isinstance(data.get("leads"), list):
            return
        meta = data.get("meta")
        if not isinstance(meta, dict):
            meta = {}
            data["meta"] = meta
        if meta.get("noteRepairApplied") == NOTE_REPAIR_MARKER:
            return

        try:
            repair_map = json.loads(REPAIR_MAP_FILE.read_text(encoding="utf-8"))
        except Exception as exc:
            print(f"[note-repair] skipped (could not read repair map): {exc}", flush=True)
            return

        clean_by_id: dict[str, list[str]] = repair_map.get("cleanById") or {}
        clear_ids: set[str] = set(repair_map.get("clearIds") or [])
        shifted_vals: set[str] = set(repair_map.get("shiftedValues") or [])

        backup_path = BACKUP_DIR / "crm_data_pre_note_repair_20261225.json"
        if not backup_path.exists():
            try:
                atomic_write_json(backup_path, data)
            except Exception as exc:
                print(f"[note-repair] aborted (backup failed): {exc}", flush=True)
                return

        restored_leads = 0
        cleared_leads = 0
        preserved_new_notes = 0

        for lead in data["leads"]:
            if not isinstance(lead, dict):
                continue
            lid = lead.get("id")
            if lid in clean_by_id:
                clean_notes = clean_by_id[lid]
                changed = False
                for idx, field in enumerate(("note1", "note2", "note3")):
                    cur_val = lead.get(field) or ""
                    target_val = clean_notes[idx] if idx < len(clean_notes) else ""
                    if cur_val == target_val:
                        continue
                    if cur_val == "" or cur_val in shifted_vals:
                        lead[field] = target_val
                        changed = True
                    else:
                        preserved_new_notes += 1
                if changed:
                    restored_leads += 1
            elif lid in clear_ids:
                changed = False
                for field in ("note1", "note2", "note3"):
                    cur_val = lead.get(field) or ""
                    if cur_val in shifted_vals:
                        lead[field] = ""
                        changed = True
                    elif cur_val:
                        preserved_new_notes += 1
                if changed:
                    cleared_leads += 1

        now_iso = utc_now_iso()
        meta["noteRepairApplied"] = NOTE_REPAIR_MARKER
        meta["revision"] = int(meta.get("revision") or 0) + 1
        meta["updatedAt"] = now_iso
        data["savedAt"] = now_iso
        atomic_write_json(DATA_FILE, data)
        print(
            f"[note-repair] applied {NOTE_REPAIR_MARKER}: "
            f"restored={restored_leads}, cleared={cleared_leads}, preserved_custom={preserved_new_notes}",
            flush=True,
        )


def utc_now_iso() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z")


def local_today_str() -> str:
    return datetime.datetime.now().strftime("%Y-%m-%d")


def atomic_write_json(target: Path, payload: Any) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp_name = f".{target.name}.{os.getpid()}.{threading.get_ident()}.tmp"
    tmp_path = target.parent / tmp_name
    serialized = json.dumps(payload, indent=2, ensure_ascii=False)
    try:
        with open(tmp_path, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(serialized)
            fh.flush()
            os.fsync(fh.fileno())
        for attempt in range(8):
            try:
                os.replace(tmp_path, target)
                return
            except PermissionError:
                if attempt == 7:
                    raise
                time.sleep(0.03 * (attempt + 1))
            except OSError as exc:
                if getattr(exc, "winerror", None) in (5, 32) and attempt < 7:
                    time.sleep(0.03 * (attempt + 1))
                    continue
                raise
    finally:
        if tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass


def save_local_snapshot(payload: dict[str, Any]) -> None:
    """Persist a local backup copy of remote Railway data without revision rejection."""
    if not isinstance(payload, dict) or not isinstance(payload.get("leads"), list):
        return
    normalized = {
        "version": int(payload.get("version") or 2),
        "savedAt": payload.get("savedAt") or utc_now_iso(),
        "leads": payload["leads"],
        "templates": payload.get("templates") if isinstance(payload.get("templates"), list) else [],
        "trash": payload.get("trash") if isinstance(payload.get("trash"), list) else [],
        "snapshots": payload.get("snapshots") if isinstance(payload.get("snapshots"), list) else [],
        "meta": payload.get("meta") if isinstance(payload.get("meta"), dict) else {},
        "theme": payload.get("theme") if payload.get("theme") in ("light", "dark") else "light",
    }
    with DATA_LOCK:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        atomic_write_json(DATA_FILE, normalized)


def _remote_auth_headers() -> dict[str, str]:
    headers = {"Accept": "application/json"}
    if REMOTE_PASSWORD:
        token = base64.b64encode(f"{REMOTE_USERNAME}:{REMOTE_PASSWORD}".encode("utf-8")).decode("ascii")
        headers["Authorization"] = f"Basic {token}"
    return headers


def remote_request_json(method: str, path: str, payload: Optional[dict[str, Any]] = None) -> tuple[int, dict[str, Any]]:
    url = f"{REMOTE_URL}{path}"
    headers = _remote_auth_headers()
    body_bytes: Optional[bytes] = None
    if payload is not None:
        body_bytes = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json; charset=utf-8"
    req = urllib.request.Request(url, data=body_bytes, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=REMOTE_TIMEOUT_SEC) as resp:
            raw = resp.read().decode("utf-8")
            parsed = json.loads(raw) if raw else {}
            return int(resp.status), parsed if isinstance(parsed, dict) else {"ok": False, "error": "Invalid remote JSON"}
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        try:
            parsed = json.loads(raw) if raw else {}
        except Exception:
            parsed = {"ok": False, "error": raw or f"HTTP {exc.code}"}
        if not isinstance(parsed, dict):
            parsed = {"ok": False, "error": f"HTTP {exc.code}"}
        return int(exc.code), parsed
    except Exception as exc:
        return HTTPStatus.BAD_GATEWAY, {"ok": False, "error": f"Could not reach Railway ({REMOTE_URL}): {exc}"}


def read_data_file() -> Optional[dict[str, Any]]:
    with DATA_LOCK:
        if not DATA_FILE.exists():
            return None
        with open(DATA_FILE, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        if not isinstance(data, dict):
            return None
        return data


class StaleRevisionError(ValueError):
    def __init__(self, current_rev: int, incoming_rev: int) -> None:
        super().__init__(f"Stale revision {incoming_rev} < current revision {current_rev}")
        self.current_rev = current_rev
        self.incoming_rev = incoming_rev


def save_data_payload(payload: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise ValueError("Payload must be a JSON object")
    leads = payload.get("leads")
    if not isinstance(leads, list):
        raise ValueError("Payload 'leads' must be a list")

    normalized = {
        "version": int(payload.get("version") or 2),
        "savedAt": utc_now_iso(),
        "leads": leads,
        "templates": payload.get("templates") if isinstance(payload.get("templates"), list) else [],
        "trash": payload.get("trash") if isinstance(payload.get("trash"), list) else [],
        "snapshots": payload.get("snapshots") if isinstance(payload.get("snapshots"), list) else [],
        "meta": payload.get("meta") if isinstance(payload.get("meta"), dict) else {},
        "theme": payload.get("theme") if payload.get("theme") in ("light", "dark") else "light",
    }

    with DATA_LOCK:
        if DATA_FILE.exists():
            try:
                existing = json.loads(DATA_FILE.read_text(encoding="utf-8"))
                cur_rev = int((existing.get("meta") or {}).get("revision") or 0)
                inc_rev = int((normalized.get("meta") or {}).get("revision") or 0)
                if cur_rev > 0 and inc_rev > 0 and inc_rev < cur_rev:
                    raise StaleRevisionError(cur_rev, inc_rev)
            except StaleRevisionError:
                raise
            except Exception:
                pass
        atomic_write_json(DATA_FILE, normalized)

    return normalized


def write_daily_backup(force: bool = False) -> Optional[Path]:
    ensure_directories()
    backup_path = BACKUP_DIR / f"crm_data_{local_today_str()}.json"
    with DATA_LOCK:
        if not DATA_FILE.exists():
            return None
        if backup_path.exists() and not force:
            return backup_path
        with open(DATA_FILE, "r", encoding="utf-8") as fh:
            current = json.load(fh)
        atomic_write_json(backup_path, current)

        # Prune older daily backups beyond MAX_DAILY_BACKUPS
        daily_files = sorted(BACKUP_DIR.glob("crm_data_*.json"))
        if len(daily_files) > MAX_DAILY_BACKUPS:
            for old_file in daily_files[: len(daily_files) - MAX_DAILY_BACKUPS]:
                try:
                    old_file.unlink()
                except OSError:
                    pass
    return backup_path


def count_backups() -> int:
    if not BACKUP_DIR.exists():
        return 0
    return len(list(BACKUP_DIR.glob("crm_data_*.json")))


def check_existing_server() -> Optional[str]:
    if not LOCK_FILE.exists():
        return None
    try:
        info = json.loads(LOCK_FILE.read_text(encoding="utf-8"))
        url = info.get("url")
        if not url:
            return None
        req = urllib.request.Request(f"{url}/api/health", method="GET")
        with urllib.request.urlopen(req, timeout=1.2) as resp:
            if resp.status == 200:
                body = json.loads(resp.read().decode("utf-8"))
                if body.get("ok") and body.get("baseDir") == str(BASE_DIR):
                    return url
    except Exception:
        pass
    try:
        LOCK_FILE.unlink()
    except OSError:
        pass
    return None


def write_lock_file(port: int) -> None:
    ensure_directories()
    atomic_write_json(
        LOCK_FILE,
        {
            "pid": os.getpid(),
            "port": port,
            "url": f"http://127.0.0.1:{port}",
            "baseDir": str(BASE_DIR),
            "startedAt": utc_now_iso(),
        },
    )


def remove_lock_file() -> None:
    try:
        if LOCK_FILE.exists():
            info = json.loads(LOCK_FILE.read_text(encoding="utf-8"))
            if info.get("pid") == os.getpid():
                LOCK_FILE.unlink()
    except Exception:
        pass


def trigger_shutdown(delay_sec: float = 0.2) -> None:
    if SHUTDOWN_EVENT.is_set():
        return
    SHUTDOWN_EVENT.set()

    def _stop() -> None:
        time.sleep(delay_sec)
        try:
            write_daily_backup(force=True)
        except Exception:
            pass
        remove_lock_file()
        if SERVER_INSTANCE is not None:
            try:
                SERVER_INSTANCE.shutdown()
            except Exception:
                pass

    threading.Thread(target=_stop, daemon=True).start()


def find_app_browser() -> Optional[str]:
    candidates = [
        os.path.join(os.environ.get("ProgramFiles(x86)", ""), "Microsoft", "Edge", "Application", "msedge.exe"),
        os.path.join(os.environ.get("ProgramFiles", ""), "Microsoft", "Edge", "Application", "msedge.exe"),
        os.path.join(os.environ.get("ProgramFiles", ""), "Google", "Chrome", "Application", "chrome.exe"),
        os.path.join(os.environ.get("LocalAppData", ""), "Google", "Chrome", "Application", "chrome.exe"),
    ]
    for path in candidates:
        if path and os.path.isfile(path):
            return path
    for cmd in ("msedge", "chrome", "google-chrome"):
        found = shutil.which(cmd)
        if found:
            return found
    return None


def open_crm_window(url: str) -> None:
    browser_exe = find_app_browser()
    if browser_exe:
        try:
            creationflags = 0
            if os.name == "nt":
                creationflags = getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(subprocess, "CREATE_NO_WINDOW", 0)
            subprocess.Popen(
                [browser_exe, f"--app={url}", "--new-window"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=creationflags,
            )
            return
        except Exception:
            pass
    webbrowser.open(url, new=1)


class CRMRequestHandler(BaseHTTPRequestHandler):
    server_version = "OutreachCRM/1.0"

    def log_message(self, format: str, *args: Any) -> None:
        # Suppress noisy stdout logging (especially under pythonw)
        return

    def _send_json(self, status: int, payload: Any) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def _send_file(self, file_path: Path, content_type: Optional[str] = None) -> None:
        if not file_path.is_file():
            self.send_error(HTTPStatus.NOT_FOUND, "File not found")
            return
        data = file_path.read_bytes()
        ctype = content_type or mimetypes.guess_type(str(file_path))[0] or "application/octet-stream"
        try:
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def _read_json_body(self) -> Any:
        length_raw = self.headers.get("Content-Length", "0")
        try:
            length = int(length_raw)
        except ValueError:
            raise ValueError("Invalid Content-Length")
        if length <= 0:
            return {}
        if length > 64 * 1024 * 1024:
            raise ValueError("Payload too large")
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def _make_session_token(self) -> str:
        exp = str(int(time.time()) + SESSION_TTL_SEC)
        payload = f"{AUTH_USERNAME}:{exp}"
        sig = hmac.new(SESSION_SECRET, payload.encode("utf-8"), hashlib.sha256).hexdigest()
        return f"{exp}.{sig}"

    def _verify_session_cookie(self) -> bool:
        raw_cookie = self.headers.get("Cookie", "")
        if not raw_cookie:
            return False
        jar = http.cookies.SimpleCookie()
        try:
            jar.load(raw_cookie)
        except Exception:
            return False
        morsel = jar.get(SESSION_COOKIE_NAME)
        if not morsel or not morsel.value or "." not in morsel.value:
            return False
        exp_str, _, sig = morsel.value.partition(".")
        try:
            if int(exp_str) < int(time.time()):
                return False
        except ValueError:
            return False
        payload = f"{AUTH_USERNAME}:{exp_str}"
        expected = hmac.new(SESSION_SECRET, payload.encode("utf-8"), hashlib.sha256).hexdigest()
        return hmac.compare_digest(sig, expected)

    def _is_authorized(self) -> bool:
        if not LOCAL_AUTH_ENABLED:
            return True
        if self._verify_session_cookie():
            return True
        auth_header = self.headers.get("Authorization", "")
        if not auth_header.startswith("Basic "):
            return False
        try:
            decoded = base64.b64decode(auth_header[6:].strip()).decode("utf-8")
            username, _, password = decoded.partition(":")
        except Exception:
            return False
        return hmac.compare_digest(username, AUTH_USERNAME) and hmac.compare_digest(password, AUTH_PASSWORD)

    def _send_login_page(self, status: int = HTTPStatus.OK, error: str = "") -> None:
        err_html = f'<div class="err">{error}</div>' if error else ""
        body = LOGIN_PAGE_HTML.replace("__ERROR__", err_html).encode("utf-8")
        try:
            self.send_response(status)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def _send_redirect(self, location: str, set_cookie: Optional[str] = None) -> None:
        try:
            self.send_response(HTTPStatus.SEE_OTHER)
            self.send_header("Location", location)
            if set_cookie:
                self.send_header("Set-Cookie", set_cookie)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", "0")
            self.end_headers()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def _require_auth(self, redirect_to_login: bool = False) -> bool:
        if self._is_authorized():
            return True
        if redirect_to_login:
            self._send_redirect("/login")
            return False
        self._send_json(HTTPStatus.UNAUTHORIZED, {"ok": False, "error": "Authentication required"})
        return False

    def do_GET(self) -> None:
        path = self.path.split("?", 1)[0]

        if path == "/api/health":
            self._send_json(
                HTTPStatus.OK,
                {
                    "ok": True,
                    "port": SERVER_PORT,
                    "pid": os.getpid(),
                    "cloudMode": CLOUD_MODE,
                    "remoteMode": REMOTE_MODE,
                    "remoteUrl": REMOTE_URL if REMOTE_MODE else "",
                    "baseDir": str(BASE_DIR),
                    "dataFile": str(DATA_FILE),
                },
            )
            return

        if path == "/login":
            if self._is_authorized():
                self._send_redirect("/")
            else:
                self._send_login_page()
            return

        if path == "/logout":
            self._send_redirect(
                "/login",
                set_cookie=f"{SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax",
            )
            return

        is_page = path in ("/", "/index.html", "/outreach_lead_tracker.html")
        if not self._require_auth(redirect_to_login=is_page):
            return

        if path in ("/", "/index.html", "/outreach_lead_tracker.html"):
            with STATE_LOCK:
                CLIENT_STATE["has_seen_client"] = True
                CLIENT_STATE["last_heartbeat"] = time.monotonic()
            self._send_file(HTML_FILE, "text/html; charset=utf-8")
            return

        if path.startswith("/vendor/"):
            rel = path[len("/vendor/") :]
            safe_path = (VENDOR_DIR / rel).resolve()
            if VENDOR_DIR.resolve() not in safe_path.parents:
                self.send_error(HTTPStatus.FORBIDDEN, "Forbidden")
                return
            self._send_file(safe_path)
            return

        if path == "/api/data":
            with STATE_LOCK:
                CLIENT_STATE["has_seen_client"] = True
                CLIENT_STATE["last_heartbeat"] = time.monotonic()
            if REMOTE_MODE:
                status, remote_body = remote_request_json("GET", "/api/data")
                if status == HTTPStatus.OK and remote_body.get("ok") and isinstance(remote_body.get("data"), dict):
                    try:
                        save_local_snapshot(remote_body["data"])
                    except Exception:
                        pass
                if isinstance(remote_body, dict):
                    remote_body["remoteMode"] = True
                    remote_body["remoteUrl"] = REMOTE_URL
                    remote_body["backupCount"] = count_backups()
                self._send_json(status, remote_body)
                return
            try:
                data = read_data_file()
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "ok": True,
                        "exists": data is not None,
                        "data": data,
                        "dataPath": "data/crm_data.json",
                        "backupCount": count_backups(),
                    },
                )
            except Exception as exc:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": str(exc)})
            return

        self.send_error(HTTPStatus.NOT_FOUND, "Not found")

    def do_POST(self) -> None:
        path = self.path.split("?", 1)[0]

        if path == "/login":
            try:
                length = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(min(length, 16384)).decode("utf-8") if length > 0 else ""
                form = urllib.parse.parse_qs(raw)
                username = (form.get("username") or [""])[0]
                password = (form.get("password") or [""])[0]
            except Exception:
                self._send_login_page(HTTPStatus.BAD_REQUEST, "Invalid sign-in request.")
                return
            if not AUTH_PASSWORD or (
                hmac.compare_digest(username, AUTH_USERNAME) and hmac.compare_digest(password, AUTH_PASSWORD)
            ):
                token = self._make_session_token()
                proto = self.headers.get("X-Forwarded-Proto", "").lower()
                secure = "; Secure" if proto == "https" else ""
                cookie = f"{SESSION_COOKIE_NAME}={token}; Path=/; Max-Age={SESSION_TTL_SEC}; HttpOnly; SameSite=Lax{secure}"
                self._send_redirect("/", set_cookie=cookie)
                return
            self._send_login_page(HTTPStatus.UNAUTHORIZED, "Invalid username or password.")
            return

        if not self._require_auth():
            return

        if path == "/api/heartbeat":
            with STATE_LOCK:
                CLIENT_STATE["has_seen_client"] = True
                CLIENT_STATE["last_heartbeat"] = time.monotonic()
                CLIENT_STATE["last_window_close"] = 0.0
            self._send_json(HTTPStatus.OK, {"ok": True})
            return

        if path == "/api/window-closed":
            try:
                body = self._read_json_body()
                if isinstance(body, dict) and isinstance(body.get("leads"), list):
                    if REMOTE_MODE:
                        status, _ = remote_request_json("POST", "/api/data", body)
                        if status == HTTPStatus.OK:
                            save_local_snapshot(body)
                    else:
                        save_data_payload(body)
            except Exception:
                pass
            self._send_json(HTTPStatus.OK, {"ok": True})
            return

        if path == "/api/data":
            with STATE_LOCK:
                CLIENT_STATE["has_seen_client"] = True
                CLIENT_STATE["last_heartbeat"] = time.monotonic()
            if REMOTE_MODE:
                try:
                    body = self._read_json_body()
                except Exception as exc:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": str(exc)})
                    return
                status, remote_body = remote_request_json("POST", "/api/data", body)
                if status == HTTPStatus.OK and remote_body.get("ok"):
                    try:
                        if isinstance(body, dict) and isinstance(body.get("leads"), list):
                            snapshot = dict(body)
                            if remote_body.get("savedAt"):
                                snapshot["savedAt"] = remote_body["savedAt"]
                            save_local_snapshot(snapshot)
                    except Exception:
                        pass
                if isinstance(remote_body, dict):
                    remote_body["remoteMode"] = True
                    remote_body["backupCount"] = count_backups()
                self._send_json(status, remote_body)
                return
            try:
                body = self._read_json_body()
                saved = save_data_payload(body)
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "ok": True,
                        "savedAt": saved["savedAt"],
                        "leadCount": len(saved["leads"]),
                        "backupCount": count_backups(),
                    },
                )
            except StaleRevisionError as exc:
                self._send_json(
                    HTTPStatus.CONFLICT,
                    {
                        "ok": False,
                        "error": str(exc),
                        "currentRevision": exc.current_rev,
                        "incomingRevision": exc.incoming_rev,
                    },
                )
            except Exception as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": str(exc)})
            return

        if path == "/api/logoff":
            try:
                body = self._read_json_body()
                if isinstance(body, dict) and isinstance(body.get("leads"), list):
                    if REMOTE_MODE:
                        status, remote_body = remote_request_json("POST", "/api/data", body)
                        if status == HTTPStatus.OK and remote_body.get("ok"):
                            snapshot = dict(body)
                            if remote_body.get("savedAt"):
                                snapshot["savedAt"] = remote_body["savedAt"]
                            save_local_snapshot(snapshot)
                        elif status != HTTPStatus.OK:
                            self._send_json(status, remote_body)
                            return
                    else:
                        save_data_payload(body)
                backup_path = write_daily_backup(force=True)
                current = read_data_file()
                lead_count = len(current.get("leads", [])) if current else 0
                with STATE_LOCK:
                    CLIENT_STATE["explicit_logoff"] = True
                backup_rel = ""
                if backup_path:
                    try:
                        backup_rel = str(backup_path.relative_to(BASE_DIR))
                    except ValueError:
                        backup_rel = str(backup_path)
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "ok": True,
                        "cloudMode": CLOUD_MODE,
                        "remoteMode": REMOTE_MODE,
                        "leadCount": lead_count,
                        "backupFile": backup_rel,
                        "backupCount": count_backups(),
                    },
                )
                if not CLOUD_MODE:
                    trigger_shutdown(0.25)
            except Exception as exc:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": str(exc)})
            return

        self.send_error(HTTPStatus.NOT_FOUND, "Not found")


def bind_server() -> ThreadingHTTPServer:
    if CLOUD_MODE:
        host = os.environ.get("CRM_HOST", "0.0.0.0")
        port = int(os.environ.get("PORT", "8765"))
        return ThreadingHTTPServer((host, port), CRMRequestHandler)
    for port in PREFERRED_PORTS:
        try:
            return ThreadingHTTPServer(("127.0.0.1", port), CRMRequestHandler)
        except OSError as exc:
            if exc.errno in (errno.EADDRINUSE, 10048, 10013):
                continue
            raise
    return ThreadingHTTPServer(("127.0.0.1", 0), CRMRequestHandler)


def idle_monitor_loop(auto_exit: bool) -> None:
    started_at = time.monotonic()
    while not SHUTDOWN_EVENT.is_set():
        time.sleep(1.5)
        if not auto_exit:
            continue
        now = time.monotonic()
        with STATE_LOCK:
            seen = CLIENT_STATE["has_seen_client"]
            hb_age = now - CLIENT_STATE["last_heartbeat"]
            closed_at = CLIENT_STATE["last_window_close"]
            close_age = (now - closed_at) if closed_at > 0 else 0.0

        if not seen and (now - started_at) > NO_CLIENT_STARTUP_TIMEOUT_SEC:
            trigger_shutdown(0.1)
            return

        if seen:
            if closed_at > 0 and close_age > WINDOW_CLOSE_GRACE_SEC and hb_age > WINDOW_CLOSE_GRACE_SEC:
                trigger_shutdown(0.1)
                return
            if hb_age > HEARTBEAT_TIMEOUT_SEC:
                trigger_shutdown(0.1)
                return


def main() -> int:
    global SERVER_INSTANCE, SERVER_PORT

    args = sys.argv[1:]
    launch_browser = ("--launch" in args) and not CLOUD_MODE
    auto_exit = ("--auto-exit" in args) and not CLOUD_MODE

    ensure_directories()

    if not CLOUD_MODE:
        existing_url = check_existing_server()
        if existing_url:
            if launch_browser:
                open_crm_window(existing_url)
            else:
                print(f"Outreach CRM is already running at: {existing_url}")
                print("Open that URL in any browser.")
            return 2 if not launch_browser else 0

    # One-time idempotent repair for shifted lead notes on existing volumes (skipped in remote proxy mode)
    if not REMOTE_MODE:
        try:
            apply_one_time_note_repair()
        except Exception as exc:
            print(f"[note-repair] error: {exc}", flush=True)

    # Ensure today's daily backup exists on first launch if data already exists
    try:
        write_daily_backup(force=False)
    except Exception:
        pass

    SERVER_INSTANCE = bind_server()
    SERVER_PORT = int(SERVER_INSTANCE.server_address[1])
    display_host = os.environ.get("CRM_HOST", "0.0.0.0") if CLOUD_MODE else "127.0.0.1"
    url = f"http://{display_host}:{SERVER_PORT}"
    if not CLOUD_MODE:
        write_lock_file(SERVER_PORT)

    def _handle_signal(_sig: int, _frame: Any) -> None:
        trigger_shutdown(0.05)

    signal.signal(signal.SIGINT, _handle_signal)
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _handle_signal)
    if hasattr(signal, "SIGBREAK"):
        signal.signal(signal.SIGBREAK, _handle_signal)

    if auto_exit:
        threading.Thread(target=idle_monitor_loop, args=(True,), daemon=True).start()

    if launch_browser:
        threading.Timer(0.25, open_crm_window, args=(url,)).start()
    elif CLOUD_MODE:
        print("==========================================")
        print("  Outreach CRM Cloud Server Running")
        print("==========================================")
        print(f"  Bind: {url}")
        print(f"  Data: {DATA_FILE}")
        print(f"  Auth: {'enabled' if AUTH_PASSWORD else 'disabled'}")
        print("", flush=True)
    elif REMOTE_MODE:
        print("==========================================")
        print("  Outreach CRM Local -> Railway Sync Mode")
        print("==========================================")
        print(f"  Local URL:  {url}")
        print(f"  Railway:    {REMOTE_URL}")
        print(f"  Snapshot:   {DATA_FILE}")
        print(f"  Auth:       {'configured' if REMOTE_PASSWORD else 'MISSING CRM_PASSWORD in .env.local'}")
        print("")
        print("  All loads and saves go directly to Railway.")
        print("  Local data/crm_data.json is updated as a backup snapshot.")
        print('  Click "Log Off" in the CRM (or press Ctrl+C) to save backup & stop.')
        print("", flush=True)
    else:
        print("==========================================")
        print("  Outreach CRM Localhost Server Running")
        print("==========================================")
        print(f"  URL:  {url}")
        print(f"  Data: {DATA_FILE}")
        print("")
        print("  Open the URL above in any browser.")
        print('  Click "Log Off" in the CRM (or press Ctrl+C) to save backup & stop.')
        print("", flush=True)

    try:
        SERVER_INSTANCE.serve_forever()
    finally:
        try:
            write_daily_backup(force=True)
        except Exception:
            pass
        if not CLOUD_MODE:
            remove_lock_file()
        try:
            SERVER_INSTANCE.server_close()
        except Exception:
            pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

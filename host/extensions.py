"""Scoped in-app Extension Host, static/runtime doctor, rollback snapshots, and Store exporter."""

import ast
import asyncio
import copy
import hashlib
import importlib.util
import io
import json
import logging
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.parse
try:
    import yaml
except ImportError:
    yaml = None

from aiohttp import web

logger = logging.getLogger(__name__)

VALID_SLOTS = frozenset({"home_card", "chat_tool", "board_hook", "api_route", "settings_panel"})
VALID_PERMISSIONS = frozenset({"read_projects", "read_board", "write_storage", "outbound_http"})
EXT_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,47}$")
VERSION_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._+-]{0,31}$")
STARTER_DIR = Path(__file__).resolve().parent / "starter_extensions"

_FORBIDDEN_PY_CALLS = frozenset({"eval", "exec", "compile", "__import__", "breakpoint"})
_FORBIDDEN_PY_MODULES = frozenset({"subprocess", "ctypes", "pty", "shutil", "socket", "sqlite3"})
_FORBIDDEN_PY_ATTRS = frozenset({"system", "popen", "spawnl", "spawnv", "execv", "execve", "modules"})
_FORBIDDEN_LITERALS = ("desk.sqlite", "config.json", "release.p12", "id_rsa", "bot-desk-public")
_FORBIDDEN_JS_PATTERNS = (
    (re.compile(r"\beval\s*\("), "JS eval() is forbidden in app extensions."),
    (re.compile(r"\bnew\s+Function\s*\("), "JS new Function() is forbidden in app extensions."),
    (re.compile(r"\bdocument\.cookie\b"), "Extensions may not access document.cookie."),
    (re.compile(r"#(?:gate|pair)\b"), "Extensions may not target pairing or auth DOM elements."),
)


def _safe_relpath(base, rel):
    if not isinstance(rel, str) or not rel or rel.startswith("/") or "\\" in rel:
        raise ValueError("Invalid relative file path.")
    target = (base / rel).resolve()
    root = base.resolve()
    if root != target and root not in target.parents:
        raise ValueError("Path escapes extension directory.")
    return target


def _parse_manifest(ext_dir):
    manifest_path = ext_dir / "extension.yaml"
    if not manifest_path.is_file() or manifest_path.is_symlink():
        raise ValueError("Missing extension.yaml manifest.")
    raw = yaml.safe_load(manifest_path.read_text(encoding="utf-8"))
    if not isinstance(raw, dict):
        raise ValueError("extension.yaml must be a YAML mapping.")
    ext_id = str(raw.get("id") or "").strip()
    if not EXT_ID_RE.fullmatch(ext_id):
        raise ValueError("Manifest id must match [a-z0-9][a-z0-9_-]{0,47}.")
    name = str(raw.get("name") or "").strip()
    if not name or len(name) > 80:
        raise ValueError("Manifest name must be 1-80 characters.")
    version = str(raw.get("version") or "0.1.0").strip()
    if not VERSION_RE.fullmatch(version):
        raise ValueError("Manifest version must be a valid version label.")
    description = str(raw.get("description") or "").strip()
    if not description:
        raise ValueError("Manifest description is required.")
    slots = [str(s) for s in (raw.get("slots") or [])]
    bad_slots = [s for s in slots if s not in VALID_SLOTS]
    if bad_slots:
        raise ValueError(f"Unsupported slot(s): {', '.join(bad_slots)}.")
    perms = [str(p) for p in (raw.get("permissions") or [])]
    bad_perms = [p for p in perms if p not in VALID_PERMISSIONS]
    if bad_perms:
        raise ValueError(f"Unsupported permission(s): {', '.join(bad_perms)}.")
    settings_schema = raw.get("settings_schema") or {}
    if not isinstance(settings_schema, dict):
        raise ValueError("settings_schema must be a mapping.")
    cleaned_schema = {}
    for key, spec in settings_schema.items():
        if not isinstance(key, str) or not re.fullmatch(r"[a-zA-Z0-9_.-]{1,64}", key):
            raise ValueError(f"Invalid setting key: {key!r}.")
        if not isinstance(spec, dict):
            raise ValueError(f"Setting schema for {key!r} must be a mapping.")
        cleaned_schema[key] = {
            "type": str(spec.get("type") or "str"),
            "label": str(spec.get("label") or key),
            "default": spec.get("default", ""),
            "description": str(spec.get("description") or ""),
        }
    return {
        "id": ext_id,
        "name": name,
        "version": version,
        "description": description[:500],
        "author": str(raw.get("author") or "Local Owner")[:80],
        "slots": list(dict.fromkeys(slots)),
        "permissions": list(dict.fromkeys(perms)),
        "settings_schema": cleaned_schema,
        "backend": str(raw.get("backend") or ("backend.py" if (ext_dir / "backend.py").is_file() else "")),
        "ui": str(raw.get("ui") or ("ui.js" if (ext_dir / "ui.js").is_file() else "")),
        "css": str(raw.get("css") or ("style.css" if (ext_dir / "style.css").is_file() else "")),
    }


def _scan_python_ast(path, perms):
    errors = []
    source = path.read_text(encoding="utf-8")
    try:
        tree = ast.parse(source, filename=str(path))
    except SyntaxError as exc:
        return [f"{path.name}: syntax error on line {exc.lineno}: {exc.msg}"]
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                root_mod = alias.name.split(".")[0]
                if root_mod in _FORBIDDEN_PY_MODULES:
                    errors.append(f"{path.name}: forbidden module import {root_mod!r}.")
                if root_mod in ("urllib", "aiohttp", "http", "requests") and "outbound_http" not in perms:
                    errors.append(f"{path.name}: network module {root_mod!r} requires 'outbound_http' permission.")
        elif isinstance(node, ast.ImportFrom):
            root_mod = (node.module or "").split(".")[0]
            if root_mod in _FORBIDDEN_PY_MODULES:
                errors.append(f"{path.name}: forbidden module import {root_mod!r}.")
            if root_mod in ("urllib", "aiohttp", "http", "requests") and "outbound_http" not in perms:
                errors.append(f"{path.name}: network module {root_mod!r} requires 'outbound_http' permission.")
        elif isinstance(node, ast.Call):
            if isinstance(node.func, ast.Name) and node.func.id in _FORBIDDEN_PY_CALLS:
                errors.append(f"{path.name}: forbidden call {node.func.id}().")
            elif isinstance(node.func, ast.Attribute) and node.func.attr in _FORBIDDEN_PY_ATTRS:
                errors.append(f"{path.name}: forbidden attribute call .{node.func.attr}().")
        elif isinstance(node, ast.Attribute) and node.attr in _FORBIDDEN_PY_ATTRS:
            if isinstance(node.value, ast.Name) and node.value.id in ("os", "sys"):
                errors.append(f"{path.name}: forbidden core/OS attribute {node.value.id}.{node.attr}.")
        elif isinstance(node, ast.Constant) and isinstance(node.value, str):
            low = node.value.lower()
            for token in _FORBIDDEN_LITERALS:
                if token in low:
                    errors.append(f"{path.name}: forbidden host file reference {token!r}.")
            if re.search(r"(^|[\\/])\.env($|\b)", low):
                errors.append(f"{path.name}: extensions may not read host environment secret files.")
    return errors


def _scan_js_file(path):
    errors = []
    text = path.read_text(encoding="utf-8")
    for pattern, msg in _FORBIDDEN_JS_PATTERNS:
        if pattern.search(text):
            errors.append(f"{path.name}: {msg}")
    node_bin = shutil.which("node")
    if node_bin:
        res = subprocess.run([node_bin, "--check", str(path)], capture_output=True, text=True, timeout=10)
        if res.returncode != 0:
            errors.append(f"{path.name}: JS syntax check failed: {(res.stderr or res.stdout).strip()[:240]}")
    return errors


def doctor_extension(ext_dir, *, run_tests=True):
    """Validate manifest, file containment, static safety rules, and optional unit tests."""
    ext_dir = Path(ext_dir)
    checks = []
    errors = []
    manifest = None
    try:
        manifest = _parse_manifest(ext_dir)
        checks.append({"name": "manifest", "ok": True, "detail": f"{manifest['id']} v{manifest['version']}"})
    except ValueError as exc:
        errors.append(str(exc))
        checks.append({"name": "manifest", "ok": False, "detail": str(exc)})
        return {"ok": False, "manifest": None, "checks": checks, "errors": errors}

    # Verify no symlinks or escaping files inside extension directory
    file_count = 0
    total_bytes = 0
    for item in ext_dir.rglob("*"):
        if ".versions" in item.parts or "__pycache__" in item.parts:
            continue
        if item.is_symlink():
            errors.append(f"Symlinks are forbidden in extensions: {item.name}")
        elif item.is_file():
            file_count += 1
            total_bytes += item.stat().st_size
            if total_bytes > 5 * 1024 * 1024:
                errors.append("Extension exceeds 5 MiB size limit.")
                break
    checks.append({"name": "structure", "ok": not errors, "detail": f"{file_count} files ({total_bytes} bytes)"})

    # Verify declared asset files exist inside the extension dir
    perms = set(manifest["permissions"])
    for key in ("backend", "ui", "css"):
        rel = manifest.get(key)
        if not rel:
            continue
        try:
            target = _safe_relpath(ext_dir, rel)
            if not target.is_file():
                errors.append(f"Declared {key} file {rel!r} does not exist.")
        except ValueError as exc:
            errors.append(str(exc))

    # Static Python scan (includes runtime .py files and tests/)
    py_errors = []
    for py_file in sorted(ext_dir.rglob("*.py")):
        if ".versions" in py_file.parts or "__pycache__" in py_file.parts:
            continue
        py_errors.extend(_scan_python_ast(py_file, perms))
    errors.extend(py_errors)
    checks.append({"name": "python_safety", "ok": not py_errors, "detail": "safe" if not py_errors else "; ".join(py_errors[:3])})

    # Static JS scan
    js_errors = []
    for js_file in sorted(ext_dir.rglob("*.js")):
        if ".versions" in js_file.parts:
            continue
        js_errors.extend(_scan_js_file(js_file))
    errors.extend(js_errors)
    checks.append({"name": "js_safety", "ok": not js_errors, "detail": "safe" if not js_errors else "; ".join(js_errors[:3])})

    # Optional isolated test run (only executed after explicit user approval, with a minimal scrubbed env)
    tests_dir = ext_dir / "tests"
    if run_tests and tests_dir.is_dir() and not errors:
        test_files = sorted(tests_dir.glob("test_*.py"))
        if test_files:
            with tempfile.TemporaryDirectory(prefix="mesh-ext-test-") as tmp:
                env = {
                    "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
                    "HOME": tmp,
                    "TMPDIR": tmp,
                    "LANG": os.environ.get("LANG", "C.UTF-8"),
                    "LC_ALL": "C.UTF-8",
                    "PYTHONNOUSERSITE": "1",
                    "PYTHONPATH": str(Path(__file__).resolve().parent) + os.pathsep + str(ext_dir),
                    "MESH_EXT_TEST_DIR": tmp,
                }
                res = subprocess.run(
                    [sys.executable, "-m", "unittest", "discover", "-s", str(tests_dir)],
                    cwd=str(ext_dir),
                    env=env,
                    capture_output=True,
                    text=True,
                    timeout=20,
                )
                ok = res.returncode == 0
                detail = (res.stderr or res.stdout).strip().splitlines()[-1] if (res.stderr or res.stdout).strip() else "ok"
                checks.append({"name": "unit_tests", "ok": ok, "detail": detail[:220]})
                if not ok:
                    errors.append(f"Extension tests failed: {(res.stderr or res.stdout)[-400:].strip()}")

    return {"ok": not errors, "manifest": manifest, "checks": checks, "errors": errors}


class ExtensionStorage:
    """Isolated JSON key-value store scoped strictly to one extension."""

    def __init__(self, path, writable):
        self._path = Path(path)
        self._writable = bool(writable)

    def _read_all(self):
        if not self._path.is_file():
            return {}
        try:
            data = json.loads(self._path.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else {}
        except (OSError, ValueError):
            return {}

    def get(self, key, default=None):
        return copy.deepcopy(self._read_all().get(str(key), default))

    def all(self):
        return self._read_all()

    def set(self, key, value):
        if not self._writable:
            raise PermissionError("Extension lacks 'write_storage' permission.")
        data = self._read_all()
        data[str(key)] = value
        encoded = json.dumps(data, ensure_ascii=False, indent=2)
        if len(encoded.encode("utf-8")) > 512 * 1024:
            raise ValueError("Extension storage limit (512 KiB) exceeded.")
        self._path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        tmp = self._path.with_suffix(".tmp")
        tmp.write_text(encoded, encoding="utf-8")
        os.replace(tmp, self._path)
        return value

    def delete(self, key):
        if not self._writable:
            raise PermissionError("Extension lacks 'write_storage' permission.")
        data = self._read_all()
        if str(key) in data:
            del data[str(key)]
            self._path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            tmp = self._path.with_suffix(".tmp")
            tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
            os.replace(tmp, self._path)


class ExtensionContext:
    """Scoped runtime API passed to an extension's register(ctx) function."""

    def __init__(self, manager, manifest, settings):
        self._manager = manager
        self.id = manifest["id"]
        self.manifest = copy.deepcopy(manifest)
        self.permissions = frozenset(manifest["permissions"])
        self.settings = copy.deepcopy(settings)
        self.storage = ExtensionStorage(
            manager.data_dir / self.id / "store.json",
            writable="write_storage" in self.permissions,
        )
        self.routes = {}
        self.board_hooks = []

    def register_route(self, method, sub_path, handler):
        if "api_route" not in self.manifest["slots"]:
            raise PermissionError("Extension did not declare 'api_route' slot.")
        m = str(method).upper()
        if m not in ("GET", "POST", "PUT", "DELETE"):
            raise ValueError("Unsupported HTTP method for extension route.")
        clean = "/" + str(sub_path).strip("/")
        if not re.fullmatch(r"/[a-zA-Z0-9_./-]{1,120}", clean) or ".." in clean:
            raise ValueError("Invalid extension sub-path.")
        self.routes[(m, clean)] = handler

    def register_board_hook(self, callback):
        if "board_hook" not in self.manifest["slots"]:
            raise PermissionError("Extension did not declare 'board_hook' slot.")
        if not callable(callback):
            raise TypeError("Board hook must be callable.")
        self.board_hooks.append(callback)

    def list_projects(self):
        if "read_projects" not in self.permissions:
            raise PermissionError("Extension lacks 'read_projects' permission.")
        desk = self._manager.desk
        if not desk:
            return []
        rows = desk.db.execute("SELECT id,name,model FROM bots WHERE COALESCE(kind,'project')='project' ORDER BY rowid")
        return [dict(r) for r in rows]

    def list_board(self, bot_id=None):
        if "read_board" not in self.permissions:
            raise PermissionError("Extension lacks 'read_board' permission.")
        desk = self._manager.desk
        if not desk:
            return []
        if bot_id:
            rows = desk.db.execute(
                "SELECT id,bot,prompt,state,phase,started,ended FROM turns WHERE bot=? AND COALESCE(phase,'')!='Board update' ORDER BY started DESC LIMIT 50",
                (str(bot_id),),
            )
        else:
            rows = desk.db.execute(
                "SELECT id,bot,prompt,state,phase,started,ended FROM turns WHERE COALESCE(phase,'')!='Board update' ORDER BY started DESC LIMIT 50"
            )
        return [dict(r) for r in rows]


class ExtensionManager:
    """Manages installed, staged, versioned, and running in-app extensions for Hermes Mesh."""

    def __init__(self, state_dir, desk=None):
        self.state = Path(state_dir)
        self.desk = desk
        self.ext_dir = self.state / "extensions"
        self.staging_dir = self.ext_dir / ".staging"
        self.data_dir = self.state / "extension-data"
        self.registry_file = self.state / "extensions.json"
        self.ext_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.staging_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.data_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.loaded = {}
        self.errors = {}
        self._seed_starters()
        self.reload()

    def _read_registry(self):
        if not self.registry_file.is_file():
            return {"safe_mode": False, "enabled": {}, "settings": {}}
        try:
            data = json.loads(self.registry_file.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                data.setdefault("safe_mode", False)
                data.setdefault("enabled", {})
                data.setdefault("settings", {})
                return data
        except (OSError, ValueError):
            pass
        return {"safe_mode": False, "enabled": {}, "settings": {}}

    def _write_registry(self, data):
        tmp = self.registry_file.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        os.chmod(tmp, 0o600)
        os.replace(tmp, self.registry_file)

    def _seed_starters(self):
        """Copy bundled starter extensions once (enabled by default on first boot)."""
        if not STARTER_DIR.is_dir():
            return
        reg = self._read_registry()
        changed = False
        for starter in sorted(STARTER_DIR.iterdir()):
            if not starter.is_dir() or not (starter / "extension.yaml").is_file():
                continue
            ext_id = starter.name
            target = self.ext_dir / ext_id
            if not target.exists():
                shutil.copytree(starter, target, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
                if ext_id not in reg["enabled"]:
                    reg["enabled"][ext_id] = True
                    changed = True
        if changed:
            self._write_registry(reg)

    def _effective_settings(self, manifest, saved):
        out = {}
        saved = saved if isinstance(saved, dict) else {}
        for key, spec in (manifest.get("settings_schema") or {}).items():
            out[key] = saved.get(key, spec.get("default", ""))
        return out

    def reload(self):
        self.loaded.clear()
        self.errors.clear()
        reg = self._read_registry()
        if reg.get("safe_mode"):
            return
        for item in sorted(self.ext_dir.iterdir()):
            if item.name.startswith(".") or not item.is_dir():
                continue
            ext_id = item.name
            if not reg["enabled"].get(ext_id, False):
                continue
            self._load_one(ext_id, item, reg)

    def _load_one(self, ext_id, path, reg):
        report = doctor_extension(path, run_tests=False)
        if not report["ok"]:
            self.errors[ext_id] = "; ".join(report["errors"])[:400]
            return False
        manifest = report["manifest"]
        if manifest["id"] != ext_id:
            self.errors[ext_id] = f"Folder name {ext_id!r} does not match manifest id {manifest['id']!r}."
            return False
        settings = self._effective_settings(manifest, reg["settings"].get(ext_id))
        ctx = ExtensionContext(self, manifest, settings)
        if manifest.get("backend"):
            backend_path = _safe_relpath(path, manifest["backend"])
            try:
                mod_name = f"_mesh_ext_{ext_id.replace('-', '_')}_{int(time.time()*1000)}"
                spec = importlib.util.spec_from_file_location(mod_name, backend_path)
                module = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(module)
                if hasattr(module, "register"):
                    module.register(ctx)
            except Exception as exc:
                self.errors[ext_id] = f"Backend load error: {type(exc).__name__}: {str(exc)[:240]}"
                logger.warning("Extension %s failed to load: %s", ext_id, exc)
                return False
        self.loaded[ext_id] = {"manifest": manifest, "ctx": ctx, "path": path}
        return True

    def _versions_of(self, ext_id):
        vdir = self.ext_dir / ext_id / ".versions"
        if not vdir.is_dir():
            return []
        return sorted((p.name for p in vdir.iterdir() if p.is_dir()), reverse=True)

    def _summarize_dir(self, ext_id, path, *, staged=False, reg=None):
        reg = reg or self._read_registry()
        report = doctor_extension(path, run_tests=False)
        manifest = report["manifest"] or {"id": ext_id, "name": ext_id, "version": "?", "description": "", "slots": [], "permissions": [], "settings_schema": {}}
        enabled = False if staged else bool(reg["enabled"].get(ext_id, False))
        active = ext_id in self.loaded and not staged
        return {
            "id": ext_id,
            "name": manifest["name"],
            "version": manifest["version"],
            "description": manifest["description"],
            "author": manifest.get("author", "Local Owner"),
            "slots": manifest["slots"],
            "permissions": manifest["permissions"],
            "settings_schema": manifest["settings_schema"],
            "settings": self._effective_settings(manifest, reg["settings"].get(ext_id)),
            "has_ui": bool(manifest.get("ui")),
            "has_css": bool(manifest.get("css")),
            "staged": staged,
            "enabled": enabled,
            "active": active,
            "doctor_ok": report["ok"],
            "doctor_errors": report["errors"],
            "error": self.errors.get(ext_id, ""),
            "versions": [] if staged else self._versions_of(ext_id),
        }

    def list_extensions(self):
        reg = self._read_registry()
        installed = []
        for item in sorted(self.ext_dir.iterdir()):
            if item.name.startswith(".") or not item.is_dir():
                continue
            installed.append(self._summarize_dir(item.name, item, staged=False, reg=reg))
        staged = []
        for item in sorted(self.staging_dir.iterdir()):
            if item.name.startswith(".") or not item.is_dir():
                continue
            staged.append(self._summarize_dir(item.name, item, staged=True, reg=reg))
        return {
            "safe_mode": bool(reg.get("safe_mode")),
            "installed": installed,
            "staged": staged,
        }

    def stage_files(self, ext_id, files):
        """Write/update an extension in .staging/<ext_id>/ and return doctor verification."""
        if not EXT_ID_RE.fullmatch(str(ext_id or "")):
            raise ValueError("Invalid extension ID.")
        if not isinstance(files, dict) or not files:
            raise ValueError("Provide a non-empty files mapping.")
        target = self.staging_dir / ext_id
        if target.exists():
            shutil.rmtree(target)
        target.mkdir(mode=0o700, parents=True)
        for rel, content in files.items():
            dest = _safe_relpath(target, rel)
            dest.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            if isinstance(content, bytes):
                dest.write_bytes(content)
            else:
                dest.write_text(str(content), encoding="utf-8")
        # Static verification only during staging; never execute staged code before user approval.
        return doctor_extension(target, run_tests=False)

    def _snapshot_installed(self, ext_id):
        current = self.ext_dir / ext_id
        if not current.is_dir():
            return None
        try:
            ver = _parse_manifest(current)["version"]
        except ValueError:
            ver = "prev"
        vdir = current / ".versions"
        vdir.mkdir(mode=0o700, exist_ok=True)
        tag = f"{int(time.time())}-{ver}"
        snap = vdir / tag
        if snap.exists():
            snap = vdir / f"{tag}-{int(time.time()*1000)%1000}"
        shutil.copytree(current, snap, ignore=shutil.ignore_patterns(".versions", "__pycache__", "*.pyc"))
        # Keep the 5 most recent snapshots
        old = sorted((p for p in vdir.iterdir() if p.is_dir()), reverse=True)[5:]
        for p in old:
            shutil.rmtree(p, ignore_errors=True)
        return snap.name

    def approve_and_enable(self, ext_id):
        """Promote a staged extension (with automatic rollback snapshot) or enable an installed one."""
        if not EXT_ID_RE.fullmatch(str(ext_id or "")):
            raise ValueError("Invalid extension ID.")
        staged = self.staging_dir / ext_id
        installed = self.ext_dir / ext_id
        source = staged if staged.is_dir() else installed
        if not source.is_dir():
            raise FileNotFoundError(f"Extension {ext_id!r} not found.")
        report = doctor_extension(source, run_tests=True)
        if not report["ok"]:
            raise ValueError("Extension failed doctor checks: " + "; ".join(report["errors"]))
        if report["manifest"]["id"] != ext_id:
            raise ValueError(f"Manifest id {report['manifest']['id']!r} must match {ext_id!r}.")
        if staged.is_dir():
            vdir_backup = None
            if installed.is_dir():
                self._snapshot_installed(ext_id)
                vdir = installed / ".versions"
                if vdir.is_dir():
                    vdir_backup = self.staging_dir / (".vtmp-" + ext_id)
                    if vdir_backup.exists():
                        shutil.rmtree(vdir_backup)
                    shutil.move(str(vdir), str(vdir_backup))
                shutil.rmtree(installed)
            shutil.move(str(staged), str(installed))
            if vdir_backup and vdir_backup.is_dir():
                shutil.move(str(vdir_backup), str(installed / ".versions"))
        reg = self._read_registry()
        reg["enabled"][ext_id] = True
        reg["safe_mode"] = False
        self._write_registry(reg)
        self.reload()
        if ext_id in self.errors:
            raise RuntimeError(self.errors[ext_id])
        return self._summarize_dir(ext_id, installed, staged=False, reg=reg)

    def disable(self, ext_id):
        if not EXT_ID_RE.fullmatch(str(ext_id or "")):
            raise ValueError("Invalid extension ID.")
        reg = self._read_registry()
        reg["enabled"][ext_id] = False
        self._write_registry(reg)
        self.reload()
        return {"id": ext_id, "enabled": False}

    def rollback(self, ext_id, version_tag=None):
        if not EXT_ID_RE.fullmatch(str(ext_id or "")):
            raise ValueError("Invalid extension ID.")
        installed = self.ext_dir / ext_id
        vdir = installed / ".versions"
        versions = self._versions_of(ext_id)
        if not versions:
            raise FileNotFoundError(f"No previous version snapshot found for {ext_id!r}.")
        chosen = version_tag if version_tag in versions else versions[0]
        snap = vdir / chosen
        tmp_versions = self.staging_dir / (".vrb-" + ext_id)
        if tmp_versions.exists():
            shutil.rmtree(tmp_versions)
        shutil.copytree(vdir, tmp_versions)
        try:
            for child in list(installed.iterdir()):
                if child.name == ".versions":
                    continue
                if child.is_dir():
                    shutil.rmtree(child)
                else:
                    child.unlink()
            for child in (tmp_versions / chosen).iterdir():
                dest = installed / child.name
                if child.is_dir():
                    shutil.copytree(child, dest)
                else:
                    shutil.copy2(child, dest)
        finally:
            shutil.rmtree(tmp_versions, ignore_errors=True)
        self.reload()
        return self._summarize_dir(ext_id, installed, staged=False)

    def set_safe_mode(self, enabled):
        reg = self._read_registry()
        reg["safe_mode"] = bool(enabled)
        self._write_registry(reg)
        self.reload()
        return {"safe_mode": reg["safe_mode"]}

    def save_settings(self, ext_id, values):
        if not EXT_ID_RE.fullmatch(str(ext_id or "")):
            raise ValueError("Invalid extension ID.")
        installed = self.ext_dir / ext_id
        if not installed.is_dir():
            raise FileNotFoundError(f"Extension {ext_id!r} is not installed.")
        manifest = _parse_manifest(installed)
        schema = manifest.get("settings_schema") or {}
        if not isinstance(values, dict):
            raise ValueError("Settings must be a JSON object.")
        cleaned = {}
        for key, spec in schema.items():
            if key not in values:
                continue
            val = values[key]
            stype = spec.get("type", "str")
            if stype in ("bool", "boolean"):
                cleaned[key] = bool(val)
            elif stype in ("int", "integer"):
                cleaned[key] = int(val)
            elif stype in ("list", "array"):
                cleaned[key] = list(val) if isinstance(val, list) else [x.strip() for x in str(val).splitlines() if x.strip()]
            else:
                cleaned[key] = str(val)[:4000]
        reg = self._read_registry()
        reg["settings"][ext_id] = {**reg["settings"].get(ext_id, {}), **cleaned}
        self._write_registry(reg)
        self.reload()
        return self._effective_settings(manifest, reg["settings"].get(ext_id))

    def asset_response(self, ext_id, asset_name):
        entry = self.loaded.get(ext_id)
        if not entry:
            raise web.HTTPNotFound(text="Extension is not active.")
        manifest = entry["manifest"]
        if asset_name == "ui.js" and manifest.get("ui"):
            path = _safe_relpath(entry["path"], manifest["ui"])
            return web.Response(text=path.read_text(encoding="utf-8"), content_type="application/javascript")
        if asset_name == "style.css" and manifest.get("css"):
            path = _safe_relpath(entry["path"], manifest["css"])
            return web.Response(text=path.read_text(encoding="utf-8"), content_type="text/css")
        raise web.HTTPNotFound(text="Extension asset not found.")

    async def dispatch_route(self, ext_id, method, sub_path, req):
        entry = self.loaded.get(ext_id)
        if not entry:
            raise web.HTTPNotFound(text="Extension is not active.")
        clean = "/" + str(sub_path).strip("/")
        handler = entry["ctx"].routes.get((method.upper(), clean))
        if not handler:
            raise web.HTTPNotFound(text="Extension route not found.")
        try:
            body = await req.json() if req.method not in ("GET", "HEAD") and req.can_read_body else {}
        except ValueError:
            body = {}
        try:
            result = handler(dict(req.query), body)
            if asyncio.iscoroutine(result):
                result = await asyncio.wait_for(result, timeout=15)
            return web.json_response(result if isinstance(result, (dict, list)) else {"result": result})
        except PermissionError as exc:
            raise web.HTTPForbidden(text=str(exc))
        except Exception as exc:
            self.errors[ext_id] = f"Route error: {type(exc).__name__}: {str(exc)[:200]}"
            logger.warning("Extension %s route %s failed: %s", ext_id, clean, exc)
            raise web.HTTPInternalServerError(text=f"Extension {ext_id} encountered an error.")

    def emit_board_event(self, event):
        """Notify all active extensions' board hooks with strict crash isolation."""
        payload = copy.deepcopy(event)
        for ext_id, entry in list(self.loaded.items()):
            for hook in entry["ctx"].board_hooks:
                try:
                    hook(payload)
                except Exception as exc:
                    self.errors[ext_id] = f"Board hook error: {type(exc).__name__}: {str(exc)[:200]}"
                    logger.warning("Extension %s board hook failed: %s", ext_id, exc)

    def export_archive(self, ext_id):
        if not EXT_ID_RE.fullmatch(str(ext_id or "")):
            raise ValueError("Invalid extension ID.")
        source = self.ext_dir / ext_id
        if not source.is_dir():
            raise FileNotFoundError(f"Extension {ext_id!r} not found.")
        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode="w:gz") as tar:
            for item in sorted(source.rglob("*")):
                if ".versions" in item.parts or "__pycache__" in item.parts or item.is_symlink():
                    continue
                if item.is_file():
                    tar.add(item, arcname=f"{ext_id}/{item.relative_to(source)}")
        return buf.getvalue()

    def import_archive(self, raw_bytes):
        """Extract a .tar.gz extension archive into .staging/ and run doctor checks."""
        if len(raw_bytes) > 5 * 1024 * 1024:
            raise ValueError("Archive exceeds 5 MiB limit.")
        with tempfile.TemporaryDirectory(prefix="mesh-ext-import-") as tmp:
            root = Path(tmp)
            with tarfile.open(fileobj=io.BytesIO(raw_bytes), mode="r:gz") as tar:
                for member in tar.getmembers():
                    if member.issym() or member.islnk() or member.name.startswith("/") or ".." in Path(member.name).parts:
                        raise ValueError(f"Unsafe archive entry: {member.name}")
                tar.extractall(root)
            candidates = list(root.rglob("extension.yaml"))
            if len(candidates) != 1:
                raise ValueError("Archive must contain exactly one extension.yaml.")
            ext_root = candidates[0].parent
            manifest = _parse_manifest(ext_root)
            ext_id = manifest["id"]
            staged = self.staging_dir / ext_id
            if staged.exists():
                shutil.rmtree(staged)
            shutil.copytree(ext_root, staged, ignore=shutil.ignore_patterns(".versions", "__pycache__", "*.pyc"))
            return doctor_extension(staged, run_tests=False)

    def import_git(self, repo_url, subdir=""):
        """Clone a public HTTPS Git repository into .staging/ and run doctor checks (never auto-enables)."""
        parsed = urllib.parse.urlsplit(str(repo_url or "").strip())
        if parsed.scheme != "https" or not parsed.hostname:
            raise ValueError("Provide a valid https:// Git repository URL.")
        git_bin = shutil.which("git")
        if not git_bin:
            raise RuntimeError("git is required to import extensions from a repository URL.")
        with tempfile.TemporaryDirectory(prefix="mesh-ext-git-") as tmp:
            clone = Path(tmp) / "repo"
            env = {**os.environ, "GIT_TERMINAL_PROMPT": "0"}
            res = subprocess.run([git_bin, "clone", "--depth", "1", repo_url, str(clone)],
                                 capture_output=True, text=True, env=env, timeout=45)
            if res.returncode != 0:
                raise RuntimeError("Could not clone repository: " + (res.stderr or res.stdout).strip()[:240])
            source = _safe_relpath(clone, subdir) if subdir else clone
            if not (source / "extension.yaml").is_file():
                found = [p.parent for p in source.rglob("extension.yaml") if ".git" not in p.parts]
                if len(found) == 1:
                    source = found[0]
                else:
                    raise ValueError("Repository does not contain a single extension.yaml.")
            manifest = _parse_manifest(source)
            ext_id = manifest["id"]
            staged = self.staging_dir / ext_id
            if staged.exists():
                shutil.rmtree(staged)
            shutil.copytree(source, staged, ignore=shutil.ignore_patterns(".git", ".versions", "__pycache__", "*.pyc"))
            return doctor_extension(staged, run_tests=False)

    def export_hermes_plugin(self, ext_id, dest_dir):
        """Export any Hermes Mesh extension as a standalone Hermes Plugin Store repository."""
        if not EXT_ID_RE.fullmatch(str(ext_id or "")):
            raise ValueError("Invalid extension ID.")
        source = self.ext_dir / ext_id
        if not source.is_dir():
            raise FileNotFoundError(f"Extension {ext_id!r} not found.")
        report = doctor_extension(source, run_tests=True)
        if not report["ok"]:
            raise ValueError("Extension must pass doctor before exporting: " + "; ".join(report["errors"]))
        m = report["manifest"]
        plugin_name = f"hermes-mesh-ext-{ext_id}"
        out = Path(dest_dir) / plugin_name
        if out.exists():
            shutil.rmtree(out)
        out.mkdir(parents=True)
        shutil.copytree(source, out / "extension", ignore=shutil.ignore_patterns(".versions", "__pycache__", "*.pyc"))
        plugin_yaml = {
            "manifest_version": 2,
            "name": plugin_name,
            "version": m["version"],
            "kind": "standalone",
            "description": m["description"],
            "author": m.get("author", "Hermes Mesh Extension Author"),
            "license": "MIT",
            "platforms": ["linux"],
            "requires_hermes": ">=0.23.0",
            "tags": ["hermes-mesh", "extension", *m["slots"]],
            "capabilities": [],
            "provides_tools": [],
        }
        (out / "plugin.yaml").write_text(yaml.safe_dump(plugin_yaml, sort_keys=False), encoding="utf-8")
        (out / "__init__.py").write_text(
            f'"""Hermes Mesh extension package: {m["name"]}."""\n'
            "from pathlib import Path\n\n"
            "EXTENSION_DIR = Path(__file__).resolve().parent / 'extension'\n\n\n"
            "def register(ctx):\n"
            f'    """Register slash helper pointing Hermes Mesh at this bundled extension."""\n'
            f'    ctx.register_command("ext-{ext_id}", lambda raw_args="": '
            f'"Hermes Mesh extension {m["name"]} (v{m["version"]}) is bundled at " + str(EXTENSION_DIR), '
            f'description="Inspect bundled Hermes Mesh extension {m["name"]}")\n',
            encoding="utf-8",
        )
        (out / "README.md").write_text(
            f"# {m['name']} — Hermes Mesh Extension\n\n{m['description']}\n\n"
            f"- **Extension ID:** `{ext_id}`\n"
            f"- **Version:** `{m['version']}`\n"
            f"- **Slots:** {', '.join(m['slots']) or 'none'}\n"
            f"- **Permissions:** {', '.join(m['permissions']) or 'none'}\n\n"
            "## Install into Hermes Mesh\n\n"
            "Import via **Plugin Bot** or install from CLI:\n\n"
            f"```sh\nhermes mesh ext install https://github.com/OWNER/{plugin_name}\n```\n",
            encoding="utf-8",
        )
        (out / "LICENSE").write_text("MIT License\n", encoding="utf-8")
        catalog = {
            "name": plugin_name,
            "title": m["name"],
            "repo": f"https://github.com/OWNER/{plugin_name}",
            "sha": "0" * 40,
            "version": m["version"],
            "description": m["description"],
            "maintainer": "OWNER",
            "tier": "community",
            "category": "platform",
            "docs_url": f"https://github.com/OWNER/{plugin_name}#readme",
            "requires_hermes": ">=0.23.0",
            "readme": True,
            "platforms": ["linux"],
            "capabilities": {
                "provides_tools": [],
                "provides_hooks": [],
                "provides_middleware": [],
                "requires_env": [],
            },
        }
        (out / "catalog-entry.yaml").write_text(yaml.safe_dump(catalog, sort_keys=False), encoding="utf-8")
        return out

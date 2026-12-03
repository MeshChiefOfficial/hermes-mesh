"""Pure-SDK, zero-dependency personal Android APK builder for Hermes Mesh.
Compiles mobile-template/android/ from source in ~3-5s with <150 MB RAM using aapt2 + javac + d8 + zipalign + apksigner,
bakes in the user's own host origin (and optional one-time pairing bootstrap), and signs with a local per-host keystore."""

import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
import zipfile

BASE_DIR = Path(__file__).resolve().parent
TEMPLATE_DIR = BASE_DIR / "mobile-template" / "android"
DEFAULT_PKG = "dev.hermesmesh.personal"
APP_NAME_RE = re.compile(r"[^A-Za-z0-9 _.-]")


def find_toolchain():
    javac = shutil.which("javac")
    keytool = shutil.which("keytool")
    sdk_candidates = [
        os.environ.get("ANDROID_HOME", ""),
        os.environ.get("ANDROID_SDK_ROOT", ""),
        "/opt/android-sdk",
        "/root/android-sdk",
        str(Path.home() / "Android" / "Sdk"),
        "/usr/lib/android-sdk",
    ]
    sdk = None
    for c in sdk_candidates:
        if c and Path(c).is_dir() and (Path(c) / "build-tools").is_dir() and (Path(c) / "platforms").is_dir():
            sdk = Path(c)
            break
    if not sdk:
        return {"ready": False, "missing": ["android-sdk"], "javac": javac, "keytool": keytool}

    bt_dirs = sorted((p for p in (sdk / "build-tools").iterdir() if p.is_dir()), key=lambda p: p.name, reverse=True)
    plat_dirs = sorted((p for p in (sdk / "platforms").iterdir() if p.is_dir() and (p / "android.jar").is_file()), key=lambda p: p.name, reverse=True)
    bt = bt_dirs[0] if bt_dirs else None
    android_jar = (plat_dirs[0] / "android.jar") if plat_dirs else None

    tools = {
        "javac": javac,
        "keytool": keytool,
        "aapt2": str(bt / "aapt2") if bt and (bt / "aapt2").is_file() else None,
        "d8": str(bt / "d8") if bt and (bt / "d8").is_file() else None,
        "zipalign": str(bt / "zipalign") if bt and (bt / "zipalign").is_file() else None,
        "apksigner": str(bt / "apksigner") if bt and (bt / "apksigner").is_file() else None,
        "android_jar": str(android_jar) if android_jar else None,
    }
    missing = [k for k, v in tools.items() if not v]
    return {"ready": len(missing) == 0, "missing": missing, "sdk": str(sdk), **tools}


def _ensure_keystore(out_dir, keytool):
    ks = out_dir / "release.jks"
    pw_file = out_dir / "keystore.pass"
    if ks.is_file() and pw_file.is_file():
        return ks, pw_file.read_text("utf-8").strip()
    out_dir.mkdir(parents=True, exist_ok=True)
    pw = hashlib.sha256(os.urandom(32)).hexdigest()[:24]
    subprocess.run(
        [
            keytool, "-genkeypair", "-v",
            "-keystore", str(ks),
            "-alias", "hermes-mesh",
            "-keyalg", "RSA", "-keysize", "2048", "-validity", "10000",
            "-storepass", pw, "-keypass", pw,
            "-dname", "CN=Hermes Mesh Personal, O=Self-Hosted, C=US",
        ],
        check=True, capture_output=True, text=True, timeout=60,
    )
    os.chmod(ks, 0o600)
    pw_file.write_text(pw + "\n", "utf-8")
    os.chmod(pw_file, 0o600)
    return ks, pw


def _run(cmd, cwd=None, timeout=120):
    res = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=timeout)
    if res.returncode != 0:
        msg = (res.stderr or res.stdout or "Command failed").strip()
        raise RuntimeError(f"{Path(cmd[0]).name} failed: {msg[-600:]}")
    return res.stdout


def template_files():
    if not TEMPLATE_DIR.is_dir():
        return []
    return sorted(str(p.relative_to(TEMPLATE_DIR)) for p in TEMPLATE_DIR.rglob("*") if p.is_file())


def custom_icon_path(state_dir):
    return Path(state_dir) / "app-builder" / "custom-icon.png"


def save_custom_icon(state_dir, raw_bytes):
    if not raw_bytes or len(raw_bytes) > 2 * 1024 * 1024:
        raise ValueError("Icon image must be non-empty and under 2 MB.")
    out_dir = Path(state_dir) / "app-builder"
    out_dir.mkdir(parents=True, exist_ok=True)
    dst = custom_icon_path(state_dir)
    try:
        from io import BytesIO
        from PIL import Image
        im = Image.open(BytesIO(raw_bytes)).convert("RGBA")
        w, h = im.size
        side = min(w, h)
        left, top = (w - side) // 2, (h - side) // 2
        im = im.crop((left, top, left + side, top + side)).resize((512, 512), Image.Resampling.LANCZOS)
        im.save(dst, format="PNG")
    except ImportError:
        if not raw_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
            raise ValueError("Pillow not installed; please upload a PNG image.")
        dst.write_bytes(raw_bytes)
    return dst


def clear_custom_icon(state_dir):
    p = custom_icon_path(state_dir)
    if p.is_file():
        p.unlink()


def _prepare_icons(state_dir, web_dir, res_dir):
    custom = custom_icon_path(state_dir)
    if custom.is_file():
        src = custom
    elif (Path(web_dir) / "icon-512.png").is_file():
        src = Path(web_dir) / "icon-512.png"
    else:
        src = Path(web_dir) / "icon-192.png"
    bg_hex = "#183D39"
    if not src.is_file():
        return bg_hex
    try:
        from PIL import Image
        im = Image.open(src).convert("RGBA")
        w, h = im.size
        side = min(w, h)
        left, top = (w - side) // 2, (h - side) // 2
        sq = im.crop((left, top, left + side, top + side))

        # Detect whether corners are transparent (like rounded-square icons) vs full-bleed square photo
        c_alpha = sq.getpixel((0, 0))[3]
        sample_pt = sq.getpixel((max(1, side // 8), max(1, side // 8)))
        if sample_pt[3] > 200:
            bg_hex = f"#{sample_pt[0]:02X}{sample_pt[1]:02X}{sample_pt[2]:02X}"

        # Legacy 192x192 icon (notifications / Quick Settings tile / legacy launchers)
        sq.resize((192, 192), Image.Resampling.LANCZOS).save(res_dir / "mipmap-xxxhdpi" / "ic_launcher.png", format="PNG")

        # Adaptive icon 432x432 foreground (108dp @ xxxhdpi):
        # Full-bleed opaque icons fill 432x432 edge-to-edge; transparent-corner icons sit at 80% centered over matching bg
        if c_alpha < 200:
            canvas = Image.new("RGBA", (432, 432), (0, 0, 0, 0))
            inner = sq.resize((346, 346), Image.Resampling.LANCZOS)
            canvas.paste(inner, (43, 43), inner)
            canvas.save(res_dir / "mipmap-xxxhdpi" / "ic_launcher_foreground.png", format="PNG")
        else:
            sq.resize((432, 432), Image.Resampling.LANCZOS).save(res_dir / "mipmap-xxxhdpi" / "ic_launcher_foreground.png", format="PNG")
    except Exception:
        shutil.copy2(src, res_dir / "mipmap-xxxhdpi" / "ic_launcher.png")
        shutil.copy2(src, res_dir / "mipmap-xxxhdpi" / "ic_launcher_foreground.png")
    return bg_hex


def status(state_dir):
    tc = find_toolchain()
    out_dir = Path(state_dir) / "app-builder"
    meta_file = out_dir / "latest.json"
    apk_file = out_dir / "hermes-mesh-personal.apk"
    meta = None
    if meta_file.is_file() and apk_file.is_file():
        try:
            meta = json.loads(meta_file.read_text("utf-8"))
        except Exception:
            meta = None
    has_custom = custom_icon_path(state_dir).is_file()
    return {
        "ready": tc["ready"],
        "missing": tc["missing"],
        "template_dir": str(TEMPLATE_DIR),
        "template_files": template_files(),
        "ios_template": str(BASE_DIR / "mobile-template" / "ios" / "HermesMeshApp.swift"),
        "apk": meta,
        "has_custom_icon": has_custom,
        "icon_url": f"/api/mesh18/app-builder/icon?t={int(custom_icon_path(state_dir).stat().st_mtime)}" if has_custom else "/icon-192.png",
        "download_url": "/api/mesh18/app-builder/download" if meta else "",
    }


def build_personal_apk(state_dir, web_dir, host_origin, start_url="", app_name="Hermes Mesh", version_name="1.9.0"):
    tc = find_toolchain()
    if not tc["ready"]:
        raise RuntimeError("Missing Android build tools on this host: " + ", ".join(tc["missing"]))
    if not TEMPLATE_DIR.is_dir():
        raise RuntimeError("Android template directory is missing.")

    origin = str(host_origin or "").strip().rstrip("/")
    if not origin.startswith(("https://", "http://")):
        raise ValueError("Host origin must start with https:// or http://.")
    clean_name = APP_NAME_RE.sub("", str(app_name or "Hermes Mesh")).strip()[:28] or "Hermes Mesh"
    pkg = DEFAULT_PKG
    vcode = str(int(time.time()) % 1000000000)
    t0 = time.time()

    out_dir = Path(state_dir) / "app-builder"
    out_dir.mkdir(parents=True, exist_ok=True)
    ks, pw = _ensure_keystore(out_dir, tc["keytool"])

    with tempfile.TemporaryDirectory(prefix="hermes-apk-build-") as td:
        work = Path(td)
        res_dir = work / "res"
        src_dir = work / "src" / Path(*pkg.split("."))
        gen_dir = work / "gen"
        obj_dir = work / "obj"
        assets_dir = work / "assets"
        flat_dir = work / "flat"
        for d in (res_dir / "mipmap-xxxhdpi", src_dir, gen_dir, obj_dir, assets_dir, flat_dir):
            d.mkdir(parents=True, exist_ok=True)

        icon_bg = _prepare_icons(state_dir, web_dir, res_dir)

        # Copy XML resources with placeholders replaced
        for src_res in (TEMPLATE_DIR / "res").rglob("*.xml"):
            rel = src_res.relative_to(TEMPLATE_DIR / "res")
            dst = res_dir / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            txt = src_res.read_text("utf-8").replace("__APP_NAME__", clean_name).replace("__ICON_BG__", icon_bg)
            dst.write_text(txt, "utf-8")

        manifest = (TEMPLATE_DIR / "AndroidManifest.xml").read_text("utf-8")
        allow_cleartext = "true" if origin.lower().startswith("http://") else "false"
        manifest = (
            manifest.replace("__PACKAGE_NAME__", pkg)
            .replace("__VERSION_CODE__", vcode)
            .replace("__VERSION_NAME__", str(version_name))
            .replace("__ALLOW_CLEARTEXT__", allow_cleartext)
        )
        manifest_path = work / "AndroidManifest.xml"
        manifest_path.write_text(manifest, "utf-8")

        for jf in (TEMPLATE_DIR / "src").glob("*.java"):
            txt = jf.read_text("utf-8").replace("__PACKAGE_NAME__", pkg)
            (src_dir / jf.name).write_text(txt, "utf-8")

        cfg = {
            "origin": origin,
            "start_url": start_url or (origin + "/hermes-mesh/app"),
            "app_name": clean_name,
            "built_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        }
        (assets_dir / "mesh_config.json").write_text(json.dumps(cfg, indent=2) + "\n", "utf-8")

        # 1. Compile resources with aapt2
        compiled = []
        for rf in sorted(res_dir.rglob("*")):
            if rf.is_file():
                _run([tc["aapt2"], "compile", "-o", str(flat_dir), str(rf)])
        compiled = sorted(str(p) for p in flat_dir.glob("*.flat"))

        # 2. Link resources + manifest + assets -> unaligned APK & R.java
        unaligned_apk = work / "unaligned.apk"
        _run([
            tc["aapt2"], "link",
            "-o", str(unaligned_apk),
            "-I", tc["android_jar"],
            "--manifest", str(manifest_path),
            "-A", str(assets_dir),
            "--java", str(gen_dir),
            *compiled,
        ])

        # 3. Compile Java sources -> .class
        java_files = sorted(str(p) for p in list(src_dir.glob("*.java")) + list(gen_dir.rglob("*.java")))
        _run([
            tc["javac"],
            "-source", "11", "-target", "11",
            "-classpath", tc["android_jar"],
            "-d", str(obj_dir),
            *java_files,
        ])

        # 4. Dex with d8 -> classes.dex
        class_files = sorted(str(p) for p in obj_dir.rglob("*.class"))
        _run([tc["d8"], "--min-api", "29", "--lib", tc["android_jar"], "--output", str(work), *class_files])

        # 5. Add classes.dex into APK
        with zipfile.ZipFile(unaligned_apk, "a", compression=zipfile.ZIP_DEFLATED) as zf:
            zf.write(work / "classes.dex", "classes.dex")

        # 6. Align & sign with local per-host keystore
        aligned_apk = work / "aligned.apk"
        _run([tc["zipalign"], "-f", "-p", "4", str(unaligned_apk), str(aligned_apk)])
        final_apk = out_dir / "hermes-mesh-personal.apk"
        _run([
            tc["apksigner"], "sign",
            "--ks", str(ks),
            "--ks-pass", f"pass:{pw}",
            "--key-pass", f"pass:{pw}",
            "--ks-key-alias", "hermes-mesh",
            "--out", str(final_apk),
            str(aligned_apk),
        ])
        _run([tc["apksigner"], "verify", str(final_apk)])

    raw = final_apk.read_bytes()
    meta = {
        "file": final_apk.name,
        "app_name": clean_name,
        "package": pkg,
        "version": str(version_name),
        "origin": origin,
        "size": len(raw),
        "sha256": hashlib.sha256(raw).hexdigest(),
        "build_ms": int((time.time() - t0) * 1000),
        "built_at": dt.datetime.now(dt.timezone.utc).isoformat(),
    }
    (out_dir / "latest.json").write_text(json.dumps(meta, indent=2) + "\n", "utf-8")
    return meta

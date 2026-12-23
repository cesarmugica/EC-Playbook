"""EC-Playbook — pizarra para explicar jugadas de futbol americano sobre video.

Servidor local (solo 127.0.0.1) con la ventana de la app. Lo pesado lo hace FFmpeg:
- importar videos (si la ventana no puede reproducir un formato, se hace una copia compatible),
- convertir la voz grabada,
- exportar el video final listo para YouTube (base con tramos/congelados/cámara lenta/zoom
  + capa de dibujos que manda la ventana + voz y sonidos).
"""

from __future__ import annotations

import argparse
import contextlib
import hashlib
import ipaddress
import json
import mimetypes
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import uuid
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

APP_NAME = "EC-Playbook"
APP_VERSION = "1.2.1"

try:  # lo genera windows/build.ps1
    from ecplaybook_build import BUILD_DATE  # type: ignore[import-not-found]
except ImportError:
    BUILD_DATE = ""

ROOT = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))
EXE_DIR = Path(sys.executable).resolve().parent if getattr(sys, "frozen", False) else ROOT
WEB_ROOT = ROOT / "web"
DEFAULT_PORT = 8799  # EC-Cam 8790 · EC-Tube 8791 · EC-Voice 8793 · EC-Tok 8795 · 8797
LOCAL_HOSTS = {"127.0.0.1", "localhost", "[::1]", "::1"}
IS_WINDOWS = os.name == "nt"
EXE = ".exe" if IS_WINDOWS else ""
W, H = 1920, 1080


def app_home() -> Path:
    override = os.environ.get("ECPLAYBOOK_HOME")
    if override:
        return Path(override)
    if IS_WINDOWS:
        base = os.environ.get("LOCALAPPDATA") or os.environ.get("APPDATA")
        return (Path(base) if base else Path.home() / "AppData" / "Local") / APP_NAME
    return Path.home() / ".local" / "state" / "ecplaybook"


HOME = app_home()
OUT_ROOT = Path(os.environ.get("ECPLAYBOOK_OUT") or Path.home() / APP_NAME)
PROJECTS = OUT_ROOT / "Proyectos"
VIDEOS = OUT_ROOT / "Videos"
PROXIES = HOME / "copias-compatibles"
WORK = HOME / "exportando"


def _setup_logging() -> None:
    if sys.stdout is not None and not getattr(sys, "frozen", False):
        return
    log_dir = HOME / "logs"
    log_dir.mkdir(parents=True, exist_ok=True)
    log_path = log_dir / "ecplaybook.log"
    with contextlib.suppress(OSError):
        if log_path.exists() and log_path.stat().st_size > 2 * 1024 * 1024:
            log_path.replace(log_dir / "ecplaybook.old.log")
    stream = open(log_path, "a", encoding="utf-8", buffering=1)  # noqa: SIM115
    sys.stdout = sys.stderr = stream


def _no_window_flags() -> int:
    return getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000) if IS_WINDOWS else 0


_setup_logging()


def log(message: str) -> None:
    print(time.strftime("%Y-%m-%d %H:%M:%S"), message, flush=True)


def _bundled(name: str) -> Path | None:
    for candidate in (EXE_DIR / "bin" / name, EXE_DIR / name, ROOT / "bin" / name, ROOT / name):
        if candidate.is_file():
            return candidate
    return None


def _tool(name: str) -> str | None:
    found = _bundled(name + EXE)
    return str(found) if found else shutil.which(name)


FFMPEG = os.environ.get("ECPLAYBOOK_FFMPEG") or _tool("ffmpeg")
FFPROBE = os.environ.get("ECPLAYBOOK_FFPROBE") or _tool("ffprobe")


def run(args: list[str], timeout: float = 600) -> subprocess.CompletedProcess:
    return subprocess.run(args, capture_output=True, text=True, encoding="utf-8", errors="replace",
                          timeout=timeout, creationflags=_no_window_flags())


# ---------------------------------------------------------------------------
# Configuración
# ---------------------------------------------------------------------------
CONFIG_PATH = HOME / "config.json"
CONFIG_LOCK = threading.Lock()


def load_config() -> dict:
    with contextlib.suppress(OSError, ValueError):
        data = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            return data
    return {}


def save_config() -> None:
    with CONFIG_LOCK, contextlib.suppress(OSError):
        HOME.mkdir(parents=True, exist_ok=True)
        CONFIG_PATH.write_text(json.dumps(CONFIG, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


CONFIG = load_config()


# ---------------------------------------------------------------------------
# Archivos que se pueden servir (solo los que el usuario eligió o que la app hizo)
# ---------------------------------------------------------------------------
VIDEO_EXTS = {".mp4", ".m4v", ".mov", ".mkv", ".webm", ".avi", ".wmv", ".mts", ".m2ts", ".ts", ".mpg", ".mpeg", ".flv", ".3gp"}
AUDIO_EXTS = {".mp3", ".m4a", ".aac", ".wav", ".ogg", ".opus", ".flac", ".wma"}
MEDIA_TYPES = {".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm",
               ".mkv": "video/x-matroska", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac",
               ".wav": "audio/wav", ".ogg": "audio/ogg", ".opus": "audio/ogg", ".flac": "audio/flac",
               ".png": "image/png", ".jpg": "image/jpeg"}


class MediaRegistry:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.by_token: dict[str, Path] = {}

    def token(self, path: Path) -> str:
        path = Path(path).resolve()
        tok = hashlib.sha1(str(path).lower().encode("utf-8")).hexdigest()[:20] + path.suffix.lower()
        with self.lock:
            self.by_token[tok] = path
        return tok

    def path(self, token: str) -> Path | None:
        with self.lock:
            return self.by_token.get(token)


MEDIA = MediaRegistry()


# ---------------------------------------------------------------------------
# Videos: revisar qué son y, si hace falta, hacer una copia que la ventana sí pueda reproducir
# ---------------------------------------------------------------------------
def probe(path: Path) -> dict:
    if not FFPROBE:
        raise RuntimeError("No se encontró FFmpeg.")
    res = run([FFPROBE, "-v", "error", "-show_entries",
               "format=duration:stream=index,codec_type,codec_name,width,height,avg_frame_rate,r_frame_rate,pix_fmt:stream_tags=rotate:stream_side_data=rotation",
               "-of", "json", str(path)], timeout=60)
    try:
        data = json.loads(res.stdout or "{}")
    except ValueError:
        data = {}
    streams = data.get("streams") or []
    video = next((s for s in streams if s.get("codec_type") == "video" and s.get("width")), None)
    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)
    try:
        duration = float((data.get("format") or {}).get("duration") or 0)
    except ValueError:
        duration = 0.0
    if not video or duration <= 0:
        raise RuntimeError("Ese archivo no parece un video (o está dañado).")

    def rate(text: str) -> float:
        with contextlib.suppress(ValueError, ZeroDivisionError):
            a, b = (text or "0/1").split("/")
            return float(a) / float(b)
        return 0.0

    fps = rate(video.get("avg_frame_rate")) or rate(video.get("r_frame_rate")) or 30.0
    rotation = 0
    with contextlib.suppress(ValueError, TypeError):
        rotation = int(float((video.get("tags") or {}).get("rotate") or 0))
        for side in video.get("side_data_list") or []:
            if "rotation" in side:
                rotation = int(float(side["rotation"]))
    w, h = int(video["width"]), int(video["height"])
    if abs(rotation) % 180 == 90:
        w, h = h, w
    playable = (path.suffix.lower() in (".mp4", ".m4v", ".webm", ".mov")
                and video.get("codec_name") in ("h264", "vp8", "vp9", "av1")
                and (video.get("pix_fmt") or "yuv420p") in ("yuv420p", "yuvj420p")
                and (not audio or audio.get("codec_name") in ("aac", "mp3", "opus", "vorbis")))
    return {"duration": round(duration, 3), "w": w, "h": h, "fps": round(min(max(fps, 1.0), 120.0), 3),
            "audio": bool(audio), "playable": playable}


def proxy_for(path: Path) -> Path:
    st = path.stat()
    key = hashlib.sha1(f"{str(path).lower()}|{st.st_size}|{int(st.st_mtime)}".encode()).hexdigest()[:16]
    return PROXIES / f"{key}.mp4"


class Jobs:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.items: dict[str, dict] = {}

    def new(self, kind: str, **extra) -> dict:
        job = {"id": uuid.uuid4().hex[:12], "kind": kind, "status": "running", "progress": 0.0, "message": "", "error": "", **extra}
        with self.lock:
            self.items[job["id"]] = job
        return job

    def get(self, job_id: str) -> dict | None:
        with self.lock:
            return self.items.get(job_id)

    def running(self) -> bool:
        with self.lock:
            return any(j["status"] == "running" for j in self.items.values())


JOBS = Jobs()


def _ffmpeg_progress(args: list[str], total: float, job: dict, lo: float, hi: float, cancel=lambda: False) -> None:
    """Corre FFmpeg leyendo su avance (-progress) para la barra."""
    proc = subprocess.Popen([FFMPEG, "-hide_banner", "-nostdin", "-y", "-progress", "pipe:1", "-nostats", *args],
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8",
                            errors="replace", creationflags=_no_window_flags())
    err: list[str] = []
    t = threading.Thread(target=lambda: err.extend(proc.stderr), daemon=True)
    t.start()
    for line in proc.stdout:
        if line.startswith("out_time_us=") or line.startswith("out_time_ms="):
            with contextlib.suppress(ValueError):
                sec = int(line.split("=", 1)[1]) / 1e6
                job["progress"] = round(lo + (hi - lo) * min(1.0, sec / max(total, 0.01)), 4)
        if cancel():
            proc.kill()
            break
    proc.wait()
    t.join(2)
    if cancel():
        raise RuntimeError("Cancelado.")
    if proc.returncode != 0:
        tail = "".join(err[-12:])
        log("FFmpeg falló: " + tail)
        raise RuntimeError("FFmpeg no pudo terminar: " + (tail.strip().splitlines() or ["(sin detalle)"])[-1][:300])


def import_video(path: Path) -> dict:
    info = probe(path)
    clip = {"path": str(path), "name": path.stem, **info}
    if info["playable"]:
        clip["token"] = MEDIA.token(path)
        return {"clip": clip}
    proxy = proxy_for(path)
    if proxy.is_file():
        clip["token"] = MEDIA.token(proxy)
        return {"clip": clip}
    job = JOBS.new("proxy", clip=clip)
    threading.Thread(target=_make_proxy, args=(path, proxy, job), daemon=True).start()
    return {"job": job["id"], "clip": clip}


def _make_proxy(path: Path, proxy: Path, job: dict) -> None:
    try:
        PROXIES.mkdir(parents=True, exist_ok=True)
        tmp = proxy.with_suffix(".part.mp4")
        job["message"] = "Preparando el video para verlo aquí (solo la primera vez)…"
        _ffmpeg_progress(["-i", str(path), "-map", "0:v:0", "-map", "0:a:0?", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
                          "-pix_fmt", "yuv420p", "-vf", "scale='min(1920,iw)':-2", "-c:a", "aac", "-b:a", "192k", "-ac", "2",
                          "-movflags", "+faststart", str(tmp)], job["clip"]["duration"], job, 0, 1)
        tmp.replace(proxy)
        job["clip"]["token"] = MEDIA.token(proxy)
        job["status"], job["progress"] = "done", 1.0
    except Exception as exc:  # noqa: BLE001
        job["status"], job["error"] = "error", str(exc)
        log(f"Copia compatible de {path}: {exc}")


# ---------------------------------------------------------------------------
# Proyectos: ~/EC-Playbook/Proyectos/<id>/proyecto.json (+ las grabaciones de voz)
# ---------------------------------------------------------------------------
PROJECT_LOCK = threading.Lock()
SAFE_ID = re.compile(r"^[a-z0-9]{6,32}$")


def project_dir(pid: str) -> Path:
    if not SAFE_ID.match(pid or ""):
        raise ValueError("Proyecto inválido.")
    return PROJECTS / pid


def project_load(pid: str) -> dict:
    data = json.loads((project_dir(pid) / "proyecto.json").read_text(encoding="utf-8"))
    for seg in data.get("seq") or []:  # los videos pueden haberse movido: se avisa en la ventana
        src = Path(seg.get("path") or "")
        seg["missing"] = not src.is_file()
        if not seg["missing"]:
            proxy = proxy_for(src)
            seg["token"] = MEDIA.token(src) if seg.get("playable") or not proxy.is_file() else MEDIA.token(proxy)
            if not seg.get("playable") and not proxy.is_file():
                seg["needs_proxy"] = True
    for a in data.get("audio") or []:
        if a.get("kind") == "voice":
            a["url"] = f"/pfile/{pid}/{a.get('file')}"
    return data


def project_save(data: dict) -> dict:
    pid = str(data.get("id") or "")
    folder = project_dir(pid)
    if not folder.is_dir():
        raise ValueError("Ese proyecto ya no existe.")
    clean = json.loads(json.dumps(data))
    for seg in clean.get("seq") or []:
        for k in ("token", "missing", "needs_proxy"):
            seg.pop(k, None)
    for a in clean.get("audio") or []:
        a.pop("url", None)
    clean["updated"] = time.time()
    raw = json.dumps(clean, ensure_ascii=False)
    if len(raw) > 20 * 1024 * 1024:
        raise ValueError("El proyecto es demasiado grande.")
    with PROJECT_LOCK:
        path = folder / "proyecto.json"
        if path.is_file():  # una copia de la versión anterior, por si algo sale mal
            with contextlib.suppress(OSError):
                shutil.copy2(path, folder / "proyecto.anterior.json")
        tmp = folder / "proyecto.json.tmp"
        tmp.write_text(raw, encoding="utf-8")
        tmp.replace(path)
    return {"updated": clean["updated"]}


def project_new(name: str) -> dict:
    pid = uuid.uuid4().hex[:12]
    folder = PROJECTS / pid
    folder.mkdir(parents=True, exist_ok=True)
    name = (name or "").strip()[:80] or time.strftime("Jugada %d-%m-%Y %H.%M")
    data = {"id": pid, "name": name, "created": time.time(), "updated": time.time(), "fps": 30,
            "seq": [], "marks": [], "audio": []}
    (folder / "proyecto.json").write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    return data


def projects_list() -> list[dict]:
    out = []
    if PROJECTS.is_dir():
        for folder in PROJECTS.iterdir():
            with contextlib.suppress(OSError, ValueError, KeyError):
                data = json.loads((folder / "proyecto.json").read_text(encoding="utf-8"))
                dur = 0.0
                for seg in data.get("seq") or []:
                    dur += seg_duration(seg)
                out.append({"id": data["id"], "name": data.get("name") or "", "updated": data.get("updated") or 0,
                            "duration": round(dur, 2), "clips": len(data.get("seq") or []), "marks": len(data.get("marks") or [])})
    out.sort(key=lambda p: -p["updated"])
    return out


def project_delete(pid: str) -> None:
    """Borra el proyecto (dibujos, tiempos y voces grabadas). Los videos originales y los ya exportados NO se tocan."""
    folder = project_dir(pid)
    if folder.is_dir():
        shutil.rmtree(folder)


# ---------------------------------------------------------------------------
# Formaciones: el banco (web/formaciones.json) + las tuyas (~/EC-Playbook/Formaciones/mis-formaciones.json)
# ---------------------------------------------------------------------------
MY_FORMATIONS = OUT_ROOT / "Formaciones" / "mis-formaciones.json"
FORM_LOCK = threading.Lock()


def _clean_players(players: list) -> list:
    out = []
    for p in (players or [])[:30]:
        with contextlib.suppress(ValueError, TypeError, IndexError):
            out.append([str(p[0])[:4], round(max(-60.0, min(60.0, float(p[1]))), 1), round(max(-30.0, min(30.0, float(p[2]))), 1),
                        "d" if p[3] == "d" else "o"])
    if not out:
        raise ValueError("La formación no tiene jugadores.")
    return out


def formations() -> dict:
    bank = json.loads((WEB_ROOT / "formaciones.json").read_text(encoding="utf-8"))
    mine = []
    with contextlib.suppress(OSError, ValueError):
        mine = json.loads(MY_FORMATIONS.read_text(encoding="utf-8"))
    return {"bank": bank, "mine": mine if isinstance(mine, list) else []}


def formation_save(data: dict) -> dict:
    name = str(data.get("name") or "").strip()[:60]
    if not name:
        raise ValueError("Ponle nombre a la formación.")
    item = {"id": str(data.get("id") or "") or "m-" + uuid.uuid4().hex[:10], "group": "Mis formaciones", "name": name,
            "side": "d" if data.get("side") == "d" else "o", "players": _clean_players(data.get("players")), "saved": time.time()}
    with FORM_LOCK:
        mine = formations()["mine"]
        mine = [f for f in mine if f.get("id") != item["id"]] + [item]
        MY_FORMATIONS.parent.mkdir(parents=True, exist_ok=True)
        if MY_FORMATIONS.is_file():
            shutil.copy2(MY_FORMATIONS, MY_FORMATIONS.with_suffix(".anterior.json"))
        MY_FORMATIONS.write_text(json.dumps(mine, ensure_ascii=False, indent=1), encoding="utf-8")
    return item


def formation_delete(fid: str) -> None:
    """Borra solo una de TUS formaciones (las del banco no se pueden borrar)."""
    with FORM_LOCK:
        mine = formations()["mine"]
        if MY_FORMATIONS.is_file():
            shutil.copy2(MY_FORMATIONS, MY_FORMATIONS.with_suffix(".anterior.json"))
        MY_FORMATIONS.write_text(json.dumps([f for f in mine if f.get("id") != fid], ensure_ascii=False, indent=1), encoding="utf-8")


# ---------------------------------------------------------------------------
# 🎬 Biblioteca del canal: tus intros, outros y cortinillas (solo se guarda la ruta; tus archivos no se tocan)
# ---------------------------------------------------------------------------
LIBRARY = OUT_ROOT / "Canal" / "biblioteca.json"
LIB_LOCK = threading.Lock()
LIB_KINDS = ("intro", "outro", "transicion", "otro")


def library_items() -> list[dict]:
    items = []
    with contextlib.suppress(OSError, ValueError):
        items = json.loads(LIBRARY.read_text(encoding="utf-8"))
    out = []
    for it in items if isinstance(items, list) else []:
        src = Path(it.get("path") or "")
        it = dict(it)
        it["missing"] = not src.is_file()
        if not it["missing"]:
            proxy = proxy_for(src)
            it["token"] = MEDIA.token(src if it.get("playable") or not proxy.is_file() else proxy)
            it["needs_proxy"] = not it.get("playable") and not proxy.is_file()
        out.append(it)
    return out


def _library_write(items: list[dict]) -> None:
    clean = [{k: v for k, v in it.items() if k not in ("token", "missing", "needs_proxy")} for it in items]
    LIBRARY.parent.mkdir(parents=True, exist_ok=True)
    if LIBRARY.is_file():
        shutil.copy2(LIBRARY, LIBRARY.with_suffix(".anterior.json"))
    LIBRARY.write_text(json.dumps(clean, ensure_ascii=False, indent=1), encoding="utf-8")


def library_add(clips: list[dict], kind: str) -> list[dict]:
    with LIB_LOCK:
        items = library_items()
        for c in clips:
            items.append({"id": uuid.uuid4().hex[:10], "name": c["name"][:60], "kind": kind if kind in LIB_KINDS else "otro",
                          "path": c["path"], "duration": c["duration"], "w": c["w"], "h": c["h"], "fps": c["fps"],
                          "audio": c["audio"], "playable": c["playable"]})
        _library_write(items)
    return library_items()


def library_update(item_id: str, name: str | None, kind: str | None, remove: bool = False) -> list[dict]:
    """Cambia nombre/tipo o la QUITA de la biblioteca (el archivo de video no se borra)."""
    with LIB_LOCK:
        items = library_items()
        if remove:
            items = [it for it in items if it.get("id") != item_id]
        for it in items:
            if it.get("id") == item_id:
                if name:
                    it["name"] = name.strip()[:60]
                if kind in LIB_KINDS:
                    it["kind"] = kind
        _library_write(items)
    return library_items()


def safe_name(text: str) -> str:
    text = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", text or "").strip(" .")
    return text[:90] or "Jugada"


# ---------------------------------------------------------------------------
# Voz grabada con el micrófono (llega como webm/opus) → .m4a
# ---------------------------------------------------------------------------
def voice_save(pid: str, data: bytes) -> dict:
    folder = project_dir(pid)
    if not folder.is_dir():
        raise ValueError("Ese proyecto ya no existe.")
    stamp = time.strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:4]
    raw = folder / f"voz-{stamp}.webm"
    raw.write_bytes(data)
    out = folder / f"voz-{stamp}.m4a"
    res = run([FFMPEG, "-hide_banner", "-nostdin", "-y", "-i", str(raw), "-vn", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "1", str(out)], 300)
    if res.returncode != 0 or not out.is_file():
        raise RuntimeError("No se pudo guardar la grabación de voz.")
    with contextlib.suppress(OSError):
        raw.unlink()
    dur = 0.0
    with contextlib.suppress(Exception):
        dur = float(json.loads(run([FFPROBE, "-v", "error", "-show_entries", "format=duration", "-of", "json", str(out)], 60).stdout)["format"]["duration"])
    return {"file": out.name, "url": f"/pfile/{pid}/{out.name}", "duration": round(dur, 3)}


# ---------------------------------------------------------------------------
# Exportar (listo para YouTube)
# ---------------------------------------------------------------------------
def seg_duration(seg: dict) -> float:
    if seg.get("type") == "hold":
        return max(0.1, float(seg.get("dur") or 0))
    return max(0.04, (float(seg.get("out") or 0) - float(seg.get("in") or 0)) / max(0.1, float(seg.get("speed") or 1)))


LAYOUTS = {  # igual que board.js: dónde va el video en el cuadro de 1920×1080 (la pizarra la dibuja la ventana)
    "video": (0, 0, 1920, 1080), "lr": (0, 270, 960, 540), "rl": (960, 270, 960, 540),
    "tb": (480, 0, 960, 540), "bt": (480, 540, 960, 540), "board": None,
}


def _place(seg: dict, fps: float) -> str:
    """Ajustar el video a su lado de la pantalla, acercar (zoom) y ponerlo en el cuadro completo."""
    rect = LAYOUTS.get(seg.get("layout") or "video", LAYOUTS["video"])
    if rect is None:  # «Solo pizarra»: el video no se ve
        return f"scale={W}:{H},setsar=1,fps={fps:g},drawbox=c=black:t=fill"
    rx, ry, rw, rh = rect
    chain = (f"scale={rw}:{rh}:force_original_aspect_ratio=decrease:flags=bicubic,pad={rw}:{rh}:(ow-iw)/2:(oh-ih)/2:black,"
             f"setsar=1,fps={fps:g}")
    z = seg.get("zoom")
    s = min(4.0, max(1.0, float((z or {}).get("s") or 1)))
    if z and s > 1.001:  # misma cuenta que la vista previa
        cw, ch = rw / s, rh / s
        x = min(max(float(z.get("cx", 0.5)) * rw - cw / 2, 0), rw - cw)
        y = min(max(float(z.get("cy", 0.5)) * rh - ch / 2, 0), rh - ch)
        chain += f",crop={cw:.2f}:{ch:.2f}:{x:.2f}:{y:.2f},scale={rw}:{rh}:flags=bicubic"
    if (rw, rh) != (W, H):
        chain += f",pad={W}:{H}:{rx}:{ry}:black"
    return chain


def _atempo(speed: float) -> str:
    parts, s = [], speed
    while s < 0.5:
        parts.append("atempo=0.5")
        s /= 0.5
    while s > 2.0:
        parts.append("atempo=2.0")
        s /= 2.0
    parts.append(f"atempo={s:.5f}")
    return ",".join(parts)


def build_export_args(project: dict, overlay_list: Path | None, out: Path, fps: float) -> tuple[list[str], float]:
    """Una sola pasada de FFmpeg: tramos → video base, capa de dibujos encima, voz y sonidos mezclados."""
    args: list[str] = []
    chains: list[str] = []
    concat_in = ""
    total = 0.0
    seq = [s for s in project.get("seq") or [] if Path(s.get("path") or "").is_file()]
    if not seq:
        raise RuntimeError("No hay videos en la línea de tiempo (o ya no están en su carpeta).")
    n = 0

    def trans(seg: dict | None) -> tuple[str, float]:
        t = (seg or {}).get("tin") or {}
        if t.get("type") not in ("black", "white"):
            return "", 0.0
        return t["type"], max(0.1, min(3.0, float(t.get("dur") or 0.6)))

    for i, seg in enumerate(seq):
        dur = seg_duration(seg)
        t_in, d_in = trans(seg) if i > 0 else ("", 0.0)
        t_out, d_out = trans(seq[i + 1]) if i + 1 < len(seq) else ("", 0.0)
        h_in, h_out = min(d_in / 2, dur / 2), min(d_out / 2, dur / 2)
        vfade = ""  # la imagen del fundido va en la capa de dibujos (ver app.js transAt): así cubre todo
        afade = (f",afade=t=in:st=0:d={h_in:.3f}" if h_in else "") + (f",afade=t=out:st={dur - h_out:.3f}:d={h_out:.3f}" if h_out else "")
        total += dur
        src = seg["path"]
        has_audio = bool(seg.get("audio", True))
        vol = float(seg.get("vol", 1) if seg.get("vol") is not None else 1)
        if seg.get("type") == "hold":
            at = max(0.0, float(seg.get("at") or 0))
            args += ["-ss", f"{at:.3f}", "-t", "1", "-i", src]
            chains.append(f"[{n}:v:0]{_place(seg, fps)},trim=end_frame=1,setpts=PTS-STARTPTS,"
                          f"tpad=stop_mode=clone:stop_duration={dur:.3f},trim=duration={dur:.3f},format=yuv420p{vfade}[v{i}]")
            chains.append(f"anullsrc=r=48000:cl=stereo,atrim=duration={dur:.3f}[a{i}]")
        else:
            a, b = float(seg.get("in") or 0), float(seg.get("out") or 0)
            speed = max(0.1, float(seg.get("speed") or 1))
            args += ["-ss", f"{a:.3f}", "-t", f"{b - a + 0.25:.3f}", "-i", src]
            chains.append(f"[{n}:v:0]trim=end={b - a:.3f},setpts=(PTS-STARTPTS)/{speed:.5f},{_place(seg, fps)},"
                          f"trim=duration={dur:.3f},format=yuv420p{vfade}[v{i}]")
            # el sonido del video: en cámara lenta se apaga (sonaría arrastrado), salvo que se pida
            if has_audio and seg.get("srcAudio") and vol > 0 and (abs(speed - 1) < 0.01 or seg.get("slowAudio")):
                tempo = "" if abs(speed - 1) < 0.01 else "," + _atempo(speed)
                chains.append(f"[{n}:a:0]atrim=end={b - a:.3f},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo"
                              f"{tempo},volume={vol:.3f},apad,atrim=duration={dur:.3f}{afade}[a{i}]")
            else:
                chains.append(f"anullsrc=r=48000:cl=stereo,atrim=duration={dur:.3f}[a{i}]")
        concat_in += f"[v{i}][a{i}]"
        n += 1
    chains.append(f"{concat_in}concat=n={len(seq)}:v=1:a=1[bv][ba]")
    vout = "[bv]"
    if overlay_list:
        args += ["-f", "concat", "-safe", "0", "-i", str(overlay_list)]
        chains.append(f"[{n}:v]format=rgba,setpts=PTS-STARTPTS[ov]")
        chains.append(f"[bv][ov]overlay=0:0:eof_action=repeat:format=auto,format=yuv420p[vo]")
        vout = "[vo]"
        n += 1
    mix = ["[ba]"]
    seg_start, acc = {}, 0.0  # los audios se anclan a su tramo: aquí se pasa a tiempo absoluto
    for seg in seq:
        seg_start[seg.get("id")] = acc
        acc += seg_duration(seg)
    for k, item in enumerate(project.get("audio") or []):
        file = None
        if item.get("kind") == "voice":
            file = project_dir(project["id"]) / Path(str(item.get("file") or "")).name
        elif item.get("kind") == "sfx":
            file = WEB_ROOT / "sonidos" / Path(str(item.get("file") or "")).name
        if not file or not file.is_file():
            continue
        if item.get("seg") not in seg_start:
            continue
        at = seg_start[item["seg"]] + max(0.0, float(item.get("at") or 0))
        if at >= total:
            continue
        vol = max(0.0, min(3.0, float(item.get("vol") if item.get("vol") is not None else 1)))
        trim_in = max(0.0, float(item.get("in") or 0))
        length = item.get("len")
        args += ["-i", str(file)]
        cut = f"atrim=start={trim_in:.3f}" + (f":end={trim_in + float(length):.3f}" if length else "")
        chains.append(f"[{n}:a:0]{cut},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,"
                      f"volume={vol:.3f},adelay={int(at * 1000)}:all=1[x{k}]")
        mix.append(f"[x{k}]")
        n += 1
    if len(mix) > 1:
        chains.append(f"{''.join(mix)}amix=inputs={len(mix)}:duration=first:normalize=0:dropout_transition=0,alimiter=limit=0.95[ao]")
        aout = "[ao]"
    else:
        aout = "[ba]"
    gop = max(1, int(round(fps / 2)))
    args += ["-filter_complex", ";".join(chains), "-map", vout, "-map", aout,
             "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-profile:v", "high", "-pix_fmt", "yuv420p",
             "-r", f"{fps:g}", "-g", str(gop), "-bf", "2", "-c:a", "aac", "-b:a", "384k", "-ar", "48000", "-ac", "2",
             "-t", f"{total:.3f}", "-movflags", "+faststart", str(out)]
    return args, total


class Export:
    """La ventana manda la capa de dibujos cuadro por cuadro (solo los cuadros que cambian); aquí se arma el MP4."""

    def __init__(self, project: dict, fps: float, target: Path | None = None) -> None:
        self.job = JOBS.new("export", message="Dibujando la capa de trazos…")
        self.target = target
        self.project = project
        self.fps = fps
        self.dir = WORK / self.job["id"]
        self.dir.mkdir(parents=True, exist_ok=True)
        self.cancelled = False

    def frame(self, n: int, data: bytes) -> None:
        if not data.startswith(b"\x89PNG"):
            raise ValueError("Un cuadro llegó mal.")
        (self.dir / f"f{n:07d}.png").write_bytes(data)

    def end(self, frames: list, frames_total: int) -> None:
        threading.Thread(target=self._run, args=(frames, frames_total), daemon=True).start()

    def _run(self, frames: list, frames_total: int) -> None:
        job = self.job
        try:
            listing = None
            usable = sorted({int(f) for f in frames if (self.dir / f"f{int(f):07d}.png").is_file()})
            if usable:
                lines = ["ffconcat version 1.0"]
                for k, f in enumerate(usable):
                    nxt = usable[k + 1] if k + 1 < len(usable) else max(frames_total, f + 1)
                    lines += [f"file '{(self.dir / f'f{f:07d}.png').as_posix()}'", f"duration {(nxt - f) / self.fps:.6f}"]
                lines.append(f"file '{(self.dir / f'f{usable[-1]:07d}.png').as_posix()}'")
                listing = self.dir / "capa.ffconcat"
                listing.write_text("\n".join(lines) + "\n", encoding="utf-8")
            if self.target:  # el usuario eligió dónde (si ya existía, Windows ya le preguntó si lo reemplaza)
                out = self.target
            else:
                VIDEOS.mkdir(parents=True, exist_ok=True)
                base = safe_name(self.project.get("name") or "Jugada")
                out = VIDEOS / f"{base}.mp4"
                k = 2
                while out.exists():
                    out = VIDEOS / f"{base} ({k}).mp4"
                    k += 1
            tmp = self.dir / "salida.mp4"
            args, total = build_export_args(self.project, listing, tmp, self.fps)
            job["message"] = "Armando el video (FFmpeg)…"
            _ffmpeg_progress(args, total, job, 0.05, 1.0, lambda: self.cancelled)
            out.parent.mkdir(parents=True, exist_ok=True)
            part = out.with_name(out.name + ".guardando")
            shutil.move(str(tmp), str(part))
            os.replace(part, out)
            SAVED_FILES.add(str(out.resolve()))
            job.update(status="done", progress=1.0, file=str(out), name=out.name, folder=str(out.parent), message="")
            log(f"Exportado: {out}")
        except Exception as exc:  # noqa: BLE001
            job.update(status="error", error=str(exc))
            log(f"Exportar: {exc}")
        finally:
            shutil.rmtree(self.dir, ignore_errors=True)


EXPORTS: dict[str, Export] = {}


def clean_work() -> None:
    shutil.rmtree(WORK, ignore_errors=True)


# ---------------------------------------------------------------------------
# Elegir archivos y abrir carpetas (Windows)
# ---------------------------------------------------------------------------
PICK_LOCK = threading.Lock()


def pick_files(kind: str) -> list[str]:
    """Diálogo nativo de Windows (vía PowerShell)."""
    if not IS_WINDOWS:
        env = os.environ.get("ECPLAYBOOK_PICK") or ""  # pruebas: un archivo con las rutas (una por renglón)
        with contextlib.suppress(OSError):
            env = Path(env).read_text(encoding="utf-8") if env and Path(env).is_file() and Path(env).suffix == ".txt" else env
        return [p.strip() for p in env.replace("|", "\n").splitlines() if p.strip()]
    exts = VIDEO_EXTS if kind == "video" else AUDIO_EXTS
    patterns = ";".join("*" + ext for ext in sorted(exts))
    title = "Elige el video (puedes elegir varios)" if kind == "video" else "Elige el audio"
    initial = CONFIG.get("last_folder") or str(Path.home() / "Videos")
    if not Path(initial).is_dir():
        initial = str(Path.home())
    script = (
        "Add-Type -AssemblyName System.Windows.Forms;"
        "$owner = New-Object System.Windows.Forms.Form -Property @{TopMost=$true; ShowInTaskbar=$false; Opacity=0; StartPosition='CenterScreen'}; $owner.Show(); $owner.Activate();"
        "$d = New-Object System.Windows.Forms.OpenFileDialog;"
        f"$d.Title = '{title}';"
        f"$d.Filter = '{'Videos' if kind == 'video' else 'Audio'}|{patterns}|Todos los archivos|*.*';"
        "$d.Multiselect = $true;"
        f"$d.InitialDirectory = '{initial.replace(chr(39), chr(39) * 2)}';"
        "if ($d.ShowDialog($owner) -eq 'OK') { [Console]::OutputEncoding = [Text.Encoding]::UTF8; $d.FileNames }"
    )
    with PICK_LOCK:
        result = run(["powershell", "-NoProfile", "-STA", "-Command", script], 600)
    files = [line.strip() for line in result.stdout.splitlines() if line.strip() and Path(line.strip()).suffix.lower() in exts]
    if files:
        CONFIG["last_folder"] = str(Path(files[0]).parent)
        save_config()
    return files


SAVE_TARGETS: dict[str, Path] = {}  # lo que eligió el usuario en «Guardar como» (la ventana solo maneja la clave)
SAVED_FILES: set[str] = set()       # lo que EC-Playbook guardó (solo eso se puede mostrar en la carpeta)


def pick_save(kind: str, name: str) -> str | None:
    """«Guardar como» de Windows: el usuario elige carpeta y nombre; se recuerda la última carpeta."""
    ext = ".png" if kind == "thumb" else ".mp4"
    base = safe_name(name) + (" - miniatura" if kind == "thumb" else "")
    initial = CONFIG.get("save_folder") or str(VIDEOS)
    if not Path(initial).is_dir():
        initial = str(Path.home() / "Videos") if (Path.home() / "Videos").is_dir() else str(Path.home())
    if not IS_WINDOWS:  # pruebas
        folder = os.environ.get("ECPLAYBOOK_SAVE_DIR")
        chosen = str(Path(folder) / (base + ext)) if folder else None
    else:
        q = chr(39)
        script = (
            "Add-Type -AssemblyName System.Windows.Forms;"
            "$owner = New-Object System.Windows.Forms.Form -Property @{TopMost=$true; ShowInTaskbar=$false; Opacity=0; StartPosition='CenterScreen'}; $owner.Show(); $owner.Activate();"
            "$d = New-Object System.Windows.Forms.SaveFileDialog;"
            f"$d.Title = '{'Guardar la miniatura' if kind == 'thumb' else 'Guardar el video para YouTube'}';"
            f"$d.Filter = '{'Imagen PNG|*.png' if kind == 'thumb' else 'Video MP4|*.mp4'}';"
            f"$d.DefaultExt = '{ext[1:]}'; $d.AddExtension = $true; $d.OverwritePrompt = $true;"
            f"$d.FileName = '{base.replace(q, q * 2)}{ext}';"
            f"$d.InitialDirectory = '{initial.replace(q, q * 2)}';"
            "if ($d.ShowDialog($owner) -eq 'OK') { [Console]::OutputEncoding = [Text.Encoding]::UTF8; $d.FileName }"
        )
        with PICK_LOCK:
            result = run(["powershell", "-NoProfile", "-STA", "-Command", script], 600)
        chosen = result.stdout.strip().splitlines()[-1].strip() if result.stdout.strip() else None
    if not chosen:
        return None
    target = Path(chosen)
    if target.suffix.lower() != ext:
        target = target.with_name(target.name + ext)
    target.parent.mkdir(parents=True, exist_ok=True)
    CONFIG["save_folder"] = str(target.parent)
    save_config()
    key = uuid.uuid4().hex[:16]
    SAVE_TARGETS[key] = target
    return key


def open_in_explorer(path: Path, select: bool = False) -> None:
    if IS_WINDOWS:
        if select and path.is_file():
            subprocess.Popen(["explorer", "/select,", str(path)])
        else:
            os.startfile(str(path if path.is_dir() else path.parent))  # type: ignore[attr-defined]
    else:
        opener = shutil.which("xdg-open")
        if opener:
            subprocess.Popen([opener, str(path if path.is_dir() else path.parent)])


def _app_browser() -> str | None:
    if not IS_WINDOWS:
        return shutil.which("chromium") or shutil.which("google-chrome")
    bases = [os.environ.get(name) for name in ("ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA")]
    for rel in (Path("Microsoft/Edge/Application/msedge.exe"), Path("Google/Chrome/Application/chrome.exe")):
        for base in bases:
            if base and (Path(base) / rel).is_file():
                return str(Path(base) / rel)
    return None


def open_app_window(url: str) -> None:
    browser = _app_browser()
    if browser:
        with contextlib.suppress(OSError):
            subprocess.Popen([browser, f"--app={url}", "--window-size=1400,900"], close_fds=True)
            return
    webbrowser.open(url)


# ---------------------------------------------------------------------------
# Actualizar la app
# ---------------------------------------------------------------------------
from ecplaybook_update import Updater  # noqa: E402

UPDATER = Updater(app=APP_NAME, repo="EC-Playbook", tag_prefix="v", current=APP_VERSION, folder=HOME / "updates", log=log,
                  busy=lambda: "Espera a que termine de exportar el video." if JOBS.running() else "",
                  extra_args=lambda: ["/LANG=es"])  # igual que EC-Tube: el instalador en silencio, en español


# ---------------------------------------------------------------------------
# Servidor HTTP
# ---------------------------------------------------------------------------
LAST_PING = time.time()
IDLE_EXIT_SECONDS = 90
UPLOAD_HEADER = "X-EC-Playbook"


class Handler(BaseHTTPRequestHandler):
    port = DEFAULT_PORT
    server_version = APP_NAME
    sys_version = ""
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt: str, *args) -> None:  # noqa: ANN002
        text = fmt % args
        if any(x in text for x in ("/api/ping", '"GET /media/', "/api/job/", "/api/export/frame", '"GET /sonidos/', '"GET /pfile/')):
            return
        log("HTTP " + text)

    def end_headers(self) -> None:
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _local_request(self) -> bool:
        try:
            if not ipaddress.ip_address(self.client_address[0]).is_loopback:
                return False
        except ValueError:
            return False
        host = urlsplit("//" + (self.headers.get("Host") or "")).hostname or ""
        return host.lower() in LOCAL_HOSTS

    def _same_origin(self, json_body: bool = True, kind: str = "") -> bool:
        if json_body and not self.headers.get("Content-Type", "").lower().startswith("application/json"):
            return False
        if not json_body and self.headers.get(UPLOAD_HEADER) != kind:
            return False
        origin = self.headers.get("Origin")
        if not origin:
            return True
        parts = urlsplit(origin)
        return (parts.hostname or "").lower() in LOCAL_HOSTS and parts.port == self.port

    def send_json(self, data: object, status: int = 200) -> None:
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def send_file(self, path: Path, data: bytes | None = None) -> None:
        data = path.read_bytes() if data is None else data
        ctype = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "application/json"):
            ctype += "; charset=utf-8"
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        if path.suffix == ".html":
            self.send_header("Content-Security-Policy",
                             "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; "
                             "script-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'")
        self.end_headers()
        self.wfile.write(data)

    def send_path(self, source: Path | None) -> None:
        """Con soporte de Range (para adelantar en el reproductor)."""
        if not source or not source.is_file():
            self.send_error(404)
            return
        size = source.stat().st_size
        start, end = 0, size - 1
        match = re.fullmatch(r"bytes=(\d*)-(\d*)", (self.headers.get("Range") or "").strip())
        partial = bool(match and (match.group(1) or match.group(2)))
        if partial:
            if match.group(1):
                start = int(match.group(1))
                if match.group(2):
                    end = min(int(match.group(2)), size - 1)
            else:
                start = max(0, size - int(match.group(2)))
            if start > end:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{size}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
        length = end - start + 1
        self.send_response(206 if partial else 200)
        self.send_header("Content-Type", MEDIA_TYPES.get(source.suffix.lower(), "application/octet-stream"))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(length))
        if partial:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        with contextlib.suppress(ConnectionError, OSError), source.open("rb") as handle:
            handle.seek(start)
            remaining = length
            while remaining > 0:
                chunk = handle.read(min(256 * 1024, remaining))
                if not chunk:
                    break
                self.wfile.write(chunk)
                remaining -= len(chunk)

    def read_json(self) -> dict:
        length = int(self.headers.get("Content-Length") or 0)
        if length > 24 * 1024 * 1024:
            raise ValueError("demasiado grande")
        data = json.loads(self.rfile.read(length) or b"{}")
        if not isinstance(data, dict):
            raise ValueError("JSON inválido")
        return data

    # ---------- GET ----------
    def do_GET(self) -> None:  # noqa: N802
        global LAST_PING
        if not self._local_request():
            self.send_error(403)
            return
        url = urlsplit(self.path)
        path, query = url.path, parse_qs(url.query)
        if path in ("/", "/index.html"):
            self.send_file(WEB_ROOT / "index.html")
        elif path == "/api/info":
            LAST_PING = time.time()
            self.send_json({"version": APP_VERSION, "build_date": BUILD_DATE, "ffmpeg": bool(FFMPEG),
                            "videos": str(VIDEOS), "projects": str(PROJECTS), "settings": CONFIG.get("ui") or {}})
        elif path == "/api/ping":
            LAST_PING = time.time()
            self.send_json({"ok": True})
        elif path == "/api/update":
            UPDATER.check()
            self.send_json(UPDATER.public())
        elif path == "/api/channel":
            self.send_json({"ok": True, "items": library_items()})
        elif path == "/api/formations":
            self.send_json({"ok": True, **formations()})
        elif path == "/api/projects":
            self.send_json({"ok": True, "projects": projects_list()})
        elif path == "/api/project":
            try:
                self.send_json({"ok": True, "project": project_load(query.get("id", [""])[0])})
            except (OSError, ValueError):
                self.send_json({"ok": False, "error": "No se encontró ese proyecto."}, 404)
        elif path.startswith("/api/job/"):
            job = JOBS.get(path.rsplit("/", 1)[-1])
            self.send_json({"ok": True, "job": job} if job else {"ok": False, "error": "No existe ese trabajo."}, 200 if job else 404)
        elif path.startswith("/media/"):
            self.send_path(MEDIA.path(path.rsplit("/", 1)[-1]))
        elif path.startswith("/pfile/"):
            parts = path.split("/")
            try:
                target = project_dir(parts[2]) / Path(unquote(parts[3])).name
                self.send_path(target if target.suffix.lower() in (".m4a", ".png") else None)
            except (ValueError, IndexError):
                self.send_error(404)
        elif path.startswith(("/img/", "/sonidos/")) or path in ("/board.js", "/app.js", "/favicon.ico"):
            target = (WEB_ROOT / unquote(path).lstrip("/")).resolve()
            if WEB_ROOT.resolve() in target.parents and target.is_file():
                if target.suffix.lower() in (".mp3",):
                    self.send_path(target)
                else:
                    self.send_file(target)
            else:
                self.send_error(404)
        else:
            self.send_error(404)

    # ---------- POST ----------
    def do_POST(self) -> None:  # noqa: N802
        url = urlsplit(self.path)
        path, query = url.path, parse_qs(url.query)
        if not self._local_request():
            self.send_json({"ok": False, "error": "Solicitud rechazada."}, 403)
            return
        if path in ("/api/export/frame", "/api/voice/upload", "/api/thumb"):  # cuerpos binarios
            kind = {"/api/export/frame": "frame", "/api/voice/upload": "voice", "/api/thumb": "thumb"}[path]
            if not self._same_origin(json_body=False, kind=kind):
                self.send_json({"ok": False, "error": "Solicitud rechazada."}, 403)
                return
            length = int(self.headers.get("Content-Length") or 0)
            limit = 200 * 1024 * 1024 if kind == "voice" else 16 * 1024 * 1024
            if not 0 < length <= limit:
                self.send_json({"ok": False, "error": "El archivo llegó vacío o es demasiado grande."}, 400)
                return
            body = self.rfile.read(length)
            try:
                if kind == "frame":
                    exp = EXPORTS.get(query.get("id", [""])[0])
                    if not exp:
                        raise ValueError("Esa exportación ya no existe.")
                    exp.frame(int(query.get("n", ["-1"])[0]), body)
                    self.send_json({"ok": True})
                elif kind == "voice":
                    self.send_json({"ok": True, **voice_save(query.get("project", [""])[0], body)})
                else:
                    if not body.startswith(b"\x89PNG"):
                        raise ValueError("La imagen llegó mal.")
                    out = SAVE_TARGETS.pop(query.get("save", [""])[0], None)
                    if not out:
                        raise ValueError("Elige primero dónde guardar la miniatura.")
                    out.write_bytes(body)
                    SAVED_FILES.add(str(out.resolve()))
                    self.send_json({"ok": True, "file": str(out), "name": out.name, "folder": str(out.parent)})
            except (ValueError, RuntimeError, OSError) as exc:
                self.send_json({"ok": False, "error": str(exc)}, 400)
            return
        if not self._same_origin():
            self.send_json({"ok": False, "error": "Solicitud rechazada."}, 403)
            return
        try:
            data = self.read_json()
        except (ValueError, json.JSONDecodeError):
            self.send_json({"ok": False, "error": "Solicitud inválida."}, 400)
            return
        try:
            self._post(path, data)
        except (ValueError, RuntimeError, OSError, subprocess.TimeoutExpired) as exc:
            self.send_json({"ok": False, "error": str(exc)}, 400)

    def _post(self, path: str, data: dict) -> None:
        if path == "/api/project/new":
            self.send_json({"ok": True, "project": project_new(str(data.get("name") or ""))})
        elif path == "/api/project/save":
            self.send_json({"ok": True, **project_save(data.get("project") or {})})
        elif path == "/api/project/delete":
            project_delete(str(data.get("id") or ""))
            self.send_json({"ok": True})
        elif path == "/api/pick":
            kind = "video" if data.get("kind") != "audio" else "audio"
            files = pick_files(kind)
            out = []
            for f in files:
                try:
                    out.append({"ok": True, **import_video(Path(f))})
                except RuntimeError as exc:
                    out.append({"ok": False, "error": f"{Path(f).name}: {exc}"})
            self.send_json({"ok": True, "items": out})
        elif path == "/api/import":  # volver a preparar un video de un proyecto (copia compatible)
            self.send_json({"ok": True, **import_video(Path(str(data.get("path") or "")))})
        elif path == "/api/pick-save":
            kind = "thumb" if data.get("kind") == "thumb" else "video"
            self.send_json({"ok": True, "save": pick_save(kind, str(data.get("name") or "Jugada"))})
        elif path == "/api/export/begin":
            project = data.get("project") or {}
            project_dir(str(project.get("id") or ""))
            fps = 60.0 if float(data.get("fps") or 30) >= 59 else 30.0
            target = SAVE_TARGETS.pop(str(data.get("save") or ""), None)
            exp = Export(project, fps, target)
            EXPORTS[exp.job["id"]] = exp
            self.send_json({"ok": True, "id": exp.job["id"]})
        elif path == "/api/export/end":
            exp = EXPORTS.get(str(data.get("id") or ""))
            if not exp:
                raise ValueError("Esa exportación ya no existe.")
            exp.end(list(data.get("frames") or []), int(data.get("total") or 0))
            self.send_json({"ok": True})
        elif path == "/api/export/cancel":
            exp = EXPORTS.get(str(data.get("id") or ""))
            if exp:
                exp.cancelled = True
                if exp.job["status"] == "running" and not exp.job.get("message", "").startswith("Armando"):
                    exp.job.update(status="error", error="Cancelado.")
                    shutil.rmtree(exp.dir, ignore_errors=True)
            self.send_json({"ok": True})
        elif path == "/api/channel/add":
            files = pick_files("video")
            good, errors, jobs = [], [], []
            for f in files:
                try:
                    r = import_video(Path(f))
                    good.append(r["clip"])
                    if r.get("job"):
                        jobs.append({"job": r["job"], "path": r["clip"]["path"]})
                except RuntimeError as exc:
                    errors.append(f"{Path(f).name}: {exc}")
            items = library_add(good, str(data.get("kind") or "otro")) if good else library_items()
            self.send_json({"ok": True, "items": items, "added": len(good), "errors": errors, "jobs": jobs})
        elif path == "/api/channel/update":
            self.send_json({"ok": True, "items": library_update(str(data.get("id") or ""), data.get("name"), data.get("kind"), bool(data.get("remove")))})
        elif path == "/api/formations/save":
            self.send_json({"ok": True, "formation": formation_save(data)})
        elif path == "/api/formations/delete":
            formation_delete(str(data.get("id") or ""))
            self.send_json({"ok": True})
        elif path == "/api/reveal":
            target = Path(str(data.get("path") or ""))
            if target.is_file() and (str(target.resolve()) in SAVED_FILES or VIDEOS.resolve() in target.resolve().parents):
                open_in_explorer(target, select=True)
            else:
                VIDEOS.mkdir(parents=True, exist_ok=True)
                open_in_explorer(VIDEOS)
            self.send_json({"ok": True})
        elif path == "/api/settings":
            CONFIG["ui"] = {k: v for k, v in (data.get("ui") or {}).items() if isinstance(k, str)}
            save_config()
            self.send_json({"ok": True})
        elif path == "/api/update/check":
            UPDATER.check(force=True)
            self.send_json({"ok": True})
        elif path == "/api/update/install":
            UPDATER.install()
            self.send_json({"ok": True})
        else:
            self.send_json({"ok": False, "error": "No existe."}, 404)


def _idle_watch(server: ThreadingHTTPServer) -> None:
    while True:
        time.sleep(15)
        if time.time() - LAST_PING > IDLE_EXIT_SECONDS and not JOBS.running():
            log(f"Sin ventana abierta: {APP_NAME} se cierra.")
            threading.Thread(target=server.shutdown, daemon=True).start()
            return


class AppServer(ThreadingHTTPServer):
    allow_reuse_address = os.name != "nt"  # en Windows, sin esto no se abren dos copias a la vez

    def handle_error(self, request, client_address) -> None:
        if isinstance(sys.exc_info()[1], (ConnectionAbortedError, ConnectionResetError, BrokenPipeError)):
            return
        super().handle_error(request, client_address)


def _port_answers(port: int) -> bool:
    import urllib.error
    import urllib.request

    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/", timeout=3):  # noqa: S310
            return True
    except urllib.error.HTTPError:
        return True
    except OSError:
        return False


def _open_server(port: int, handler):
    for attempt in range(20):
        try:
            return AppServer(("127.0.0.1", port), handler)
        except OSError:
            if attempt == 0 and _port_answers(port):
                return None
            time.sleep(0.5)
    return None


def _selftest() -> int:
    """Prueba del programa YA compilado (la corre GitHub antes de publicar): arma un video con un tramo,
    un congelado con pizarra, zoom, cámara lenta y un sonido, y revisa que salga el MP4."""
    import tempfile

    out = Path(os.environ["ECPLAYBOOK_SELFTEST"])
    try:
        tmp = Path(tempfile.mkdtemp(prefix="ecpb-"))
        clip = tmp / "prueba.mp4"
        res = run([FFMPEG, "-hide_banner", "-y", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=3", "-f", "lavfi",
                   "-i", "sine=frequency=440:duration=3", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(clip)], 120)
        if res.returncode != 0:
            raise RuntimeError("FFmpeg no pudo hacer el video de prueba: " + res.stderr[-300:])
        info = probe(clip)
        global PROJECTS
        PROJECTS = tmp
        proj = project_new("Prueba")
        base = {"path": str(clip), "srcAudio": True, "srcDur": info["duration"], "vol": 1}
        proj["seq"] = [{**base, "id": "a", "type": "clip", "in": 0, "out": 1.5, "speed": 1},
                       {**base, "id": "b", "type": "hold", "at": 1.5, "dur": 1, "layout": "lr", "zoom": {"s": 1.5, "cx": 0.5, "cy": 0.5}},
                       {**base, "id": "c", "type": "clip", "in": 1.5, "out": 3, "speed": 0.5, "tin": {"type": "black", "dur": 0.6}}]
        proj["audio"] = [{"id": "s", "kind": "sfx", "file": "silbato.mp3", "seg": "b", "at": 0.2, "vol": 1}]
        target = tmp / "salida.mp4"
        job = JOBS.new("selftest")
        args, total = build_export_args(proj, None, target, 30.0)
        _ffmpeg_progress(args, total, job, 0, 1)
        got = probe(target)
        ok = abs(got["duration"] - 5.5) < 0.2 and got["w"] == 1920 and got["h"] == 1080 and got["audio"]
        out.write_text(json.dumps({"ok": ok, "duration": got["duration"], "w": got["w"], "h": got["h"], "audio": got["audio"]}), encoding="utf-8")
        shutil.rmtree(tmp, ignore_errors=True)
        return 0 if ok else 1
    except Exception as exc:  # noqa: BLE001
        import traceback

        out.write_text(json.dumps({"ok": False, "error": str(exc), "trace": traceback.format_exc()}), encoding="utf-8")
        return 1


def main() -> int:
    if os.environ.get("ECPLAYBOOK_SELFTEST"):
        return _selftest()
    parser = argparse.ArgumentParser(description=f"{APP_NAME} {APP_VERSION}")
    parser.add_argument("--port", type=int)
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument("--stay", action="store_true")
    parser.add_argument("--version", action="version", version=f"{APP_NAME} {APP_VERSION} {BUILD_DATE}".strip())
    args = parser.parse_args()
    port = args.port or DEFAULT_PORT
    url = f"http://127.0.0.1:{port}/"
    handler = type("PlaybookHandler", (Handler,), {"port": port})
    server = _open_server(port, handler)
    if server is None:
        if not args.no_browser:
            open_app_window(url)
        return 0
    server.daemon_threads = True
    log(f"{APP_NAME} {APP_VERSION} ({BUILD_DATE or 'desarrollo'}) en {url} · FFmpeg: {FFMPEG or 'NO'}")
    threading.Thread(target=clean_work, daemon=True).start()
    if not args.stay:
        threading.Thread(target=_idle_watch, args=(server,), daemon=True).start()
    if not args.no_browser:
        threading.Timer(0.6, open_app_window, args=(url,)).start()
    threading.Timer(1, UPDATER.check).start()  # buscar actualización en cuanto abre
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

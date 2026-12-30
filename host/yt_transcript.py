#!/usr/bin/env python3
"""Fast, clean YouTube transcript & metadata fetcher for Growth Lab.

Usage:
  python3 yt_transcript.py <youtube_url_or_id> [--max-chars 12000]
"""
import argparse
import json
import re
import subprocess
import sys


def extract_video_id(url_or_id: str) -> str:
    s = (url_or_id or "").strip()
    if re.fullmatch(r"[A-Za-z0-9_-]{11}", s):
        return s
    for pat in (
        r"(?:v=|/shorts/|/embed/|youtu\.be/)([A-Za-z0-9_-]{11})",
    ):
        m = re.search(pat, s)
        if m:
            return m.group(1)
    raise ValueError(f"Could not extract YouTube video ID from: {url_or_id}")


def fetch_transcript(vid: str) -> str:
    try:
        from youtube_transcript_api import YouTubeTranscriptApi
        api = YouTubeTranscriptApi()
        if hasattr(api, "fetch"):
            fetched = api.fetch(vid, languages=["en", "en-US", "en-GB"])
            parts = [getattr(s, "text", "") or (s.get("text", "") if isinstance(s, dict) else "") for s in fetched]
        else:
            fetched = YouTubeTranscriptApi.get_transcript(vid, languages=["en", "en-US", "en-GB"])
            parts = [s.get("text", "") for s in fetched]
        txt = " ".join(p.replace("\n", " ").strip() for p in parts if p)
        txt = re.sub(r"\s+", " ", txt).strip()
        if txt:
            return txt
    except Exception:
        pass
    # Fallback: yt-dlp auto-subtitles
    try:
        import tempfile, pathlib
        with tempfile.TemporaryDirectory() as td:
            cmd = [
                "yt-dlp", "--skip-download", "--write-auto-sub", "--write-sub",
                "--sub-lang", "en", "--sub-format", "vtt",
                "-o", f"{td}/%(id)s.%(ext)s", f"https://www.youtube.com/watch?v={vid}",
            ]
            subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)
            vtts = list(pathlib.Path(td).glob("*.vtt"))
            if vtts:
                raw = vtts[0].read_text(encoding="utf-8", errors="ignore")
                lines = []
                seen = set()
                for ln in raw.splitlines():
                    ln = re.sub(r"<[^>]+>", "", ln).strip()
                    if not ln or ln.startswith(("WEBVTT", "Kind:", "Language:")) or "-->" in ln or ln.isdigit():
                        continue
                    if ln not in seen:
                        seen.add(ln)
                        lines.append(ln)
                return re.sub(r"\s+", " ", " ".join(lines)).strip()
    except Exception:
        pass
    return ""


def fetch_meta(vid: str) -> dict:
    try:
        out = subprocess.check_output(
            ["yt-dlp", "--skip-download", "--dump-single-json", "--no-warnings", f"https://www.youtube.com/watch?v={vid}"],
            stderr=subprocess.DEVNULL,
            timeout=25,
            text=True,
        )
        d = json.loads(out)
        return {
            "id": vid,
            "title": d.get("title") or "",
            "channel": d.get("channel") or d.get("uploader") or "",
            "views": d.get("view_count"),
            "likes": d.get("like_count"),
            "upload_date": d.get("upload_date") or "",
            "duration_sec": d.get("duration"),
            "url": f"https://www.youtube.com/watch?v={vid}",
        }
    except Exception:
        return {"id": vid, "url": f"https://www.youtube.com/watch?v={vid}"}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("video", help="YouTube URL or 11-char video ID")
    ap.add_argument("--max-chars", type=int, default=12000)
    ap.add_argument("--no-meta", action="store_true")
    args = ap.parse_args()
    vid = extract_video_id(args.video)
    meta = {} if args.no_meta else fetch_meta(vid)
    transcript = fetch_transcript(vid)
    if args.max_chars > 0 and len(transcript) > args.max_chars:
        transcript = transcript[:args.max_chars] + "… [truncated]"
    print(json.dumps({"meta": meta, "transcript_chars": len(transcript), "transcript": transcript}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()

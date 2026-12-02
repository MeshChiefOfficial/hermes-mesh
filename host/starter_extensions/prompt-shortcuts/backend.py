"""Starter extension exercising board_hook, scoped storage, read_board, and api_route."""
import time


def register(ctx):
    def on_board_event(event):
        stats = ctx.storage.get("stats", {"completed": 0, "blocked": 0, "total": 0, "last_title": "", "updated": 0})
        state = str(event.get("state") or "")
        stats["total"] = int(stats.get("total", 0)) + 1
        if state == "done":
            stats["completed"] = int(stats.get("completed", 0)) + 1
        elif state in ("blocked", "failed"):
            stats["blocked"] = int(stats.get("blocked", 0)) + 1
        stats["last_title"] = str(event.get("title") or "")[:120]
        stats["updated"] = time.time()
        ctx.storage.set("stats", stats)

    def get_summary(query, body):
        stats = ctx.storage.get("stats", {"completed": 0, "blocked": 0, "total": 0, "last_title": "", "updated": 0})
        recent = ctx.list_board()
        done_now = sum(1 for r in recent if r.get("state") == "done")
        blocked_now = sum(1 for r in recent if r.get("state") in ("blocked", "failed"))
        shortcuts = ctx.settings.get("shortcuts") or []
        return {
            "show_home_widget": bool(ctx.settings.get("show_home_widget", True)),
            "completed": max(int(stats.get("completed", 0)), done_now),
            "blocked": max(int(stats.get("blocked", 0)), blocked_now),
            "tracked_events": int(stats.get("total", 0)),
            "last_title": stats.get("last_title", ""),
            "shortcut_count": len(shortcuts),
            "shortcuts": shortcuts,
        }

    ctx.register_board_hook(on_board_event)
    ctx.register_route("GET", "/summary", get_summary)

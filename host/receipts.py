"""Project-local evidence for replies and files delivered by the public host."""
import hashlib
import asyncio
import json
import os
import tempfile
from pathlib import PurePosixPath
import re
from urllib.parse import parse_qs, quote, unquote, urlsplit

from aiohttp import web
from markdown_it import MarkdownIt

from desk_io import open_file, safe_parts
from reply_media import image_type

MARKDOWN = MarkdownIt("commonmark").enable("table")
STATUS = re.compile(r"(?:did (?:you|it) (?:test|verify|pass|fail|finish|run|complete)|have you (?:tested|verified|finished)|"
                    r"has it (?:passed|failed|finished)|what(?:’s|'s| is) (?:its|the) status)"
                    r"(?: (?:it|that|this|yet|already|the (?:build|version|test)))*[?!. ]*",re.I)
FOLLOWUP = re.compile(r"(?:(?:please|yes)[, ]+)*(?:(?:can|could|would) you )?"
                      r"(?:(?:test|verify|retry|run|build|check|finish|approve) (?:it|this|that|(?:the|that|this) (?:one|build|version|package|test))"
                      r"|go ahead|continue|proceed|try again|resume(?: this task)?|(?:pick up|continue|resume) (?:from )?where we left off)(?: (?:please|for (?:me|us)))?[?!. ]*",re.I)
SWITCH = re.compile(r"(?:(?:can|could) you |please )?(?:test|check|verify) (?:the )?(android|linux)"
                    r"(?: (?:one|build|version|package|app))?(?: instead)?[?!. ]*",re.I)


def revision(row):
    return hashlib.sha256(json.dumps([row[k] for k in ("id","state","phase","reply","activity")],
                                    ensure_ascii=False).encode()).hexdigest()


def handoff(reply):
    """Read the optional final structured result without treating embedded examples as results."""
    match = re.search(r"(?:^|\n)```mesh-result\s*\n([^\n]+)\n```\s*\Z",reply)
    if not match:
        return reply, {}
    try:
        result = json.loads(match[1])
    except ValueError:
        return reply, {}
    if not isinstance(result,dict):
        return reply, {}
    def text(field,limit):
        value = result.get(field,"")
        return value.strip()[:limit] if isinstance(value,str) else ""
    outcomes = []
    items = result.get("outcomes",[])
    for item in items[:12] if isinstance(items,list) else []:
        if not isinstance(item,dict) or item.get("state") not in ("observed","blocked","untested"):
            continue
        if all(isinstance(item.get(k),str) and item[k].strip() for k in ("check","finding")):
            outcomes.append({"check":item["check"].strip()[:180],"state":item["state"],"finding":item["finding"].strip()[:900]})
    summary, blocker, next_step = text("summary",1800), text("blocker",1800), text("next_step",700)
    if not (summary or blocker or outcomes):
        return reply, {}
    lines = [reply[:match.start()].strip(),summary,blocker]
    return "\n\n".join(dict.fromkeys(s for s in lines if s)), {
        "summary":summary,"blocker":blocker,"outcomes":outcomes,"next_step":next_step}


def file_names(text, bot, origin):
    def tokens(items):
        for token in items:
            yield token
            if token.children:
                yield from tokens(token.children)
    names = set()
    for token in tokens(MARKDOWN.parse(text)):
        if token.type not in ("image","link_open"):
            continue
        raw = token.attrGet("src" if token.type=="image" else "href") or ""
        try:
            dest = urlsplit(raw)
            if dest.path==f"/api/bots/{bot}/files" and (not dest.netloc or f"{dest.scheme}://{dest.netloc}"==origin):
                query = parse_qs(dest.query)
                name = query["name"][0] if set(query)=={"name"} and len(query["name"])==1 else ""
            elif not (dest.scheme or dest.netloc or raw.startswith(("/","#","?"))):
                name = unquote(raw.removeprefix("./"))
            else:
                continue
            if len(name)<=500:
                safe_parts(name)
                names.add(name)
        except (ValueError,web.HTTPBadRequest):
            continue
    # Also collect Hermes native `MEDIA:<path>` attachments (workspace-relative or absolute inside this bot's workspace)
    ws_marker = f"/workspaces/{bot}/"
    for m in re.finditer(r"(?:^|\n)\s*MEDIA:([^\s\r\n]+)", text):
        raw_p = m.group(1).strip().strip("`'\"<>")
        if not raw_p or raw_p.startswith(("http://", "https://")):
            continue
        if ws_marker in raw_p:
            cand = raw_p.split(ws_marker, 1)[1]
        elif raw_p.startswith("/"):
            cand = raw_p.rsplit("/", 1)[-1]
        else:
            cand = raw_p.removeprefix("./")
        try:
            cand = unquote(cand)
            if cand and len(cand) <= 500:
                safe_parts(cand)
                names.add(cand)
        except (ValueError, web.HTTPBadRequest):
            continue
    return sorted(names)


def inspect_file(folder, name, copy=None):
    limit = 2 * 1024**3
    with open_file(folder,name) as stream:
        initial = os.fstat(stream.fileno())
        if initial.st_size > limit:
            raise web.HTTPBadRequest(text="This file exceeds the 2 GiB result limit.")
        sha = hashlib.sha256()
        size = 0
        while chunk := stream.read(1024 * 1024):
            size += len(chunk)
            if size > initial.st_size:
                raise web.HTTPConflict(text="The result file changed during verification.")
            sha.update(chunk)
            if copy is not None:
                copy.write(chunk)
        final = os.fstat(stream.fileno())
        if size != initial.st_size or final.st_ctime_ns != initial.st_ctime_ns:
            raise web.HTTPConflict(text="The result file changed during verification.")
        return sha.hexdigest(),size


def workspace_digest(folder,name):
    return inspect_file(folder,name)[0]


def collect_files(folder, reply, bot, origin):
    records = []
    for name in file_names(reply,bot,origin):
        try:
            sha,size = inspect_file(folder,name)
        except web.HTTPException:
            continue
        records.append((name,sha,size))
    return records


async def serve_file(folder,name,expected,preview):
    def snapshot():
        stream = tempfile.TemporaryFile()
        try:
            sha,size = inspect_file(folder,name,stream)
            if sha != expected:
                raise web.HTTPConflict(text="This file differs from the result in this message.")
            stream.seek(0)
            if preview:
                if size > 32 * 1024**2:
                    raise web.HTTPBadRequest(text="Image exceeds preview limit.")
                data = stream.read()
                stream.close()
                return data,image_type(data)[0]
            return stream,"application/octet-stream"
        except BaseException:
            stream.close()
            raise
    body,mime = await asyncio.to_thread(snapshot)
    headers = {"X-Content-SHA256":expected}
    if not preview:
        headers["Content-Disposition"] = "attachment; filename*=UTF-8''"+quote(PurePosixPath(name).name,safe="")
    return web.Response(body=body,content_type=mime,headers=headers)


def platform_file(name,platform):
    suffix = PurePosixPath(name).suffix.lower()
    return suffix in ({".apk"} if platform=="android" else {".appimage",".deb",".rpm"})

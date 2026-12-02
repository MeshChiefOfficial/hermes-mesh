"""Validated request fields and workspace file reads shared by Desk editions."""
from contextlib import contextmanager
import os
import stat

from aiohttp import web


async def request_data(req):
    data = await req.json()
    if not isinstance(data, dict):
        raise web.HTTPBadRequest(text="Expected a JSON object.")
    return data


def field(data, key, limit, required=True):
    value = data.get(key, "")
    if (
        not isinstance(value, str)
        or len(value) > limit
        or (required and not value.strip())
    ):
        raise web.HTTPBadRequest(text=f"Check the {key} field.")
    return value.strip()


def safe_parts(name):
    parts = name.split("/")
    if len(parts) > 16 or any(
        not p or p.startswith(".") or "\\" in p or any(ord(c) < 32 for c in p)
        for p in parts
    ):
        raise web.HTTPBadRequest(text="Invalid file name.")
    return parts


@contextmanager
def open_file(folder, name):
    parts = safe_parts(name)
    fd = os.open(folder, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        for part in parts[:-1]:
            child = os.open(
                part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd
            )
            os.close(fd)
            fd = child
        file_fd = os.open(
            parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd
        )
        with os.fdopen(file_fd, "rb") as handle:
            info = os.fstat(handle.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                raise web.HTTPNotFound()
            yield handle
    except OSError:
        raise web.HTTPNotFound()
    finally:
        os.close(fd)


def read_file(folder, name):
    with open_file(folder,name) as handle:
        limit = 32 * 1024 * 1024
        if os.fstat(handle.fileno()).st_size <= limit:
            data = handle.read(limit+1)
            if len(data)<=limit:
                return data
        raise web.HTTPBadRequest(text="This file exceeds the 32 MiB download limit.")

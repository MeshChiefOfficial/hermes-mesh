"""Private image previews and image blocks returned by an agent."""
import base64
import binascii
import io
import os
import uuid

from aiohttp import web
from PIL import Image

MAX_BYTES = 16 * 1024 * 1024
FORMATS = {"PNG": "png", "JPEG": "jpg", "GIF": "gif", "WEBP": "webp"}


def image_type(data):
    if len(data) > MAX_BYTES:
        raise web.HTTPRequestEntityTooLarge(max_size=MAX_BYTES, actual_size=len(data))
    try:
        with Image.open(io.BytesIO(data), formats=tuple(FORMATS)) as image:
            if image.width * image.height > 32_000_000:
                raise ValueError("Image too large")
            mime, extension = Image.MIME[image.format], FORMATS[image.format]
            image.verify()
            return mime, extension
    except (ValueError, OSError, SyntaxError, Image.DecompressionBombError):
        raise web.HTTPUnsupportedMediaType(text="This file cannot be previewed.")


def store_agent_image(folder, block):
    encoded = block.get("data")
    if not isinstance(encoded, str) or len(encoded) > ((MAX_BYTES + 2) // 3) * 4:
        return "\n\n[Agent image unavailable: missing or oversized data.]\n\n"
    try:
        data = base64.b64decode(encoded, validate=True)
        _, extension = image_type(data)
        filename = f"reply-{uuid.uuid4().hex}.{extension}"
        directory = os.open(folder, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            handle = os.open(filename, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=directory)
            try:
                with os.fdopen(handle, "wb") as out:
                    out.write(data)
            except OSError:
                os.unlink(filename, dir_fd=directory)
                raise
        finally:
            os.close(directory)
    except (binascii.Error, ValueError, web.HTTPException, OSError):
        return "\n\n[The agent returned an image that Desk could not save.]\n\n"
    return f"\n\n![Agent image]({filename})\n\n"

# Hermes Mesh Extension Templates

Drop-in, 100% open-source extension templates that you (or your Hermes bot) can copy into `state/extensions/<id>/` and configure for your own server:

1. **`remote-desktops/`** — Connect any Linux, macOS, or Windows VNC/noVNC desktop and view/control it right inside Hermes Mesh using the built-in `/desktop-viewer/` noVNC viewer.
2. **`umami-analytics/`** — Connect your own self-hosted [Umami](https://umami.is) instance (`http://127.0.0.1:9200` or custom loopback URL) to get a live Home overview card, 7-day trend badges, bounce rate & session depth, Live Now pages, and a 1-tap **"Ask Bot to Improve"** button.
3. **`prompt-shortcuts/`** — Add customizable 1-tap quick prompt chips above your chat composer (`Status check`, `Run tests`, `Summarize diff`, etc.).

### Quick Install (or just ask your Hermes bot!)
Tell any Hermes Mesh bot:
> *"Copy the `umami-analytics` (or `remote-desktops` / `prompt-shortcuts`) template from `host/extension-templates/` into `state/extensions/` and configure it for my setup."*

# Built-In Extension Templates Playbook

Read this guide when the user asks to set up Remote Desktops, Site Analytics, or custom Prompt Shortcuts in Hermes Mesh.

## Available Templates (`host/extension-templates/`)
1. **`remote-desktops`** — Home-screen VNC/noVNC desktop & container cards wired to the built-in `/desktop-viewer/` viewer.
2. **`umami-analytics`** — Self-hosted Umami site analytics Home card with 7d trends, Live Now active pages, bot-noise filtering, and `Ask Bot to Improve`.
3. **`prompt-shortcuts`** — Customizable 1-tap prompt chips above the chat composer.

## Setup Flow
1. Copy the chosen template folder from `host/extension-templates/<id>/` into `state/extensions/<id>/`.
2. Edit its JSON config file (`desktops.json`, `sites.json`, or `shortcuts.json`) with the user's hostnames/URLs/tokens.
3. Keep personal endpoints, tokens, and internal hostnames strictly inside `state/extensions/` (never commit them into the public repo).
4. Verify the extension loads cleanly and confirm in 1–2 plain-English sentences.

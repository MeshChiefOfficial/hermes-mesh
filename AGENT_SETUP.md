# Autonomous Agent Setup Runbook (MCP-Style)

This runbook is written for AI agents (Hermes Agent, Claude Code, Codex, OpenClaw, Cursor, etc.) asked by a user to install, configure, and verify **Hermes Mesh** + **MeshChief MCP** with zero manual friction.

## Prerequisites
- Linux or macOS host with Python 3.11+ and `hermes` CLI installed.
- Optional (recommended): [MeshChief Desktop](https://meshchief.com/download/) (**closed-source** optional companion binary) installed for live browser tabs, 1-tap phone takeover, and MCP browser control.

## Step-by-Step Autonomous Procedure

### 1. Check for MeshChief Desktop & Register MCP Server (Local PC First)
```bash
# First check if a working 'meshchief' MCP server is already configured — do NOT overwrite a live setup!
if hermes mcp list 2>/dev/null | grep -qi meshchief; then
  echo "MeshChief MCP is already configured."
else
  MESHCHIEF_BIN=$(command -v meshchief || echo "$HOME/.local/share/meshchief/bin/meshchief")
  MESHCHIEF_URL="https://github.com/MeshChiefOfficial/meshchief/releases/download/v0.1.243/MeshChief-0.1.243.AppImage"
  MESHCHIEF_SHA256="31a988dcc4d8bf563d964ea75b1c2d28dff550daf08d7354bbf29f5004758e02"
  if [ ! -x "$MESHCHIEF_BIN" ]; then
    mkdir -p "$HOME/.local/share/meshchief/bin"
    curl -fsSL "$MESHCHIEF_URL" -o "$MESHCHIEF_BIN"
    echo "$MESHCHIEF_SHA256  $MESHCHIEF_BIN" | sha256sum -c -
    chmod +x "$MESHCHIEF_BIN"
  fi
  ARGS="--mcp"
  [ "$(id -u)" -eq 0 ] && ARGS="--no-sandbox $ARGS"
  [ -z "${DISPLAY:-}" ] && [ -z "${WAYLAND_DISPLAY:-}" ] && ARGS="--ozone-platform=headless $ARGS"
  hermes mcp add meshchief --command "$MESHCHIEF_BIN" --args $ARGS
fi
```
- **Pinned release (closed-source binary):** https://github.com/MeshChiefOfficial/meshchief/releases/tag/v0.1.243 (SHA-256 verified above before `chmod +x`)
- **No account required for local browsing.** Sign in with email (6-digit code) in MeshChief **Settings → MeshChief account** only when connecting your phone or other computers.
> **Browser routing & escalation ladder for agents:**
> 1. **Tier 1 — Lightweight / Headless (default for lookups):** For quick info lookup or reading public pages, use headless/fetch on the bot's **Primary Browser Device** (`host` by default, where Hermes runs).
> 2. **Tier 2 — Interactive Live Tab (isolated per-bot profile `Bot: <name>`):** When the user asks to *see* a page ("show me Google") or the site needs JS/interaction, open a streamable live tab on the Primary device so the user can watch or take over from their phone.
> 3. **Tier 3 — Escalate to Headed Desktop Backup (`browser_device_call`):** If a site hits a CAPTCHA / anti-bot check, needs a humanized desktop browser, or needs the user's personal logged-in session, escalate to the bot's configured **Backup / Escalation Device** (configured in the bot's 🎨 Controls drawer; requires **Allow my signed-in devices & servers** on that desktop, still enforcing per-profile approvals).
> 4. **Headless server sign-in:** Run `meshchief --sign-in` on a headless server to print a 1-tap `https://meshchief.com/device/?code=XXXX-XXXX` approval link for the user's phone (no GUI needed on the server).

### 2. Install or Update Hermes Mesh Plugin & Host
```bash
hermes plugin install hermes-mesh || hermes plugin update hermes-mesh
hermes mesh setup
```

### 3. Verify Health & Local Service
```bash
hermes mesh doctor
```
Confirm:
- The `bot-desk` systemd/launchd service is active and listening on loopback (`127.0.0.1:8749`) or Tailscale HTTPS.
- Zero ports are exposed on `0.0.0.0` / public internet.
- `/api/mesh18/overview` and `/api/mesh18/assets` respond cleanly when authenticated.

### 4. Generate a Phone Pairing Link / QR Code
```bash
hermes mesh pair --json
```
Return the `magic_link` (and/or QR code from `hermes mesh pair`) to the user with these instructions:
1. Open the link on your phone (over Tailscale or local Wi-Fi).
2. Tap **Add to Home Screen / Install app** for a native PWA experience.
3. To customize any bot's avatar (or upload your own PNG/JPG/WebP) or thread background, tap the 🎨 button in any bot thread.
4. To view, run, pause, or create per-project cron jobs (or inspect global jobs in the **System** bucket), tap **⏱ Crons** or press `Ctrl+K`.

### 5. Updating Later
```bash
hermes plugin update hermes-mesh
hermes mesh update
```
Existing bot threads, custom uploaded avatars, pinned receipts, and cron links are preserved automatically.

### 6. Troubleshooting for Agents
- **Browser stuck on old JS/CSS after update:** Tell the user to hard-refresh (`Ctrl+Shift+R` on desktop, or close and reopen the phone PWA).
- **MeshChief 3-device Free limit reached:** Instruct the user to revoke an unused device inside MeshChief's **Computers / Devices** sheet (frees a slot immediately) or upgrade to Pro (10 devices) at `https://meshchief.com/account/#plan-h`.
- **Report a bug:** Open an issue at `https://github.com/MeshChiefOfficial/hermes-mesh/issues/new/choose`.

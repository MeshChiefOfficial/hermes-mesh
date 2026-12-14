<p align="center">
  <img src="assets/hero-banner.jpg" alt="Hermes Mesh — Mobile & Web Companion for Hermes Agent" width="100%">
</p>

# Hermes Mesh — Hermes Agent Plugin

Run your Hermes projects from your phone or browser with isolated **Project Bots & Sub-Conversation Threads**, live SSE updates, Dark Mode, a 4-stage `Plan -> Run -> Review -> Auto-Replan` Kanban loop, a **1-click Personal Signed Android APK builder**, autonomous cron self-healing, and optional **MeshChief** live browser tab takeover.

## Screenshots

### Desktop Workspace
| Bot Fleet & Workspace | Project Chat, Routines & Quick Chips |
| :---: | :---: |
| <img src="assets/screenshots/01-home-fleet.png" alt="Hermes Mesh Desktop Home & Bot Fleet" width="100%"> | <img src="assets/screenshots/02-chat-and-chips.png" alt="Hermes Mesh Project Chat & Quick Prompt Chips" width="100%"> |
| **Personal Signed Android APK Builder** | **4-Stage Autonomous Plan → Run → Review Board** |
| <img src="assets/screenshots/03-mobile-apk-builder.png" alt="Compile Your Personal Signed Android APK" width="100%"> | <img src="assets/screenshots/04-kanban-board.png" alt="Hermes Mesh Kanban Project Board" width="100%"> |

### Mobile Companion (Android APK & iOS/Web PWA)
<p align="center">
  <img src="assets/screenshots/05-mobile-fleet.png" alt="Hermes Mesh Mobile Bot Fleet" width="42%">
  &nbsp;&nbsp;&nbsp;
  <img src="assets/screenshots/06-mobile-chat.png" alt="Hermes Mesh Mobile Project Chat" width="42%">
</p>

---

## Install

From GitHub (or the Hermes Plugin Catalog once admitted):

```sh
hermes plugins install https://github.com/MeshChiefOfficial/hermes-mesh
hermes plugins enable hermes-mesh
# Once admitted to the Hermes Plugin Catalog:
hermes plugins install hermes-mesh && hermes plugins enable hermes-mesh
```

## Quick start (1 step)

Send `/mesh open` in **any Hermes chat** (Telegram, Discord, WhatsApp, CLI, or TUI) — or run:

```sh
hermes mesh open
```

Hermes automatically starts your local companion host and gives you a **1-tap Magic Link & QR code**. Tap the link on your phone or browser to sign in automatically, then tap **Get APK** (compiles your own signed personal Android APK right on your server) or **Share → Add to Home Screen** (iPhone).

### Connecting a remote Linux server to your phone
- **Recommended today (Free & Private):** Install **Tailscale** on your Linux server and phone, enable HTTPS on your tailnet, and run `hermes mesh setup`. No public ports required.
- **Local / SSH tunnel:** Without Tailscale, the host binds safely to `127.0.0.1` (forward with `ssh -L 8748:127.0.0.1:8748 <server>`).
- **Optional Zero-VPN upgrade (Coming soon):** **MeshChief Relay** ([meshchief.com](https://meshchief.com)) lets you pair phone ↔ server with no VPN setup alongside live MeshChief Agent tabs.

## Key Features

- **Project Bots & Sub-Conversation Threads:** Keep every project isolated with its own workspace, memory, and sub-threads (`General`, `Outreach`, `SEO`, `Desktop`, `Routines`, etc.) — complete with per-thread model overrides and long-press **Branch into new thread**.
- **Routines, Crons & Autonomous Self-Healing:** Link Hermes crons to any bot or specific sub-thread, with guardrailed autonomous recovery when a scheduled job fails.
- **Global & Per-Bot Model Controls:** Set default models for Bots, Crons, and Auto-Heal from the Home card, with 1-click overrides per bot, cron, or thread.
- **Personal Signed Android APK Builder:** Compile a clean, zero-dependency personal Android APK right on your own server with always-on/battery-saver notifications, home-screen widget, Quick Settings tile, share sheet, and biometric lock.
- **CLI & Slash Commands:** `hermes mesh open|setup|serve|pair|status|devices|revoke|doctor|capabilities|ext` and `/mesh open` from any Hermes chat.
- **App Studio & Extensions:** Built-in System Bot, Plugin Bot, snapshots, Safe Mode, and 1-tap Setup Doctor.

## Optional MeshChief Browser Takeover

[MeshChief Desktop](https://github.com/MeshChiefOfficial/meshchief) is an **optional, closed-source** companion browser binary (not required to use Hermes Mesh). When connected via MCP (`meshchief_url` + optional `meshchief_token`), every project bot gets its own pinned isolated browser profile — you can watch tabs live, approve actions, or tap **Take control** from your phone to handle sign-ins and CAPTCHAs, then hand the tab right back to Hermes.

## Onboarding (Human & Autonomous AI Agent)

- **Let your AI agent set it up (MCP-style):** Paste our [AGENT_SETUP.md](./AGENT_SETUP.md) runbook into Hermes Agent, Claude Code, Codex, or OpenClaw to install, register MeshChief MCP, run `hermes mesh doctor`, and print your phone pairing link automatically.
- **Simple 4-step human guide:** See [meshchief.com/hermes/](https://meshchief.com/hermes/) for the step-by-step walkthrough, stylized bot avatars (plus custom image upload), per-project crons, and 30-second fixes.

## Publishing to the Hermes Plugin Store

1. Validate locally before opening your catalog PR:
   ```sh
   hermes plugins validate .
   hermes plugins doctor . --ci
   ```
2. Copy `catalog-entry.yaml` into `NousResearch/hermes-agent` as `plugin-catalog/hermes-mesh.yaml` with the exact 40-character commit SHA.

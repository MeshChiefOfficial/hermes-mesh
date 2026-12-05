# Hermes Mesh — Hermes Agent Plugin

Run your Hermes projects from your phone or browser with native Hermes sessions, live SSE updates, Dark Mode, a 4-stage `Plan -> Execute -> Review -> Auto-Replan` Kanban loop, and optional **MeshChief** live browser tab takeover.

## Install

From a Git repository (or the Hermes Plugin Store once listed):

```sh
hermes plugins install https://github.com/OWNER/hermes-mesh-plugin
# Once admitted to the Hermes Plugin Catalog:
hermes plugins install hermes-mesh
```

## Quick start (1 step)

Send `/mesh open` in **any Hermes chat** (Telegram, Discord, WhatsApp, CLI, or TUI) — or run:

```sh
hermes mesh open
```

Hermes automatically starts your local companion host and gives you a **1-tap Magic Link & QR code**. Tap the link on your phone or browser to sign in automatically, then tap **Install app** (Android / Mac / Linux / Windows) or **Share → Add to Home Screen** (iPhone).

### Connecting a remote Linux server to your phone
- **Recommended today (Free & Private):** Install **Tailscale** on your Linux server and phone, enable HTTPS on your tailnet, and run `hermes mesh setup`. No public ports required.
- **Local / SSH tunnel:** Without Tailscale, the host binds safely to `127.0.0.1` (forward with `ssh -L 8748:127.0.0.1:8748 <server>`).
- **Optional Zero-VPN upgrade (Coming soon):** **MeshChief Relay** ([meshchief.com](https://meshchief.com)) will let you pair phone ↔ server with no VPN setup alongside live MeshChief Agent tabs.

## Included surfaces

- **CLI commands (`hermes mesh`)**: `open`, `setup`, `serve`, `pair`, `status`, `devices`, `revoke`, `doctor`, `capabilities`, `ext`
- **Slash command (`/mesh`)**: auto-start host, mint a 1-tap phone/browser Magic Link (`/mesh open`), list projects, and check active task phases
- **Read-only agent tools**: `mesh_project_status` and `mesh_host_info`
- **Bundled companion host (`host/`)**: self-contained local server, PWA manifest, Dark Mode, Plan loop, and App Studio (System Bot + Plugin Bot + Extensions)

## Optional MeshChief browser takeover

[MeshChief Desktop](https://github.com/MeshChiefOfficial/meshchief/releases/tag/v0.1.243) is an **optional, closed-source** companion browser binary (not required to use Hermes Mesh). To enable live browser tab takeover in Hermes Mesh, configure the optional `meshchief_url` in plugin settings (and optional `meshchief_token` secret via Hermes' secret store), then restart the host. Any project chat can open pages in MeshChief's Agent tab and let you take or release live control from your phone or browser.

## Publishing to the Hermes Plugin Store

1. Push the contents of this directory to a public GitHub repository.
2. Validate locally before opening your catalog PR:
   ```sh
   hermes plugins validate .
   hermes plugins doctor . --ci
   ```
3. Copy `catalog-entry.yaml` into `NousResearch/hermes-agent` as `plugin-catalog/hermes-mesh.yaml`, filling in your GitHub `OWNER` and the exact 40-character commit SHA.

## Onboarding (Human & Autonomous AI Agent)

- **Let your AI agent set it up (MCP-style):** Paste our [AGENT_SETUP.md](./AGENT_SETUP.md) runbook into Hermes Agent, Claude Code, Codex, or OpenClaw to install, register MeshChief MCP, run `hermes mesh doctor`, and print your phone pairing link automatically.
- **Simple 4-step human guide:** See [meshchief.com/hermes/](https://meshchief.com/hermes/) for the step-by-step walkthrough, stylized bot avatars (plus custom image upload), per-project crons, and 30-second fixes.

## Roadmap
- **Native MeshChief Android integration (always-connected background push):** Embed Hermes Mesh directly inside the single MeshChief Android app for always-on Tailscale/E2E Relay connectivity and screen-off push notifications for bot replies, cron failures, and approvals — while keeping the zero-install PWA for desktop and iOS.

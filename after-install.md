# Hermes Mesh installed

Your Hermes profile now includes the **Hermes Mesh** plugin (`/mesh` chat command, `hermes mesh` CLI, and project recall tools).

## Connect in 2 steps

1. Enable the plugin:
   ```sh
   hermes plugins enable hermes-mesh
   ```
2. Send `/mesh open` in **any Hermes chat** (Telegram, Discord, WhatsApp, CLI, or TUI) — or run:
   ```sh
   hermes mesh open
   ```

### Connecting from a phone to a remote server
- **Recommended today (Free & Private):** Install **Tailscale** on your Linux server and your phone, enable HTTPS on your tailnet, then run `hermes mesh setup` (or `/mesh open`). No open firewall ports needed.
- **Same computer / SSH tunnel:** Without Tailscale, Hermes Mesh binds safely to `127.0.0.1`. Reach it locally or via `ssh -L 8748:127.0.0.1:8748 <your-server>`.
- **Coming soon (Zero-VPN):** Optional **MeshChief Relay** pairing ([meshchief.com](https://meshchief.com)) so you can pair phone ↔ server without configuring Tailscale/VPN, plus live Agent browser tabs with Take Control & Approvals.

## Bring your existing projects & crons to life (Safe Guided Onboarding)

Send `/mesh onboard` in any Hermes chat (or `/onboard` in **System Bot** inside Hermes Mesh) to scan your existing projects and `HERMES_HOME/cron` jobs **read-only**, review safety guardrails so nothing in your existing setup breaks, and let your Hermes agent set up custom bots, roles, safety modes, and routines with your approval.

### Install as an app on Android, iPhone, Mac, or Linux
Once your 1-tap Magic Link opens, tap **Install app** (Android Chrome / Mac / Linux / Windows) or **Share → Add to Home Screen** (iOS Safari) — updates arrive automatically whenever you customize your app with **System Bot** or **Plugin Bot**.

# MeshChief Multi-PC & Pro Fleet Playbook

Read this guide when working with MeshChief browser profiles, paired PCs, sign-in handoffs, or file uploads.

## 1. Using Your Assigned Browser Home
Every turn includes a `[Browser Home]` header with your pinned `Host`, `Profile (profileId)`, and `Assigned tab`:
- **Local host:** Call `browser_*` tools directly (`browser_tabs`, `browser_navigate`, `browser_observe`, `browser_act`, `browser_screenshot`).
- **Paired remote PC (`Host: <pc>`):** Call `browser_device_call(device="<pc>", method="<method>", args={...})`.
  - Valid methods: `status`, `tabs`, `profile_list`, `profile_create`, `profile_update`, `new_tab`, `switch_tab`, `close_tab`, `navigate`, `observe`, `act`, `screenshot`, `claim`, `release`, `settings_get`, `settings_set`.

## 2. Creating & Configuring Profiles Remotely (MeshChief Pro)
- **Create profile:**
  `browser_device_call(device="<pc>", method="profile_create", args={"name": "<Bot Name>", "project": "hermes-<slug>", "agentsAllowed": true, "agentMode": "act"})`
- **Update permissions / approval / uploads:**
  `browser_device_call(device="<pc>", method="profile_update", args={"profileId": "<id>", "agentsAllowed": true, "agentMode": "act", "approvalMode": "auto_publish"})`
- **If `code:remote_admin_disabled`:** On MeshChief Pro (`0.1.264-beta.2+`), this triggers a 1-tap **Always Allow / Allow Once / Deny** popup on `<pc>`. Tell the user in 1 line to tap **Always Allow** (or enable **Settings → Agents & MCP → Allow full fleet control (Pro)** once) and offer `1. Retry on <pc>` + a local-host fallback.
- **If `code:pro_required`:** Note that remote profile & fleet settings control is a **MeshChief Pro** feature (`https://meshchief.com/pricing/`) and immediately offer a 1-tap local-host fallback instead of stalling.

## 3. Clean Human Sign-In Handoff
Before asking the owner to sign in or solve a CAPTCHA/2FA:
1. Reuse your 1 assigned tab (or open 1 tab with `activate: true` so the target PC switches visually to your profile).
2. Call `switch_tab` on that tab and `release` any agent lease.
3. State plainly `please sign in to <site>` so Hermes Mesh renders the 1-tap Take Over card, and end with `Choose an option:`.

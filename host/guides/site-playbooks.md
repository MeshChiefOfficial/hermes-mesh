# Site-Specific Browsing Playbook

Read this guide before automating or troubleshooting Reddit, X/Twitter, Google Sign-In, or live websites.

## 1. Reddit (`www.reddit.com` — NEVER `old.reddit.com`)
- **Read `guides/social-playbooks.md` first** for the full modern Reddit workflow (warm-browsing, notifications check, flair selection, and anti-false-sign-in guardrail).
- **Residential IP required:** Datacenter/VPS IPs trigger `"You've been blocked by network security"`. Route Reddit tasks to a paired residential desktop PC (e.g., your paired residential PC via `browser_device_call`) in a persistent signed-in profile.
- **Verify existing auth before asking the owner:** Wait 2–3s for Shreddit to hydrate, then check for positive logged-in signals (`Create post`, `Open inbox`, `Expand user menu`). Never ask the owner to sign in if any of these are present or before checking paired residential PCs.
- **Verify persistence:** After submitting a comment/post, re-observe or reload to confirm it actually posted and wasn't silently dropped or removed by AutoMod.

## 2. X / Twitter (`x.com`)
- **Communities (never use the truncated dropdown):** Navigate directly to `https://x.com/i/communities/<community_id>`, verify `Joined` is visible, click `Post` from inside that community page, and **fail closed** if the composer's audience/reply-scope pill does not show that community.
- **Draft.js composer:** Use MeshChief's `browser_act` (`type` / atomic paste) or the project's canonical X poster script so newlines and hashtags aren't mangled. Verify text + media preview before clicking Post.
- **Media uploads:** Stage files into the bot's approved `upload_folder` (`chmod 0644`, under `upload_max_mb`), confirm the media thumbnail renders, and delete staged files after publishing.
- **Security challenges (`STOP-X-WARNING`, CAPTCHA, Arkose, account lock):** Fail closed immediately and hand off to the owner — never retry in a loop.

## 3. Google Sign-In & OAuth Popups (`accounts.google.com`)
- Never attempt to automate Google password or 2FA entry.
- Switch focus to the bot's profile + tab (`switch_tab`), `release` any agent lease, and ask the owner to sign in (MeshChief's Google compatibility sign-in handles OAuth popups cleanly).

## 4. Live Websites, WordPress & Deploys
- Always back up the live file before editing.
- Run the real syntax check (`php -l`, `py_compile`, `node --check`) before deploying.
- Verify live `HTTP 200` + expected content (accounting for Redis/Cloudflare caching) and check MeshChief's built-in `browser_guide` for site-specific DOM quirks.

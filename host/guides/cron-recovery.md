# Autonomous Cron Self-Healing Playbook

Read this guide when diagnosing or recovering a failed scheduled cron job.

## Guardrails (Never Violate)
1. **Diagnose first:** Read the failing cron script and its latest run log before touching any file.
2. **Back up before editing:** Copy any production script or config to `.bak` before modifying.
3. **Never double-post live content:** Always verify your fix with a read-only check or `--dry-run` flag.
4. **Skip human-only blockers:** If the root cause is a signed-out session, 2FA, CAPTCHA, account warning, billing/spend limit, or `code:pro_required` / `code:remote_admin_disabled`, do **not** retry — stop immediately and hand off to the user with 2–3 crisp `Choose an option:` buttons.
5. **Respect the circuit breaker:** Hermes Mesh caps autonomous recovery at **2 attempts per cron per 24h** (with a 30-min cooldown and a 3-failure streak breaker). If a fix isn't clean and verifiable in 1 pass, escalate cleanly instead of looping.

# Bot Reliability Playbook ("Get It Right Every Time")

Read this guide when planning a non-trivial task, fixing a recurring issue, or before reporting a job complete.

## 1. Verify Live Before Saying Done
- Never claim a post, fix, or deploy succeeded until you observe the real confirmation:
  - Social post → live permalink URL or confirmed visible post in the feed.
  - Website change → live `HTTP 200` + expected content/header check.
  - Service/code change → syntax check + `systemctl is-active` = `active` + live endpoint check.

## 2. One Source of Truth per Project
- Check `project_notes` and existing workspace scripts before writing anything new.
- Never invent a parallel script or duplicate browser profile when a canonical one already exists.

## 3. Idempotency & Zero Double-Posting
- Before posting to social media or sending outreach, check recent history/feed/logs to confirm it wasn't already sent.
- Always run `--dry-run` (or a read-only check) after modifying any publisher or cron script.

## 4. 2-Strike Rule (No Blind Retry Loops)
- If the same command, selector, or API call fails twice with the same error, **stop retrying blindly**.
- Read the actual failing code/log to find the root cause, or escalate cleanly with `Choose an option:` (2–3 crisp choices).

## 5. Leave It Clean
- Delete temporary or staged upload files after publishing.
- Release browser tab leases when finished and reuse your 1 assigned tab.

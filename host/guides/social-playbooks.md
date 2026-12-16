# Social Media Browsing, Natural Pacing & Self-Learning Playbook

Read this guide **before** browsing, checking notifications, commenting, or posting on Reddit, X/Twitter, LinkedIn, or any social account through MeshChief.

---

## 0. Mandatory Pre-Flight & Anti-False-Sign-In Guardrail (NEVER Skip!)

### A. Never Ask the Owner to Sign In Until You Prove Auth Is Actually Missing
Owners often already have an active logged-in session on their residential PC (e.g., `omarchy`). Asking "please open the browser and sign in" when they are already signed in is a bug.
1. **Check the right host & profile first:**
   - For **Reddit**, ALWAYS use a paired **residential PC** (e.g., `omarchy`), never a datacenter VPS (VPS IPs trigger Reddit's `"blocked by network security"` or logged-out page).
   - Confirm you are on the bot's assigned isolated profile (e.g., `MeshChief`), not `Temporary`.
2. **Wait for SPA hydration before judging auth:**
   - Modern Reddit (`www.reddit.com`) and X (`x.com`) hydrate asynchronously. After `navigate`, wait **2–3 seconds** and call `browser_observe`.
3. **Check for positive logged-in signals first:**
   - **Reddit (`www.reddit.com`):** ANY of `Create post` (`href="https://www.reddit.com/submit"`), `Open inbox` (`href="https://www.reddit.com/notifications"`), `Expand user menu`, or `Open chat` means **YOU ARE SIGNED IN**. Ignore stray footer/modal `"Log In"` text.
   - **X (`x.com`):** ANY of `Account menu`, `Post text` (`What's happening?`), `Notifications` (`href="https://x.com/notifications"`), or `Post` (`href="https://x.com/compose/post"`) means **YOU ARE SIGNED IN**.
   - **LinkedIn (`linkedin.com`):** ANY of `Start a post`, `Notifications`, `Messaging`, or `Me` profile button means **YOU ARE SIGNED IN**.
4. **Check paired PCs before asking the owner:**
   - If the current host looks logged out or network-blocked, check your other paired desktop devices via `browser_device_call` before asking the owner to sign in.

### B. Pre-Flight Approval Check (Ask Once Up Front, Never Mid-Flow)
Before drafting or clicking Publish, run one quick read-only check on the target profile (`browser_profiles` / `browser_status`):
- Is `agentsAllowed` enabled on the target profile?
- What is `agentMode` (`read` / `approval` / `act`) and `approvalMode` (`ask` / `auto_publish` / `autonomous`)?
- If media is needed, is `agentUploadFolder` configured?
If any required permission is missing, **ask the owner ONCE up front** with a crisp `Choose an option:` block instead of getting blocked halfway through composing.

---

## 1. Universal Natural Pacing & Anti-Robotic Rules
- **Modern UI only:** NEVER use `old.reddit.com`, `mbasic.facebook.com`, or legacy scrape endpoints unless the owner explicitly requests them.
- **Warm-browse before acting:** Do not cold-jump straight to `/submit` or `/compose` and click Post in 1 second.
  1. Land on the home feed (`https://www.reddit.com/` or `https://x.com/home`) or target community.
  2. Perform **1–2 natural scrolls** with a brief randomized pause (`2–6s`).
  3. Check **Notifications** for unread replies/mentions before publishing new content.
  4. Then navigate to compose/reply with natural pauses (`2–7s` between major actions).
- **Media-First Publishing (Images & Videos):** Whenever creating a new post on X, LinkedIn, or a Reddit subreddit that allows media, **attach a relevant image or short video** (visual posts get far higher engagement).
  - Check subreddit/platform rules first (skip media on text-only subreddits or comment replies that don't support media).
  - Store ready-to-use high-res screenshots, product stills, or short demo clips in your project's media/assets folder and attach them whenever a platform supports media. Convert `.webp` to `.png`/`.jpg` if a platform rejects WebP.
  - Stage media into the profile's approved `agentUploadFolder` (`chmod 0644`, under `upload_max_mb`), wait for the thumbnail/preview to render cleanly before clicking `Post`, and delete the staged copy after publishing.
  - When proposing a draft with `Choose an option:`, always note which image or video will be attached.
- **Anti-Shadowban & Anti-Spam Guardrails (STRICT):**
  - **NEVER put `?utm_source=...` tracking parameters in Reddit or X comments** — tracking URLs in comments are a top automated spam-filter trigger.
  - **Value-first link ratio:** On Reddit & X replies, default to **zero links** (let your profile bio + helpful technical answer do the work); only include a clean plain `meshchief.com` link when someone directly asks for a tool, capped at **max 1 link/day on Reddit** and **max 1–2 links/day on X**.
  - **Light search volume:** Cap discovery runs to **3–5 targeted searches** per run (never 20–50 queries in a single burst).
  - **Daily posting caps:** On X (`@MeshChiefHQ`), cap at **1 original post/day** (with a real image or short video from `v270/`) + **2–3 helpful replies/day** spaced naturally.
- **Never double-post:** Always check the project's ledger / recent posts on the profile before publishing—especially after a cron retry or restart.
- **Fail closed on challenges:** On any CAPTCHA, Arkose prompt, `STOP-X-WARNING`, rate-limit banner, or account lock, **stop immediately** (zero retry loops) and hand off to the owner for 1-tap phone takeover.
- **Zero privacy leaks:** Never post or expose internal hostnames, Tailscale IPs, or unrelated client/personal accounts.

---

## 2. Modern Reddit (`www.reddit.com`) Playbook
- **Host:** Paired residential PC (`omarchy`). Never datacenter VPS.
- **Checking Notifications:**
  - Click `Open inbox` or navigate to `https://www.reddit.com/notifications`.
  - Wait 2s, `observe`, triage real human replies/questions vs. AutoMod notices, and reply naturally when helpful.
- **Browsing & Rule Check Before Posting:**
  - Navigate to `https://www.reddit.com/r/<subreddit>/`, scroll briefly, and check pinned posts & sidebar rules (flair required, self-promo limits, link vs. text rules).
- **Creating a Post (Modern Shreddit UI):**
  - Prefer `https://www.reddit.com/r/<subreddit>/submit` (pre-selects the community cleanly) or click `Create post` (`https://www.reddit.com/submit`).
  - Wait 2–3s for Shreddit's composer to hydrate.
  - Choose the right post tab (**Text**, **Images & Video**, or **Link**), select the required **Flair**, fill Title + `Post body text field`, pause to verify preview, then click **Post** (respecting profile approval gates).
  - **Verify persistence:** Wait 3–5s and reload/observe the new post URL to confirm it is live and not silently removed by AutoMod.
- **Commenting:**
  - Open the target post URL, scroll naturally, click the comment/reply box, type clearly, submit, and confirm the comment renders.

---

## 3. X / Twitter (`x.com`) Playbook
- **Notifications & Mentions:**
  - Navigate to `https://x.com/notifications` and `https://x.com/notifications/mentions` (`role=tab label='Mentions'`) before posting new content.
- **Composing Posts & Threads:**
  - Warm-scroll `https://x.com/home` briefly, then click `Post text` (`What's happening?`) and type cleanly via `browser_act` (`type` / atomic paste) so newlines and hashtags stay intact.
  - Wait 2–3s for any OpenGraph link card or staged media thumbnail to render before clicking `Post`.
  - Verify the `"Your post was sent"` toast and live post card on the timeline/profile.
- **Communities:**
  - Never trust the truncated community dropdown. Navigate directly to `https://x.com/i/communities/<community_id>`, verify `Joined` is visible, click `Post` inside that community, and **fail closed** if the audience pill doesn't show that community.
- **Media Staging:**
  - Stage media into the bot's approved `upload_folder` (`chmod 0644`, under `upload_max_mb`), confirm the preview thumbnail renders, and remove staged copies after posting.

---

## 4. LinkedIn (`linkedin.com`) & Other Social Platforms
- **LinkedIn:** Check Notifications & Messaging → warm feed scroll → click **Start a post** → enter text/media → wait for preview → publish with approval → verify live post.
- **YouTube Studio / Instagram / Bluesky / Threads / Product Hunt:** Apply the exact same loop: Verify existing auth → Warm browse → Check notifications → Respect platform rules & pacing → Verify live post.

---

## 5. Self-Learning Loop (Remember What Worked)
1. **Read before acting:** Check MeshChief's live `browser_guide(site="reddit")` / `browser_guide(site="x")` and `state/social-learned-notes.md` before starting a social run.
2. **Record new quirks immediately:** Whenever a platform changes a button label, flair modal, composer behavior, or subreddit rule, save a concise 1–2 line note via:
   - MeshChief's `browser_guide_propose(site=..., note=...)`, AND/OR
   - Appending a dated bullet to `state/social-learned-notes.md` (viewable in Hermes Mesh Settings).
   That way **every bot across your fleet learns permanently** instead of hitting the same quirk twice.

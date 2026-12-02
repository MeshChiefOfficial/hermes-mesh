# Hermes Mesh for Hermes · Android beta

Run a project from your phone using your own Linux Hermes installation. The host stores project conversations and files under your Linux account. Each paired device has owner access to the same projects.

## Install on the Hermes host

Use Linux with Python 3.11 or newer, Python venv support, and a working, authenticated Hermes installation. For phone access, connect both devices to your own Tailscale network and enable HTTPS on your tailnet. The installer uses a systemd user service and Tailscale Serve. Run it as the user who runs Hermes.

```sh
tar -xzf hermes-mesh-host-1.7-beta8.tar.gz
cd hermes-mesh-1.7-beta8
python3 install.py --with-plugin
~/.local/bin/hermes-mesh pair
```

This one command installs the host and registers its read-only project tool with the Hermes profile you select. A host-only install uses `python3 install.py`. After setup, run `~/.local/bin/hermes-mesh capabilities` to see which features your profile can use.

If your Hermes profile or executable is outside the standard location, pass `--home /path/to/profile --hermes /path/to/hermes`. If port 8748 is occupied, add `--port 8749`. If Tailscale requires permission to create the Serve route, grant the installing user the required Tailscale permission and rerun. Installing the service requires an active systemd user manager. To keep it running after logout, configure user lingering for that account.

For a browser on the Linux machine alone, use `python3 install.py --local`. A host without systemd can use `--no-service` and start `~/.local/bin/hermes-mesh serve` in its own process supervisor.

## What your Hermes installation supplies

Use Hermes Agent with its ACP adapter and a provider already configured for this Linux user. Run `hermes acp --check` in the intended profile. If that check says the protocol packages are missing, run `hermes pm install --extra acp` in the owning Hermes installation, restart its gateway and repeat the check. For a named profile use the same `HERMES_HOME` and Hermes executable throughout. Named profiles can share this dependency environment. An externally managed Hermes package may require its package manager to provide the ACP extra. The Mesh installer opens and reloads a test session and repeats that check after enabling the optional plugin. This checks the chat transport without sending a model prompt. Run `~/.local/bin/hermes-mesh doctor` to repeat it. Complete the sample file task to verify your provider and tool permissions. [Hermes ACP setup](https://github.com/NousResearch/hermes-agent/blob/main/website/docs/user-guide/features/acp.md)

The tested Hermes release was v0.23.3 at revision `caafe5389ae5`. Setup checks ACP session support on the actual executable. For the optional tool it also runs the Hermes native plugin doctor, enables the tool in the selected profile and verifies its status.

The kit ships the Mesh host, Android client and optional MeshChief adapter. Models and credentials come from your own Hermes profile. The private MeshChief release builder, Colab benchmark, project catalog, scheduled jobs, and paired computers belong to their respective workspaces and are outside this public beta. MeshChief browsing requires a compatible, separately configured MeshChief MCP endpoint.

## Pair the phone

Install the signed Hermes Mesh APK on Android. If Android asks permission to install apps from the browser or file manager, review the source and approve that install. Scan the terminal QR using the phone camera and tap **Open in Android app**, then confirm the server address. Alternatively choose **Enter server** and enter the address and code shown on the host. Codes are single-use and expire after ten minutes. The device session lasts 180 days. Generate a fresh code for each extra phone or browser.

Choose **New project**, name it, and ask “Create a file called field-notes.txt with three example observations and give me a download link.” Check tool activity, respond to permission requests, and open the returned file. You can close your phone while Hermes works. The project board shows up to 100 tasks grouped by state. A follow-up test updates the original card and keeps each attempt in chat. Open **Board → Reply to this task** to choose an earlier result. The composer remembers that choice while you type. “Did you test it?” reads the stored result. “Can you test it?” asks Hermes to perform the test. The board shows permission waits, reported blockers and interrupted runs. A finished reply means Hermes returned an answer. Read its evidence to see which checks ran.

When a project opens, its connection label changes to **Ready** after the host opens or reloads its Hermes session. You can type while it connects. A waiting message can be canceled until dispatch starts. Returning to the app refreshes the project, and a lost acknowledgement uses the same message ID. **Memory** holds your project notes and lets you reopen a task with its last recorded outcomes. Home remembers the last project on this device.

New results record SHA-256 for linked workspace files up to 2 GiB. Their download links check the bytes against that receipt. Older messages retain their original workspace links. Reopen the project to read the result. In **Connection**, use **Check Hermes** to repeat the runtime check. If authentication fails run `hermes-mesh doctor` and check the Hermes profile on the host.

## Updates and device management

Extract the next host release and run its installer with the same settings. Release files are versioned and state is kept separately. Stop a foreground host before updating. Use `python3 install.py --rollback` to reactivate the previous installed version. Use the same service flags for a foreground install. The first public schema is version 1. For backup, stop the service and back up the entire private state directory. A restored backup includes the remembered devices that existed at backup time.

Run `~/.local/bin/hermes-mesh devices` on the host to list paired device IDs. Use `~/.local/bin/hermes-mesh revoke DEVICE_ID` to remove a lost device. Previously downloaded files stay on that device. Stop the service with `systemctl --user disable --now bot-desk.service`. If retiring the host, remove its dedicated Serve port with `tailscale serve --https=8748 off` (substitute the configured port).

## Optional MeshChief integration

The host detects an enabled HTTP MCP server named `meshchief` in the selected Hermes profile's `config.yaml`. Use the URL and authentication settings from your own paired MeshChief installation. Keep them on the host. Restart the host after configuring the integration. In a project ask Hermes to open a public page and inspect **Agent tab**. **Take control** lets the paired owner interact with that tab. **Give back to Hermes** returns control. This beta ships the integration. MeshChief itself is installed separately.

## Data and support

The phone connects to the server you select. Project prompts, generated files and activity stay on that server except for data your chosen Hermes model provider, tools or browser receive during a task. External images in replies load when you select them. Android stores the server address and session locally. Allow notifications on first open (Android 13+) for periodic checks of pending permissions and unread results. Use **Settings → Phone notifications** to adjust alerts or enable them on older Android versions. Android schedules these checks and needs access to the paired host. Alert details stay inside the app. Feedback should include the host and app versions, Linux distribution, Android version and the step that failed. Never include a pairing code, credential or private transcript. Send feedback to the person who invited you to this beta.

### Optional Hermes project tool

Run `python3 install.py --with-plugin` as the Hermes user, with the same `--home`, service, and network options you use for the host. The installer checks native plugin support, places a link in that profile’s `plugins` directory, and enables the bundled tool through Hermes. An existing independent plugin at that path is preserved. Keep it and use host-only setup, or move it yourself before choosing the managed plugin. Versioned host upgrades and rollbacks follow that link. An ordinary upgrade preserves a manually disabled plugin.

Open a fresh Hermes session in that profile and ask it to list your Mesh projects, then ask what was verified in one. The tool can read project names, task outcomes, next steps, and recorded permission decisions available to this single owner. Approvals and browser takeover use the paired app. The installer records the host’s state location alongside the installed tool, including for a custom installation. To switch the tool off later, run `HERMES_HOME=/path/to/profile hermes plugins disable hermes-mesh`.

# RedLog

Red Team Operation Log — an Electron desktop app that records a penetration test engagement into a tamper-evident, per-project timeline database: the commands you run and the HTTP(S) traffic that goes through its proxy, plus the optional sources you turn on.

![Electron](https://img.shields.io/badge/Electron-44-47848F?logo=electron&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-WAL-003B57?logo=sqlite&logoColor=white)
![License](https://img.shields.io/badge/License-MIT-green)
[![Latest release](https://img.shields.io/github/v/release/guan4tou2/REDLOG?label=download&logo=github)](https://github.com/guan4tou2/REDLOG/releases/latest)

## Install

Install RedLog on **your operator machine** (the Kali box or laptop you attack
from), not on a target. It records what you do; it is not an implant.

Grab the installer for your platform from the
[**releases page**](https://github.com/guan4tou2/REDLOG/releases/latest) — current version **v0.19.0**.
Builds do not yet carry a trusted publisher identity (macOS is ad-hoc signed, not notarised). First launch may require an OS trust decision; managed machines may block it.

| Platform | File | Install |
|----------|------|---------|
| Kali / Debian / Ubuntu (x64) | [`redlog_0.19.0_amd64.deb`](https://github.com/guan4tou2/REDLOG/releases/download/v0.19.0/redlog_0.19.0_amd64.deb) | `sudo apt install ./redlog_*.deb` |
| Windows (x64 installer) | [`RedLog.Setup.0.19.0.exe`](https://github.com/guan4tou2/REDLOG/releases/download/v0.19.0/RedLog.Setup.0.19.0.exe) | Run it; at SmartScreen choose **More info → Run anyway** |
| macOS (Apple Silicon) | [`RedLog-0.19.0-arm64.dmg`](https://github.com/guan4tou2/REDLOG/releases/download/v0.19.0/RedLog-0.19.0-arm64.dmg) | Drag to `/Applications`, then see below |
| macOS (Intel) | — | No installer; [build from source](#development) |

Official downloads are installed packages: NSIS on Windows, DEB on Kali /
Debian / Ubuntu, and DMG on Apple Silicon macOS. Portable Windows and AppImage
packages are no longer published. The macOS ZIP is a supplementary app archive;
the guided installation path uses the DMG.

**macOS** — this app is ad-hoc sealed but has no Developer ID or notarization;
Gatekeeper may block the first launch. Right-click
`RedLog.app` → **Open**, or open **System Settings ▸ Privacy & Security**,
scroll to the blocked-app notice and choose **Open Anyway**. If macOS instead
says *"RedLog is damaged and can't be opened"* (the quarantine flag on an
unsigned download), clear the flag as a last resort:

```sh
xattr -dr com.apple.quarantine /Applications/RedLog.app
```

For an internal test, use the specifically supplied candidate, not the public
release link above. Copy the full version/build line from **Settings ▸ About**
when reporting a problem; equal version numbers can contain different commits.

### Verify the download

Every release carries a `SHA256SUMS.txt` covering each installer. Download it
next to your installer and check:

```sh
sha256sum -c SHA256SUMS.txt --ignore-missing        # Linux
shasum -a 256 -c SHA256SUMS.txt --ignore-missing    # macOS
```

On Windows, compare `Get-FileHash .\RedLog.Setup.*.exe -Algorithm SHA256` with
the matching line in `SHA256SUMS.txt`.

### Runtime requirements

- **`python3` and `curl`** — Bash/Zsh command capture uses both. RedLog checks
  the detected environment before installing the adapter; do not assume every
  Mac already has Python. Without working capture dependencies, the terminal
  can remain usable without producing command evidence.
- **mitmproxy** *(optional, for HTTP(S) capture)* — `uv tool install mitmproxy`
  (or `pipx install mitmproxy`). On macOS and Linux RedLog reads your login
  shell's `PATH` at startup (plus `~/.local/bin` and Homebrew), so tools are
  found even when it is launched from the Dock or a desktop launcher; if one
  still shows as missing, add its directory to `PATH` in your shell profile.

### Uninstall

Before removing the app, open **Settings ▸ Commands & terminal ▸ Changes on
this machine** and choose **Restore**: it lists every hook line RedLog added,
removes them (lines you wrote stay) and keeps `~/.redlog`; the mitmproxy CA is
listed with a command to copy, because removing it needs administrator rights.
Restore also takes the Claude Code cause bridge's hooks out of the settings
file it wrote them to (`~/.claude/settings.json`, or the one `CLAUDE_CONFIG_DIR`
named), and keeps the rest of that file as it was. If that file is not valid
JSON, or RedLog cannot write it, Restore leaves it alone and says the bridge may
still be on there, and why. Remove an
AI integration with **Remove integration** on its row in **Settings ▸ AI agent
capture**.

- **Windows** — the uninstaller removes the hooks RedLog added to PowerShell
  profiles and WSL `.bashrc` / `.zshrc`. It keeps `~/.redlog`, except the
  Claude Code cause bridge's scripts in `~/.redlog/agent-cause` (kept while
  its hooks may still be in a settings file RedLog could not change).
- **macOS (move to Trash) and Linux (`.deb` removal)** — nothing runs. The
  `source` lines stay in your shell rc files and keep loading the hook copies in
  `~/.redlog`. After a normal quit no project is open, so a leftover hook saves
  nothing and says so once per shell (after a crash with a project open it keeps
  each command's text in `~/.redlog/pending`). To stop it for certain, remove the
  hooks first or delete `~/.redlog/active-identity.json`.
- RedLog never changes the system proxy and never trusts its HTTPS CA by itself.
  If you ran the trust command, run the removal command shown under
  **Settings ▸ Browser & HTTP capture**.
- `~/.redlog` (API token, hook copies, plugins, projects) stays on every
  platform. Deleting it deletes the recorded projects.

More in the [user guide](docs/USER-GUIDE.md#解除安裝-redlog).

## Quick Start

The first engagement, in the order that proves capture works:

1. **Create a project.** Enter its name. Set web scope, exclusions and private
   traffic in **Settings ▸ Project & scope** or on the Targets page when needed.
   A Burp Suite or Caido scope file can be imported at creation (**Advanced
   settings (optional)**) or with **Import Burp or Caido scope** on the Targets
   page. Only rules RedLog's matcher reads exactly come across; a rule limited
   by protocol, port or path, a Burp simple-mode prefix rule or a regex that
   is not a single host is refused with its reason. The preview shows what will
   be added before anything is written. The create dialog can also reuse the
   exclusions and personal domains of the last project (unticked; targets are
   never copied). Empty scope does not stop
   recording; export preview states that web traffic has not been scope-filtered.
   Web scope does not filter command evidence.
2. **Connect your normal shell.** A new project opens on two buttons, **Open
   terminal** and **Launch capture browser**; either one records with no setup.
   For your own shell, open **Your own terminal** below them and choose
   **Record my Zsh / Bash / PowerShell terminal**. Confirm the detected shell
   or select another supported shell, install its adapter, open a **new**
   terminal and run the displayed canary, then the visible output check. The screen verifies arriving evidence,
   not merely the installation. In a zsh tab that was already open, the pasted
   line loads the hook first and needs one more Enter; in bash the screen offers
   a `source` line. On macOS the screen says before the first screenshot that
   Screen Recording permission is needed (without it macOS saves only the
   wallpaper).
   Ordinary Bash and Zsh commands automatically record bounded stdout/stderr,
   exit code, duration and working directory. Interactive/native exceptions
   remain explicit; PowerShell uses its own output integration. The built-in
   terminal also keeps a `.cast` screen recording.
3. **Connect web capture when needed.** **Settings ▸ Browser & HTTP capture**
   prepares/starts RedLog's local mitmproxy. Use the isolated capture browser
   (offered first), or choose your own browser and follow the proxy/CA steps.
   Offline, **Record commands, set up HTTP later** skips this step. Verify HTTPS with the
   displayed nonce from the actual client you will use. A listening proxy or
   a browser ignoring certificate errors does not prove CA trust in other
   clients. HTTP is retained alongside HTTPS.
4. **Check the record.** Find the canary and a real request, inspect their output
   or bodies, then preview and export the intended selection. Reopen the project
   to confirm it is saved. Daily repair goes directly to **Settings ▸ Commands
   & terminal** or **Browser & HTTP capture**, including from Capture Health.

`redlog status` reports this terminal's identity and recording state;
`redlog stop` stops this terminal and `redlog start` resumes when its identity
allows it. `redlog class list` shows deliberate capture exceptions.

*Route new terminals through HTTP capture* is off by default and applies to
built-in terminals opened afterwards. Proxy-aware tools still need the right
trust configuration; client support for proxy variables varies. Raw TCP, SMB,
LDAP, RDP and nmap SYN scans do not become HTTP evidence through this switch.

Optional host monitoring is configured under **Settings ▸ Other capture
sources**, AI capture under **Settings ▸ AI agent capture**. Windows output is beside terminal setup under **Commands & terminal**. AI integrations are individually uninstalled by default; install,
select project working directories and explicitly enable the chosen integration.

> **Windows / WSL users** — see [docs/windows-setup.md](docs/windows-setup.md) for PowerShell hooks and WSL integration.

## Screenshots

<table>
<tr>
<td width="50%"><a href="docs/screenshots/activity.png"><img src="docs/screenshots/activity.png" alt="Activity" /></a><br/><b>Activity</b> — what was done, in order: commands, HTTP exchanges, AI tool calls and markers in one list, with search across all of them.</td>
<td width="50%"><a href="docs/screenshots/timeline.png"><img src="docs/screenshots/timeline.png" alt="Timeline" /></a><br/><b>Timeline</b> — the same record on a time axis, with each event's source, target and result.</td>
</tr>
</table>

Static renderings of the app's own components with a demo project (`ACME`, `example.test`, documentation address ranges), in the Traditional Chinese interface. They are not captures of a running window: positions on the Timeline's axis are approximate here.

## Why RedLog

Penetration testers need a tamper-evident record of what they did during an engagement. RedLog runs in the background and records it into a per-project SQLite database, timestamped and hash-chained. What it records, and what it does not, is stated rather than implied:

- **Commands** from a connected shell: command, exit code, duration and working directory. Ordinary **Bash and Zsh** commands also record bounded output automatically. Native/interactive exceptions remain metadata-only; explicit `redlog-session` records a PTY session with merged streams. PowerShell output uses its transcript integration.
- **Deliberate exceptions:** `nc`, `ncat`, `netcat`, editors, pagers, `man`, terminal multiplexers (`tmux`, `screen`, `zellij`), `top`-style monitors, `watch`, `fzf` and the `claude` and `codex` CLIs retain native terminal behavior, with metadata instead of captured output. The AI conversation is recorded from its local transcript only when AI conversation capture is enabled (see below); otherwise only the launch command is. Zsh routes `ssh`, `socat` and `pwncat-cs` through a separate PTY recorder; Bash requires an explicit `redlog-session` for that class. PTY streams are merged and local suspension differs. `redlog class list` shows the effective rules, including operator overrides.
- **HTTP(S)** that goes through RedLog's proxy — the capture browser, or a tool pointed at the proxy. Traffic that does not use the proxy (raw TCP, SMB, nmap SYN scans) is not recorded as HTTP.
- **Optional sources**, off until you turn them on: process, connection and file monitoring; AI agent transcripts.

Markers and findings are still yours to write. RedLog keeps the record; it does not write the report.

**Key differentiators:**

- **Optional AI conversations** — Claude Code and Codex integrations record supported local messages and tool calls/results for explicitly authorized project directories; shell hooks record terminal commands separately
- **Scope-aware** — root-domain matching alerts you when tools touch out-of-scope targets without false positives on unrelated hosts
- **Operator identity** — every event carries an operator id resolved from the API token
- **Evidence chain + OpenTimestamps** — append-only SHA-256 chain, hourly anchored to public OpenTimestamps calendars, one-command `.ots` bundle export for third-party `ots verify` ([details](docs/audit-trail.md))
- **Ghostwriter-compatible event schema** — first-class `dns`, `credential_use`, `c2_checkin`, `file_transfer` types plus standard `dest_ip / dest_host / mitre_ttp / description` keys ([details](docs/event-schema.md))
- **Signed evidence bundle** — `redlog-cli export bundle` produces a self-contained directory with SHA-256 manifest ready for delivery. The format is v5 by default: a withheld row becomes a stub and the verifier reports it. A selection narrower than the whole chain is written as v4. Raw AI transcripts can be in a v5 bundle, but only after Spec 080's masked preview and the operator's on-chain approval for that one export ([#271](https://github.com/guan4tou2/REDLOG/pull/271), [#14](https://github.com/guan4tou2/REDLOG/issues/14); see *What the raw copy holds* below). `--scope-basis current|at-event` chooses whether rows are judged by the scope now or by the scope version in force when each event happened; scope versions are recorded on the chain
- **Detect at write, mask at delivery** — high-entropy tokens and per-project allow/denylist patterns are recorded as sensitive spans; RedLog stores the full text and masks only in what leaves the machine ([details](docs/redaction-design.md))
- **Clock hardening** — every event carries wall-clock, monotonic, and NTP offset
- **asciinema terminal recording** — every RedLog terminal pane produces a `.cast` file with SHA-256 stored on session end; the timeline exposes both **per-command replay** (▶ Replay this output) and **full-session replay** (▶ Replay the whole session) — critical when the operator ssh'd into a remote host and the local `ssh` command_end is the only chain entry from that stretch
- **One-click proxied browser** — launches Chromium through your mitmproxy with CDP enabled and a project-local profile, so captured traffic works without touching your daily browser ([details](docs/agent-integration.md#proxied-browser))
- **Tunnel intervals** — the Timeline reads tunnels (`ssh -L/-R/-D`, `chisel`, `ligolo-ng`, `socat`, `sshuttle`) from the recorded command lines and draws them as intervals on the terminal's row; nothing extra is stored. It says what the operator ran, not whether the tunnel carried traffic. A line with a variable, a substitution or `~` is not read. RedLog no longer writes `pivot` events; old projects' `pivot` rows still show
- **Containers** — a shell in an Exegol or Kali container on this machine records its commands through the spool, with no token in the container; output is not recorded ([details](docs/container-capture.md))
- **Remote hosts** — recording on a VPS or jump box is not supported until append-only credentials exist; the API token can export and switch recording, so do not copy it off this machine
- **Pause means pause** — while recording is paused RedLog writes nothing except its own audit trail (`system`) and explicit markers. The gate sits at the single DB write point, so every source is covered — the shell hook and the mitmproxy addon included — and no derived event (scope violation, loot, pivot) leaks the content either. The paused API answers `200 {recording:false, skipped}` so the hook doesn't spool and replay it later. Each `recording_paused` / `recording_resumed` row records whether the toggle came from the `ui` or the `api`
- **AI project boundaries** — transcript capture requires an installed integration, explicit project working directories and activation. Exclusions can narrow that permission; they cannot grant it. The shell hook has a separate recording control and does not inherit the AI directory scope
- **Extensible plugin system** — 🟢 declarative packs (loot/redaction/target patterns, event types, capture integrations) load automatically; the only code contribution, `tailers`, is accepted from bundled plugins only and runs in the main process behind a content-hash-pinned trust gate — it is not isolated; third-party plugins send events through the local API instead ([details](docs/plugin-development.md))
- **Team sync** — export/import project config profiles so everyone starts with identical scope and settings

## Features

### Recording Engine

| Module | What it captures | Notes |
|--------|-----------------|-------|
| Shell hook (bash/zsh preexec) | Every command with pid, exit code, duration | Auto-installed for the built-in terminal; opt-in `source` for external shells |
| Built-in terminal (node-pty) | Terminal-pane lifecycle + asciinema `.cast` recording | SHA-256'd, automatic segments (default 50 MiB per file) |
| Tunnel reader | ssh -D/-L/-R, chisel, ligolo-ng, sshuttle, socat read from recorded command lines | Display only, nothing stored; the HUD lists a backgrounded tunnel for 30 minutes |
| tmux pane | `tmux_pane` and `tmux_target` on every shell event inside tmux | Shown in the Timeline row label and the inspector |
| Scan output files | Nmap XML, ffuf JSON, nuclei JSONL attached as evidence files | Read as a table of rows in the inspector (up to 500 rows, 16 MiB); nothing stored |
| Cleanup auto-detector | `history -c`, `journalctl --vacuum`, `wevtutil cl`, `shred`, `touch -t`, `chattr +i` → `cleanup` events | NIST SP 800-86 anti-forensics tracking |
| File-transfer auto-detector | `curl -o`, `wget -O`, `scp`, `rsync`, `python -m http.server` → `file_transfer` events | T1105 ingress / T1041 exfil |
| Browser CDP monitor | Every URL change in the built-in browser → `http_navigation` (T1071.001) | Filters `chrome://`, `about:`, `devtools:`, `view-source:` |
| Screenshot agent | On-demand desktop captures (shortcut, marker, `POST /api/screenshot`) | SHA-256 in event, quality configurable |
| IP monitor | External IP + safety hysteresis (safe/exposed/unknown) | `system.ip_transition` on every state or IP change |
| OPSEC state monitor | VPN interfaces (utun/tun/tap/wg/ppp/…), DNS resolvers, primary MAC, hostname | `system.opsec_state_changed` on any drift (30 s poll) |
| Scope monitor | Command targets vs allowed scope | Own `scope` lane; `warn` (violation) or `log` (silent record) enforcement |
| Loot detector | AWS keys, JWTs, tokens, password hashes, NTLMv2 responses, Kerberoast and AS-REP hashes, NTDS hashes, SSH and PuTTY private keys, flags, PII | Regex + entropy; plugin-extensible via `lootPatterns` |
| Config diff | Security-relevant setting changes on save | `system.config_changed` with from→to diff on scope / blacklist / enforcement |
| Recording toggle | Every pause/resume | `system.recording_paused` / `recording_resumed` so timeline gaps are explainable |

### What the capture does not see

The HTTP record holds what passed through RedLog's proxy and was decrypted there. The rest is absent, not hidden:

| Case | What is recorded |
|------|------------------|
| A tool or browser that does not use the proxy | No HTTP event. With the connection monitor on, an established TCP connection is recorded as who, where and how long, without content |
| HTTPS from a client that does not trust RedLog's CA, or that pins its own certificate | The TLS handshake fails at the proxy and the request fails in the client. No HTTP event is written for it |
| HTTP/3 (QUIC) | The proxy RedLog starts is an ordinary HTTP proxy over TCP. QUIC is UDP and does not pass through it, so a client that speaks HTTP/3 directly leaves no HTTP event. Check with a real request what your client does when a proxy is set |
| DNS | The proxy RedLog starts has no DNS listener, so name lookups are not recorded. The addon records DNS only under a mitmproxy you start yourself in DNS mode, and only the queries sent to it. System DNS and DNS-over-HTTPS that go elsewhere are not seen |
| Short connections and SYN scans | The connection monitor reads the OS socket table every two seconds. A connection that opens and closes between two reads is missed, and a SYN scan (`nmap -sS`) completes no handshake and never appears. The command is still recorded |
| Packets | RedLog stores no packet capture. The optional `pcap-capture` source needs root and writes summaries of connection attempts, not packets. A capture file you made yourself can be added as an evidence file |

A source that is running is not proof that a given client is recorded: verify HTTPS from the client you will use.

**Burp Suite or Caido in front of RedLog.** Point the proxy's upstream at RedLog's listener, and what the browser sends through Burp and what Burp sends by itself (Repeater, Intruder, the scanner) both pass RedLog. While RedLog's proxy runs, **Settings ▸ Browser & HTTP capture** shows the Burp and Caido settings paths and **Check the chain**: one verification request to your listener on this machine, which passes only when RedLog's own addon reports the same nonce. Caido was written from its documentation and not yet checked on a real install ([#265](https://github.com/guan4tou2/REDLOG/issues/265)).

### Timeline & UI

- **Swim-lane Timeline** — 17 lanes (shell, agent, http_navigation, scanner, browser, dns, pivot, screenshot, file_transfer, credential_use, c2_checkin, marker, loot, cleanup, scope, process, system) banded into four collapsible groups: commands / traffic / artifacts / signals. Empty lanes auto-collapse — only what this engagement touched
- **Housekeeping filter** — RedLog's own lifecycle (api_started, session_start, terminal-pane open/close, the "silent" hook auto-source) stays in the DB for the record but is hidden from the timeline
- **Command pair collapse** — a `shell.command_start` disappears once its matching `command_end` lands (same pid+cmd); still-running commands keep showing
- **Cursor-anchored zoom** — trackpad pinch and wheel zoom stay locked to what's under the cursor
- **Cluster popover** — a burst of events on one lane collapses into a dot; click to expand and jump to any event
- **Focus jumps** — clicking a loot/mark scrolls the timeline to that event and highlights it
- **Density minimap** — drag-to-zoom over a time range
- **Pause / Resume** — status-bar indicator; every toggle lands as an event so the timeline gap is explainable
- **Global Search** — full-text across all event types
- **Target View** — auto-cataloged targets with per-target evidence drill-down
- **Loot Panel** — detected credentials/secrets by type, with source (command/host) and jump-to-timeline
- **Scope Status** — violation log with enforcement mode (warn / log)
- **Screenshot Gallery** — thumbnail grid with lightbox
- **Multi-tab Terminal** — concurrent PTY sessions; asciinema recording per pane
- **Copy as Markdown** — the event inspector, the HTTP request/response view and the screenshot preview copy a snippet that names its source (target, time, event id, session); HTTP also has **Copy raw request** beside Copy as curl
- **Paste a screenshot** — ⌘V / Ctrl+V on Screenshots or Evidence saves a clipboard image as a chained screenshot
- **Content reader** — **Matching lines only**, **Line numbers** and **Terminal colours** for long output
- **Error Boundary** — per-view crash recovery

### HUD (heads-up overlay)

- **IP Widget** — always-on-top floating display: external IP (primary), internal IP + Wi-Fi/wired name, detected relay nodes, recording state, capture health
- **EXPOSED alarm** — when the external IP hits the blacklist, the whole frame flashes red (toggle in the HUD section of Settings ▸ Appearance & interface); default on
- **Relay nodes** — tunnels read from recent command lines: a foreground tool until its command ends, a backgrounded one (`ssh -f`, `sshuttle -D`, `&`) for 30 minutes with "end not recorded"; listed as detected, without claiming which node forwards to which or that a channel is up
- **macOS Dock icon** — configurable (Settings ▸ Appearance & interface); opening the HUD otherwise flips the app to accessory activation and drops the Dock icon
- **Click-through Mode** — passes mouse events through to windows below; release it with Cmd/Ctrl+Shift+P or the menu bar. HUD settings are machine-wide preferences (`~/.redlog/hud-prefs.json`), not per project
- **Draggable** — grab the overlay to reposition
- **Menubar / tray** — red pulsing dot while recording (no text label — keeps the menu-bar compact)

### Scope Engine

RedLog's scope monitor uses root-domain matching for smart violation detection:

- **In scope**: `admin.example.com` when scope includes `*.example.com` — no alert
- **Out of scope, same root**: `staging.example.com` when scope only lists `api.example.com` — **warning**
- **Unrelated host**: `google.com` — silently ignored (no false positive)
- **IP targets**: CIDR matching with `/24`, `/16`, etc.
- **Excluded targets**: explicitly excluded IPs/hosts always flagged

### Project Management

- Per-project isolation (config, database, screenshots, terminal recordings)
- Advanced setup at creation: scope targets and exclusions, or import a profile or a Burp/Caido scope file
- Config profile export/import (YAML or JSON) for team synchronization
- **Archive** a closed project from its menu; an archived project opens read-only (the top bar shows Read-only, nothing is captured or written)
- **Back up…** a closed project into a folder with a SHA-256 manifest (no signing keys or API token); **Restore from backup** checks every hash and the free space, restores into a new folder and never overwrites a project. Restored on another computer, new rows are signed with that computer's key and the key change is a row on the chain
- **Integrity check on every open** — `PRAGMA quick_check` runs in a worker before anything reads or writes the project, with a Cancel button. Damage only inside indexes is repaired with REINDEX and logged in `integrity-log.jsonl`; any other damage refuses the open. **Recover into a copy…** writes the readable rows to a new folder with `recovery-report.json`, opened with Restore from backup
- Hot-reload on config save — no restart needed

### Plugins

Trust-tiered plugin system for shop-specific patterns (see [docs/plugin-development.md](docs/plugin-development.md)):

- 🟢 **Declarative** (no code): `lootPatterns`, `redaction`, `commandTags` (stamp MITRE / custom fields onto shell events), `targetExtractors`, `eventTypes`, `capture` integrations
- 🔴 **Privileged** (code): `tailers` only, from bundled plugins only — content-hash pinned and inert until the operator grants trust. Tailer code runs in the main process; it is not sandboxed.

RedLog ships with **no** `commandTags` installed — MITRE tagging is opinionated per shop, so either drop a plugin into `~/.redlog/plugins/` (Settings ▸ Plugins ▸ Open folder) or let your SIEM tag downstream. Hot-reload from Settings ▸ Plugins ▸ Reload.

### i18n

Built-in English and Traditional Chinese (zh-TW). Locale files in `src/renderer/src/i18n/`.

## AI Agent Integration

Claude Code is the first conversation workflow, followed by Codex. Install the selected RedLog capture integration with the **Install integration** button on its row in **Settings ▸ AI agent capture** (it is also on the tool's page in **Settings ▸ Plugins**), then on the same row add its project working directories and tick **Record new conversations in this project**. Installation alone does not start capture or import history. Supported local transcripts supply user messages, AI replies and tool calls/results. This does not cover Claude desktop/web conversations or promise hidden reasoning and image attachments.

**What the raw copy holds.** Besides the structured events, RedLog keeps each authorized conversation byte for byte in `agent-transcripts/*.jsonl`. That copy is the agent's transcript as written, not the redacted event preview. It may include thinking, unredacted credentials, tool input and output, and the contents of files outside the working directory that the agent read. **Include thinking blocks** only decides whether thinking becomes a structured event; the raw copy keeps it either way. Nothing is saved while capture is paused or disabled, and resuming does not backfill what was skipped. Saving, display and export are authorized separately. By default no export includes the raw copy, and there is no setting that always includes it. A bundle of the whole project can carry it only after the operator has previewed it, masked by the same policy as the bundle's events, and approved the chosen sessions for that one export. If the export withholds any event, of any kind, no session can be chosen. The approval is given in a native dialog of the app's main window that names each session and its counts, with Cancel as the default. Only the part recorded by the export's snapshot goes out. The approval is a signed event on the chain, naming the sessions, their SHA-256 digests and the masking policy version; the manifest repeats it under `rawAgentTranscripts`, and both verifiers fail a bundle whose transcripts are not covered by a matching approval (Spec 080).

**Reading it.** The AI reading groups a conversation into turns, says who said what, shows tool inputs, folds thinking, and nests a subagent under the tool call that started it. A view switch (hide thinking, commands only, full transcript) is kept per project.

**Linking commands to tool calls (Claude Code, optional).** **Link the commands Claude Code runs to its tool calls** on the Claude Code row is off by default and not available on Windows. Turned on, it adds hooks to `~/.claude/settings.json` that export the tool call's id into the Bash command's shell, and RedLog's shell producers record it as `agent_cause`. The hooks never print and always exit 0. A command is linked only when a RedLog shell producer records it in that shell.

Shell hooks record terminal commands separately; a shell hook alone does not capture the AI conversation. The API supplies explicit events when needed. See [Capture priority](docs/agent-integration.md#how-ai-conversations-are-recorded).

### Layer 1: Terminal Hooks (Automatic Capture) — start here

Connect your interactive terminal to record its commands and supported output. Non-interactive shells spawned by AI tools may not load shell hooks; use the optional AI transcript integration for their conversation and source-reported tool results.

> **RedLog captures nothing until a source is wired up — being open is not enough.** Install the adapter for each interactive shell. AI capture integrations for Claude Code and Codex are individually optional and uninstalled by default. Parser packages ship as inert offline resources; only the chosen package is installed and loaded after project authorization. Install the desired integration with **Install integration** on its row in Settings ▸ AI agent capture, add project working directories there, then explicitly enable it there to record new supported messages and tool calls/results. The Dashboard's **Capture Health** card warns you when nothing is feeding. See [Set up capture](docs/agent-integration.md#set-up-capture--do-this-first).

**Any agent via shell hook (zsh/bash):**

```bash
# Add the matching adapter to the shell profile
source /path/to/redlog/hooks/shell-zsh-hook.zsh  # ~/.zshrc
source /path/to/redlog/hooks/shell-bash-hook.sh  # ~/.bashrc
```

The Bash/Zsh adapters record command metadata and automatically capture bounded
output for ordinary commands. Interactive/native exceptions stay explicit.
For an explicitly recorded PTY session on macOS/Linux, run
`redlog-session` to enter a recorded shell, or `redlog-session -- ssh user@host`
for one command. Python 3 is required. Output is bounded and searchable; see
[external session recording](docs/external-session-recording.md) for pause,
project isolation, truncation and platform limits.

### Layer 2: HTTP API (Universal)

Direct REST API for scripts and custom agents.

```bash
PORT=$(cat ~/.redlog/api-port)
# The token goes to curl as a config on stdin; `-H "Authorization: Bearer …"`
# would put it in the argument list that `ps` shows to every user on the host.
curl -K - http://127.0.0.1:$PORT/api/status <<EOF
header = "Authorization: Bearer $(cat ~/.redlog/api-token)"
EOF
```

See the [REST API reference](docs/api-reference.md) for request fields and responses.

### More reading

- [操作者手冊 (User guide, zh-TW)](docs/USER-GUIDE.md) — first engagement in ten minutes: what to wire up, what each screen answers, how to export
- [Docs index](docs/README.md) — operator, engineering, specs and historical records
- [Work plan](docs/WORK-PLAN.md) — remaining work, dependencies and acceptance owners
- [Spec index](specs/README.md) — feature status and existing implementation to reconcile
- [Agent integration](docs/agent-integration.md) — full REST + hook reference
- [Audit trail](docs/audit-trail.md) — hash chain + OpenTimestamps + full re-walk + bundle export
- [Event schema](docs/event-schema.md) — standard agent_type + data keys (Ghostwriter-compatible)
- [Plugin development](docs/plugin-development.md) — extend RedLog: 🟢 declarative packs + 🔴 trust-gated code plugins
- [Skill: redlog-pentest](docs/skills/redlog-pentest.md) — ready-to-copy Claude Code skill

## Architecture

The renderer calls an explicit preload bridge; Electron main owns native
capabilities and project lifecycle, while `src/core/` owns ingest, storage,
query, content and export policies. Capture sources share the same ingest
path. See [Architecture](docs/ARCHITECTURE.md) for the current responsibilities,
project-open rollback, content interfaces and placement rules.

## Project Structure

```text
src/
  core/                     domain policies, evidence, query, content and export
    db/                     schema, writes and event/activity queries
    query/                  shared query contract
    alert/                  alert policy and projection
    plugins/                manifest, trust and contribution handling
  main/                     Electron app and project lifecycle
    ipc/                    handlers grouped by behaviour
    services/               native capture and integration adapters
  preload/                  renderer bridge
  renderer/src/             UI, pure view logic, locales and styles
hooks/                      external shell and capture transport
plugins/                    bundled declarations and producers
optional-plugins/           opt-in Claude Code and Codex integrations
cli/                        command-line integration
shell/                      shell helpers
specs/                      numbered feature contracts, tasks and verification
docs/                       operator guides, standards and engineering entry points
  domain/                   stable domain contracts
  records/YYYY-MM-DD/       dated cross-feature reviews and acceptance evidence
  archive/                  superseded proposals and planning snapshots
test/                       unit, database and contract tests
e2e/                        real Electron and installed-package journeys
scripts/                    build and verification commands
tools/                      offline verifier and asset tools
design/                     design sources and icon masters
resources/                  packaged resources and generated icon outputs
```

`out/`, `dist/` and test reports are generated artifacts; they are not source
or documentation. The [work plan](docs/WORK-PLAN.md) and [spec index](specs/README.md)
point to existing work without creating parallel implementations.

## Data Model

Project event metadata is stored in SQLite (`~/.redlog/projects/<id>/timeline.db`); saved content also lives in referenced files. `events` is the chained tier, while `events_logged` is the logged tier. The following table is an overview; [the schema](src/core/db/index.ts) and [Architecture](docs/ARCHITECTURE.md#3-data-model) define the current model:

### events table

| Column | Type | Description |
|--------|------|-------------|
| id | TEXT PK | UUID |
| timestamp | INTEGER | Unix ms |
| engagement_id | TEXT | Engagement identifier |
| session_id | TEXT | App session UUID |
| operator_id | TEXT | Operator identifier |
| agent_type | TEXT | shell, screenshot, file_transfer, marker, loot, system |
| hostname | TEXT | Machine hostname |
| source_ip | TEXT | Source IP (nullable) |
| target_id | TEXT | Auto-detected target (nullable) |
| data | TEXT | JSON payload (varies by agent_type) |
| hash | TEXT | SHA-256 of event content |
| created_at | INTEGER | Unix ms |

### Per-project directory

```
~/.redlog/projects/<id>/
  config.yaml          engagement config
  timeline.db          SQLite database
  screenshots/         JPEG captures
  casts/               asciicast v2 recordings and bounded parts
  http-bodies/         saved HTTP/content sidecars
  agent-transcripts/   explicitly enabled AI source bytes
```

## Configuration

```yaml
engagement:
  id: pentest-2026-001
  name: "Example Corp External Pentest"
operator:
  id: op-1
  name: "Operator"
network:
  vpnIPs: ["203.0.113.42"]
  dailyIPs: ["114.24.97.0/24"]
  checkInterval: 10
scope:
  enforcement: warn    # warn | log
  targets: ["*.example.com", "10.0.0.0/8"]
  excludeTargets: ["10.0.0.1"]
```

Changes are hot-reloaded — no restart needed.

### Team Config Sync

Export your project config as a `.yaml` or `.json` profile:

1. **Export**: Settings ▸ Project & scope ▸ Export profile
2. **Import**: Project Picker → New project → Import Profile. Importing replaces what an earlier import set (fields the file leaves out return to the defaults); a file that cannot be used is refused with the reason and leaves your current choice as it was; **Clear imported settings** drops it
3. Share the file with teammates — they import it when creating a new project

## Keyboard Shortcuts

| Key | Action |
|-----|--------|
| Cmd+1..7 | Switch views (Dashboard, Activity, Timeline, HTTP, Targets & scope, Evidence, Terminal) |
| Cmd+9 | Settings |
| Cmd+K (alias Cmd+/) | Command palette: go to a view, run a command, search events |
| Cmd+. | Pause / resume recording |
| Cmd+Shift+M | Add marker (opens the marker dialog) |
| Cmd+Shift+2 | Take a screenshot of the display under the cursor |
| Cmd+Shift+P | Release the HUD's click-through (registered only while click-through is on and the HUD is visible) |

## Security Model

- **Sandbox**: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`
- **contextBridge**: explicit API surface — renderer cannot access Node.js
- **Path validation**: screenshot reads validated within project directory
- **API auth**: Bearer token (random 32 bytes), file permission 0600
- **API binding**: 127.0.0.1 only — not exposed to network

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Runtime | Electron 44 + electron-vite |
| Database | better-sqlite3 (WAL mode) |
| UI | React 19 + Tailwind CSS 4 |
| Timeline | Custom HTML/CSS swim-lane (zero dependencies) |
| Screenshot capture | electron `desktopCapturer` + SHA-256 dedup (hash-suffix key) |
| Terminal | node-pty + @xterm/xterm; asciinema `.cast` recording per pane |
| DNS logging | mitmproxy DNS mode with the RedLog addon (started by the operator) |
| Config | js-yaml |
| i18n | Custom React context |
| Build | electron-builder |
| AI integration | Optional local transcripts + shell hooks + HTTP API |

## Development

Building from source is for contributors and for platforms without an
installer (Intel Macs). Use Node 22 (22.14 or later for Node-API 10): `.nvmrc`
names the line, CI reads the same file, and `engines` in `package.json` makes
`npm install` warn on any other.
`better-sqlite3` ships a Node-API prebuild shared by Node and Electron.
Building native modules from source requires Python 3 and a C/C++ toolchain.

```bash
npm install            # not `npm ci`: see below
npm run dev            # run the app with hot reload
npm run build          # production build of main + renderer
```

Use `npm install`, as CI does. `npm ci` refuses a lock file written by another
npm major when the two disagree about optional peer packages, and stops with
"package.json and package-lock.json are not in sync". The dependency versions
are the lock file's either way.

If `npm run dev` stops with `Electron uninstall`, the install skipped Electron's
download step (for example `npm install --ignore-scripts`): run
`node node_modules/electron/install.js`. A built-in terminal that opens but
fails with `posix_spawnp failed` lost the execute bit on node-pty's
`spawn-helper`; RedLog restores it the first time a terminal starts, or run
`chmod +x node_modules/node-pty/prebuilds/*/spawn-helper`.

### Packaging

```bash
npx electron-builder --mac      # DMG + zip, arm64 (Intel Mac: add --x64)
npx electron-builder --win      # NSIS installer
npx electron-builder --linux    # DEB installer
```

Built artifacts go to `dist/`. Tagged releases are built by
[`.github/workflows/release.yml`](.github/workflows/release.yml), which also
publishes `SHA256SUMS.txt`.

## Release notes

Per-version summary lives in [`CHANGELOG.md`](CHANGELOG.md); full commit
messages via `gh release view v0.6.x`.

## License

MIT

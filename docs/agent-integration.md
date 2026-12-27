# RedLog AI Agent Integration

> **Status:** current  
> **Scope:** recording local AI agent transcripts and the agent-facing API  
> **Last verified:** not re-verified in this pass

RedLog records supported local AI transcripts separately from terminal commands.
Start with Claude Code, then Codex; each capture integration is optional and
requires project permission. No model API call is needed to record a transcript.

## Integration Architecture

```text
Authorized AI transcript → per-tool adapter → RedLog
Connected terminal      → shell adapter    → RedLog
Explicit observations   → HTTP API         → RedLog
```

## How AI conversations are recorded

| Source | Records | Setup |
|---|---|---|
| Claude Code / Codex local transcript | Supported user messages, AI replies, tool inputs and tool results | Install that capture integration, choose project working directories, explicitly enable new conversations |
| Connected interactive shell | Commands, exit codes, duration and available bounded output | Install the matching shell adapter and verify command/output delivery |
| HTTP API | Explicit markers, observations and supported control actions | Configure the calling tool with the local authenticated API |

A terminal hook does not capture the AI conversation and does not guarantee
that non-interactive shells spawned by an AI tool load it. AI tool results are
source-reported output, not independent proof from the terminal recorder.
Do not rely on the AI remembering to submit API events as the primary record
of its conversation.

## Set up capture — do this first

RedLog captures **nothing** until a source is wired up. Being open is not enough. The Dashboard shows a **Capture Health** card; if it says *"Recording nothing"*, none of the below is active. Set these up at the start of every engagement:

| Source | Covers | How | Only while RedLog open? |
|---|---|---|---|
| **Agent transcript tailer** *(optional)* | New supported Claude Code or Codex transcript content: user/assistant messages and tool calls/results. Thinking is optional and only when present in the source. | Install one integration from Settings ▸ Plugins (the **Install on the Plugins page** button on its row in Settings ▸ AI agent capture opens it), then on Settings ▸ AI agent capture add allowed working directories and enable it for this project. Each tool is uninstalled by default. | Yes |
| **Shell hook** | Every command in *your own* terminal (nmap, ffuf, nuclei…): command, exit code, duration, cwd; ordinary Bash/Zsh commands also have bounded output, with native/interactive exceptions | Dashboard **Capture Health ▸ Install shell hook** (or Settings ▸ Commands & terminal), then open a new terminal | Yes — with RedLog closed it saves nothing (see below) |
| **mitmproxy (HTTP)** | HTTP/S traffic (the main source for web bounties) | `mitmdump -s /path/to/redlog/hooks/mitmproxy-addon.py` and route your browser through it (or use the one-click Proxied Browser) | Yes |
| **mitmproxy (DNS)** | DNS queries + responses; useful when target resolution matters (subdomain takeover, DoH bypass checks) | `mitmdump --mode dns@5353 -s /path/to/redlog/hooks/mitmproxy-addon.py` — point the target at 127.0.0.1:5353. Root required for port 53. | Yes |
| **RedLog terminal** | Commands run inside RedLog's own terminal pane, **with output** (asciinema `.cast`) | Built in, always on | — |
| **Browser console (CDP)** | `console.error`/`warn`/`log` + uncaught exceptions from every open tab | Enabled automatically once you launch Chrome through the Proxied Browser (read over a private pipe; no debugging port is opened) | Yes |
| **File watcher** *(optional)* | File create/modify/delete in operator-defined paths | Its own switch in Settings ▸ Other capture sources, off by default; add absolute paths. | Yes |
| **Process spawn tree** *(optional)* | Every process spawned/exited on the box (macOS + Linux) | Its own switch in Settings ▸ Other capture sources, off by default. RedLog and its subprocesses are auto-filtered. Windows: not yet supported. | Yes |

**Three things that trip people up:**

1. **Check output separately from command metadata.** Ordinary Bash/Zsh output is bounded; native exceptions and PowerShell need their applicable output source. See [What records output](#what-records-output).
2. **AI capture needs installation AND project permission.** An empty working-directory list records nothing. Existing sessions start at the end observed on connection; history is not silently imported.
3. **Hooks only record while RedLog is running with a project open.** They read `~/.redlog/api-port` and `api-token`; RedLog leaves both in place when it quits. With RedLog closed or no project open, a command is not recorded: `~/.redlog/active-identity.json` exists only while a project is open, and without it the hook saves nothing and prints a `[redlog] …` notice once per shell. If RedLog was killed or crashed with a project open, that file stays and the hook keeps each command's text, not its output, in `~/.redlog/pending` for replay (up to 5000 files). Nothing is logged if you forgot to open the project.

**Verify capture is live:** run a command in your terminal, then check the Dashboard's Capture Health card (or `redlog-cli status` → `capture`) — the shell hook source should flip to *active*.

### AI project working directories

Each tool has an independent capture integration.

1. Install the capture integration for the desired tool with the **Install integration** button on the tool's row in **Settings ▸ AI agent capture** (it is also on the tool's page in **Settings ▸ Plugins**). This does not install the AI tool or contact a model.

Then, in **Settings ▸ AI agent capture**:

2. Add the engagement's working directories with the folder picker.
3. Explicitly enable recording for this project. Adding/removing directories disables capture until enabled again.

Session metadata is inspected first to determine cwd. Only sessions whose source supplies an allowed cwd are read for capture. Missing cwd, other working directories and uninstalled/disabled sources are refused. A `.redlog-app-root` marker and shared `excludedPaths` remain exclusions; they never grant access. There is no global watch-path API that can grant AI capture permission.

Enabling begins a new capture boundary. Existing JSONL sessions start at their end when connected; subsequent bytes are preserved in the project sidecar. Files created after activation can be read from their start. Disabling stops primary and auxiliary watchers. Uninstalling removes only managed integration files and preserves recorded evidence. Reinstalling requires explicit project activation again; saved permissions are bound to the former installation.

**Verify AI capture is recording:** in a working directory that is added and enabled for the tool, send the agent a message. Then open **Activity**, choose **AI conversations**, and look for that message's text. A time under **Last received** on **Settings ▸ AI agent capture** is not the check: the `transcript_capture_started` marker, which RedLog writes when it starts following a conversation, sets it before any message is recorded.

Source locations supported by the current adapters:

| Tool | Source |
|---|---|
| Claude Code | `~/.claude/projects/` JSONL |
| Codex | `~/.codex/sessions/` JSONL |

These are on-disk source formats, not a guarantee of every vendor version, web/desktop conversation or hidden reasoning. Source settings can select a nonstandard transcript directory. Defaults honor absolute CLAUDE_CONFIG_DIR (projects/) and CODEX_HOME (sessions/); an explicit project source directory takes precedence. Changing it stops capture until the project is explicitly enabled again. The source directory is separate from allowed working directories. Agent tool results are source-reported evidence; they do not prove that an arbitrary command was independently observed by the shell recorder.

### What records output

These sources can record command output; a PTY stream does not imply separately captured stdout/stderr:

| Source | Output recorded |
|---|---|
| Ordinary Bash/Zsh commands in a connected shell | Bounded automatic output as one merged terminal stream in `stdout`, marked `stdout_stderr: "merged"` (rows recorded before #849 carry separate `stdout` and `stderr`); native/interactive exceptions remain metadata-only |
| RedLog's built-in terminal | PTY output, as an asciinema `.cast` per pane (per-command and full-session replay) |
| `redlog-run <cmd>` in a hooked shell | Capped, separated stdout/stderr in that command's `command_end` |
| `redlog-session` (macOS/Linux) | The full terminal session, bounded — see [external session recording](external-session-recording.md) |
| **Windows terminal output** (Settings ▸ Commands & terminal, Windows; off by default) | PowerShell sessions, via a `Start-Transcript` follower |

The shell adapter records command metadata for Bash, Zsh and PowerShell.
Ordinary Bash/Zsh commands can also record bounded output automatically.
PowerShell output uses its transcript integration; native exceptions such as
`nc`, editors and pagers intentionally retain their terminal behavior. Verify
the actual output source rather than treating an installed hook as proof.

## 1. Passive Capture

AI transcript capture and terminal capture are independent sources. Connect
the ones the engagement uses; neither silently enables the other.

### 1a. Claude Code — Agent Transcript Tailer (primary)

The optional transcript integrations capture newly written supported messages and tool calls/results from Claude Code and Codex. Only source-provided content is available; thinking blocks require a separate opt-in. They are not a substitute for shell output capture.

**Setup:** Install a per-tool integration from Settings ▸ Plugins, select allowed working directories in Settings ▸ AI agent capture, then explicitly enable it there for the project. No shell wrapper is required.

**What it captures:**

| Event type | Description |
|-----------|-------------|
| `agent.user_message` | User prompt text |
| `agent.assistant_message` | Assistant response text |
| `agent.tool_call` | Tool name + input (up to 100 KB) |
| `agent.tool_result` | Tool output (up to 100 KB) |
| `transcript_snapshot` | Cumulative SHA-256 of the sidecar file (emitted on 15 s idle or session close) |
| `transcript_compacted` | Emitted when Claude Code `/compact` runs |

**Sidecar files:** The tailer writes a copy of each session's events to `<projectDir>/agent-transcripts/<kind>-<session>-<activation>.jsonl`. A separate durable source-offset checkpoint locates the read position independently of retained sidecar bytes; restarting the same activation does not re-import history.

**Redaction:** `deepRedactStrings()` walks every string value; paths matching `.ssh/`, `.env`, `.aws/` suppress the output field entirely.

### 1b. Shell Preexec Hook (Universal)

Connects interactive Bash/Zsh shells through their lifecycle hooks. An AI tool's non-interactive subprocess is not guaranteed to load a shell profile; use the AI transcript integration for source-reported tool calls/results.

The installed integration uses a small adapter for each supported shell:
`shell-bash-hook.sh` and `shell-zsh-hook.zsh` contain only lifecycle handling;
both source `shell-common.sh` for transport, offline spool, project identity and
`redlog-run`. PowerShell keeps its language-native adapter while emitting the
same shell event fields. Fish, Nushell and cmd.exe are not currently advertised
as automatic-hook targets.

**Setup:**

```bash
# Add to ~/.zshrc
source /path/to/redlog/hooks/shell-zsh-hook.zsh

# Or add to ~/.bashrc
source /path/to/redlog/hooks/shell-bash-hook.sh
```

**What it captures:**

| Event | Timing | Fields |
|-------|--------|--------|
| `command_start` | Before command runs | command, shell, pid |
| `command_end` | After command completes | command, exit_code, duration_sec |

**How it works (zsh):**

1. `preexec` hook fires before each command — records the command text and start time
2. `precmd` hook fires after each command — records exit code and calculates duration
3. Events are sent to RedLog via HTTP API in the background (`curl ... &`)

**How it works (bash):**

1. `DEBUG` trap fires before each command
2. `PROMPT_COMMAND` fires after each command
3. Same event emission as zsh

**Output coverage:** Ordinary Bash/Zsh commands capture bounded output automatically, except the declared native/interactive classes. Use `redlog-run` explicitly when appropriate to stream stdout/stderr to the terminal while also
including capped, separated output in the `command_end` event. Interactive TUI
sessions should use RedLog's built-in terminal so the PTY is recorded.

**Performance:** Event delivery has short connection and request deadlines. If
RedLog is unavailable, metadata is spooled locally; `redlog-run` still executes
the wrapped command normally.

## 2. HTTP API

Direct REST API for scripts and custom agents. Runs on `127.0.0.1`, port 6660 by default; Settings, About, *Local API and command-line tool* moves it, and `~/.redlog/api-port` always names the current one.

The CLI is available from a repository checkout (`node cli/redlog-cli.js`); the installed app does not include `cli/`. The CLI reads the token and port files below; `REDLOG_TOKEN` / `REDLOG_PORT` do not override them.

### Authentication

```bash
PORT=$(cat ~/.redlog/api-port)

# The token goes to curl as a config on stdin (`-K -`). `-H "Authorization:
# Bearer …"` would put it in the argument list that `ps` shows to every user
# on the host.

# GET request
curl -K - http://127.0.0.1:$PORT/api/status <<EOF
header = "Authorization: Bearer $(cat ~/.redlog/api-token)"
EOF

# POST request
curl -K - -X POST http://127.0.0.1:$PORT/api/marker \
  -H "Content-Type: application/json" \
  -d '{"title":"Finding","notes":"What was found and where"}' <<EOF
header = "Authorization: Bearer $(cat ~/.redlog/api-token)"
EOF
```

### Request contract

Use the [REST API reference](api-reference.md) for the supported routes and
request fields. Unknown JSON fields return `400`. The event payload in
`data` accepts source-specific fields. Invalid or refused events return an
error to the caller without marking capture as failed.

Search accepts text and documented structured conditions. An unquoted
`status:500` returns `400`. Use HTTP history or HAR
export for HTTP status codes.

Bundle export takes no filters. HAR export accepts `since`, `before`,
`target_id` and `limit`. Unsupported export fields return `400`. Both exports
apply the project's personal and local traffic policy.

## Config Profile Sharing

Export your project config for team sync:

```bash
# In RedLog UI: Settings ▸ Project & scope ▸ Export profile
# Produces a YAML file like:

# redlog-profile-my-pentest.yaml
version: 1
engagement:
  id: client-pentest-q3
  name: "Client Pentest Q3"
scope:
  warnOnViolation: true
  targets:
    - "192.168.1.0/24"
    - "*.example.com"
network:
  vpnIPs:
    - "10.8.0.0/24"
```

Team members import this when creating a new project:
- **Project Picker** → New project → Import Profile. Only scope targets, exclusions, `warnOnViolation` and the safe/exposed IP lists are taken from the file; a later import replaces an earlier one, and a file with a wrongly-typed field is refused with the field named.

## Proxied Browser

The Dashboard's **Launch capture browser** button starts a Chromium-based browser wired up for capture in one click:

| Flag | Why |
|---|---|
| `--proxy-server=<your proxy>` | mitmproxy sees the traffic, so it lands in the timeline as `scanner` events |
| `--proxy-bypass-list=<-loopback>` | Chrome bypasses the proxy for localhost by default — this re-enables capture for local targets |
| `--remote-debugging-pipe` | RedLog reads navigation and the console over the browser's own pipe. No TCP port is opened, so no other program can find or drive the browser (#99). Setting `cdpPort` to `0` leaves the pipe off too |
| `--user-data-dir=<project>/browser-profile` | Project-local profile, so none of this touches your daily browsing |
| `--ignore-certificate-errors` | Required for mitmproxy's interception cert |

Launching logs a `system` event with `subtype: browser_launched` recording the binary, proxy, how RedLog reads it, and pid — so the report shows exactly which browser instance produced the captured traffic. The browser is terminated when RedLog quits.

`cdpTransport` is what the browser answered, not what was configured. RedLog sends `Browser.getVersion` on the pipe and waits up to 10 seconds:

| Browser | `cdpTransport` | Also recorded | Screen |
|---|---|---|---|
| Answers | `pipe` | `cdpProduct`, the product string (e.g. `Chrome/158.0.8127.108`) | "Browser launched through proxy" |
| No answer in 10 s | `none` | `cdpReason: no_answer` | Warning: browser opened, not recorded |
| `cdpPort` is `0` | `none` | `cdpReason: disabled` | "Browser launched through proxy" (your choice) |
| Process ends before answering | no event | — | Launch failed |

A browser that answers only after the 10 seconds is not read until it is relaunched. Chrome 136 and later does not accept remote debugging on its default profile, so with `isolateProfile: false` the no-answer row is the expected result there unless `extraArgs` names a `--user-data-dir`. A browser that is already open takes the launch over and the new process exits, which is the last row.

Configure under Settings ▸ Browser & HTTP capture, or in `config.yaml`:

```yaml
browser:
  binary: ""                        # blank = auto-detect Chrome/Chromium/Brave/Edge
  proxy: "http://127.0.0.1:8080"    # blank = no proxy flag
  cdpPort: 9222                     # a Chrome you start yourself, for QuickMarks; 0 = no pipe to the capture browser and no port read
  isolateProfile: true
  ignoreCertErrors: true
  startUrl: ""
  extraArgs: []
```

## Evidence Chain & OpenTimestamps

The `events` table is a SHA-256 hash chain (every row's `hash` covers the previous row's). Once an hour RedLog submits the chain head to three public OpenTimestamps calendars, producing receipts stored in `chain_anchors`. Anyone with a receipt can later prove the chain existed at that time — without touching your machine.

Agents should call `POST /api/anchors` right before ending a session so anything done in-session is timestamped in-session (don't wait for the hourly loop).

Details, threat model, and verification workflow: [docs/audit-trail.md](audit-trail.md).

## Recommended Setup

For maximum coverage with minimal friction — **connect the applicable passive sources, then add explicit observations** (see [Capture priority](#how-ai-conversations-are-recorded)):

1. **Install the shell preexec hook** in `~/.zshrc` — records connected interactive shell commands. AI subprocesses may not load it.
2. *(Optional)* **Install the desired AI capture integration**, add its project working directories and explicitly enable it.
3. **Add the mitmproxy addon** if you're proxying traffic — passive HTTP capture.
4. **Install the [redlog-pentest skill](skills/redlog-pentest.md)** — guides the agent to use the API for what hooks can't do (markers, scope checks, anchoring).
5. The former Settings ▸ Operator Tokens workflow has been removed; use the current project operator identity.

This gives you:
- Passive capture from the sources actually connected
- Agent-initiated markers and scope checks (API / shell functions)
- Team-shared scope configuration (profiles)
- Per-operator attribution + Bitcoin-backed integrity anchoring


Pause omits new AI originals from both the event log and raw sidecar; resume
skips bytes already present at that boundary. A metadata-only capture gap
records the omission. In AI source settings, expand Conversations to stop one
session or explicitly allow new content. Exclusions persist per project and
provider; allowing again does not import the excluded period. Working-directory
authorization does not classify prompts or hide a tool's reads outside that
directory.

After an app update, an intact older optional package offers Update integration
in the source row; it cannot execute until updated. Unknown or modified files
remain refused and available for inspection. Installing/updating never grants
a new project authorization. The separate installation records live alongside
the user plugin directories and are not captured evidence.

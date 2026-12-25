# RedLog Plugin Development

> **Status:** current  
> **Scope:** the plugin manifest and what a plugin may add  
> **Last verified:** 2026-12-25 at `main@b89049cc`: the manifest checks, the hash, the trust states, where capture entries are listed and which contributions wait for approval, against `src/core/plugins/` and the Settings pages. The worked AI-agent example below was not re-run

RedLog is extensible through **plugins** — directories with a `plugin.json`
manifest that add capture integrations, detection rules, event types and
terminal profiles. Agent-operable plugin tools have been removed. Claude Code
and Codex capture is not a plugin you write: it ships as two official packages
(`optional-plugins/`), installed from **Settings ▸ AI agent capture** or
**Settings ▸ Plugins** (see [Agent integration](agent-integration.md)).

Not planned (owner, 2026-12-25): a plugin registry, a plugin updater and the
Trust Diff rollback that [#177](https://github.com/guan4tou2/REDLOG/issues/177)
proposed. Built-in rule packs and local declarative JSON plugins are the model
([MASTER-BACKLOG §三](records/2026-12-24/MASTER-BACKLOG.md)). What remains of
#177 is read-only detection of the tools already on the machine. This page
describes only what is on `main`. This guide covers the manifest format,
every contribution type, the code contract for privileged plugins, and the
trust/security model that keeps an audit tool from running code it shouldn't.

- [Trust tiers (read this first)](#trust-tiers)
- [Plugin layout](#plugin-layout)
- [Manifest reference](#manifest-reference)
- [🟢 Declarative contributions](#-declarative-contributions)
- [🔴 Privileged code contributions](#-privileged-code-contributions)
- [The trust gate](#the-trust-gate)
- [Installing & managing plugins](#installing--managing-plugins)
- [What can be a plugin (and what can't yet)](#what-can-be-a-plugin)

---

## Trust tiers

RedLog's whole job is to produce a **tamper-evident** record of an engagement.
So plugins are split by how much they can affect that record:

| Tier | What it contributes | Runs code in RedLog? | Can it subvert the evidence log? |
|------|--------------------|----------------------|----------------------------------|
| 🟢 **declarative** | loot/redaction/target patterns, event types, capture scripts | **No** — data the app reads, or scripts *you* run that only reach the authenticated HTTP API | **Not by itself.** The data cannot. A capture script that RedLog installs into your shell or Claude Code settings can: from then on it runs as you, outside RedLog, with your access to the files under `~/.redlog`, the evidence log included. That is why such a plugin waits for your approval (below) |
| 🔴 **privileged** | `tailers` (bundled plugins only; no bundled plugin declares one on `main`) | **Yes** — in the main process, only after you grant trust | Yes — it is not isolated, which is why only bundled plugins may contribute it |

A plugin is 🔴 **only** if it contributes code, and the only code contribution is
`tailers`. (`exporters` and `monitors` are refused — see below.)
Everything else is 🟢 and loads automatically, with two exceptions that are not
code RedLog runs, and that wait for your approval like a 🔴 plugin does:

- a plugin declaring [`terminalProfiles`](#terminalprofiles--tell-the-terminal-adapter-how-to-treat-a-tool),
  because a profile decides what the shell records;
- a plugin with a [`capture`](#capture--a-capture-integration-like-the-built-in-hooks)
  entry whose `installMethod` is anything but `manual`, because RedLog would put
  that hook in your shell startup file or in Claude Code's settings.

Until you trust such a plugin (see [the trust gate](#the-trust-gate)), the
parts that wait for approval do not take effect: its `tailers`, its terminal
profiles, its installable capture hooks and (for a user plugin) the commands
in its manual steps. **Trust does not hold back the rest.** Its loot patterns,
redaction entries, command tags, target extractors and event types apply as
soon as it loads, also while it shows NEEDS CONSENT (`src/core/plugins/index.ts`
`applyAll`).

---

## Plugin layout

```
my-plugin/
  plugin.json           # required manifest
  hooks/
    capture.sh          # 🟢 capture script (optional)
  code/
    tailer.js           # 🔴 bundled-only tailer module (optional)
```

Plugins are discovered from two roots:

- **User:** `~/.redlog/plugins/<id>/`  ← drop your plugin here
- **Bundled:** `<RedLog resources>/plugins/<id>/` (first-party plugins)

A bundled plugin's id is reserved. A user plugin that declares one (or a
folder named after one whose manifest cannot be read) is not loaded: it is
listed in Settings ▸ Plugins as an error, "id … is reserved by a built-in
plugin", so you can find and remove it, and the bundled plugin keeps running.

Every path referenced in the manifest must stay **inside** the plugin directory
(no `..`, no absolute paths) and must exist, or the plugin fails to load.

---

## Manifest reference

```jsonc
{
  "id": "my-plugin",            // required — lowercase kebab, 2–64 chars, unique
  "name": "My Plugin",          // required — display name
  "version": "1.0.0",           // required — semver
  "description": "…",           // optional
  "author": "your-handle",      // optional
  "homepage": "https://…",      // optional
  "redlogApi": 1,               // required — plugin API version you target
  "contributes": { … },         // required — see below
  "capabilities": ["…"],        // 🔴 only — labels shown in the trust dialog; not enforced
  "signature": "…",             // optional — parsed, never verified
}
```

`redlogApi` is checked against the RedLog build. Current API version: **1**.
A manifest one version ahead (2) still loads its declarative parts, and unknown
contribution keys are ignored; a code plugin at version 2 is refused. Two or
more versions ahead is rejected.

`capabilities` are recorded and shown when you review the plugin; nothing
limits the code to them. `publisher` and `signature` are read and not used:
there is no publishing, signature check or marketplace.

---

## 🟢 Declarative contributions

All of these are pure data. They never run code inside RedLog. They load
automatically, except the two that wait for your approval (see
[Trust tiers](#trust-tiers)).

### `lootPatterns` — teach the loot detector new secret formats

```jsonc
"lootPatterns": [
  { "type": "acme_session", "pattern": "ACME-[A-Z0-9]{16}", "confidence": "high" },
  { "type": "corp_jwt", "pattern": "corp_eyJ[\\w-]+\\.[\\w-]+", "confidence": "medium", "flags": "i" },
  { "type": "corp_cookie", "pattern": "corp_sid=([a-f0-9]{32})", "group": 1 }
]
```

`pattern` is a JS RegExp source (the `g` flag is always applied; add others via
`flags`). Matches surface as `loot` events, exactly like the built-in patterns.
Invalid regexes are skipped, not fatal.

The **value** of a match is the whole match unless `group` names a capture
group. The value is what redaction masks in the source event and what
identifies the secret: the same value on the same target is recorded once,
the same value on another target again, and every occurrence is masked. A
pattern that can match the empty string is tolerated (empty matches are
skipped).

User plugin patterns run in a worker thread with a time bound (bundled rules
do not): all of a plugin set's rules together get 250 ms per scanned text. A rule
still running when time is up — typically catastrophic backtracking such as
`(a+)+$` — is **stopped**: it no longer runs, so it no longer masks what it
would match, and the Loot detection group in Settings ▸ Data rules and retention
marks it. Reloading the plugin gives it a fresh start. Anchor
patterns on a literal prefix and avoid nested quantifiers.

### `redaction` — add deny entries

```jsonc
"redaction": {
  "denylist": ["/CORP_[A-Z0-9]{20,}/"]   // /…/ = regex, otherwise substring
}
```

Merged **additively** on top of the engagement's redaction rules; removed when
the plugin is disabled. A plugin can only add to what is masked: `allowlist` is
not accepted from a plugin, and a manifest that declares one fails to load.
Letting a value through is the operator's setting.

### `targetExtractors` — pull targets from bespoke tooling

```jsonc
"targetExtractors": [
  { "cmd": "^acme-scan\\s", "extract": "--target\\s+(\\S+)" }
]
```

A matching regex row supplies its target from capture group 1 of `extract`
(or the whole match). RedLog discards a result containing shell expansion or
glob characters, quotes, or whitespace.

User rules match the whole shell line first. If no user rule supplies a valid
target, RedLog checks each simple command in order after removing shell prefixes,
assignments, and redirections. User rules have priority within each simple
command, and the first matching bundled row takes precedence over the URL
fallback for that command. The first simple command that supplies a valid
target wins.

User `cmd` and `extract` patterns also receive page addresses from the browser
connector. They run in a worker thread
with the same time bound as loot patterns: all of a plugin set's rules together
get 250 ms per text. A rule still running when time is up is **stopped** and no
longer runs; the others carry on, and reloading the plugin gives it a fresh
start. Anchor on a literal prefix and avoid nested quantifiers. A strategy's
`param` is a flag name and is matched literally, not as a pattern.

### `commandTags` — stamp fields onto shell events when a pattern matches

```jsonc
"commandTags": [
  { "name": "mitre:nmap",       "match": "^nmap\\b",         "stamp": { "mitre_ttp": "T1046",     "technique_tool": "nmap",   "technique_category": "recon" } },
  { "name": "mitre:mimikatz",   "match": "mimikatz",        "flags": "i",
    "stamp": { "mitre_ttp": "T1003.001", "technique_tool": "mimikatz", "technique_category": "cred_access" } },
  { "name": "mitre:hashcat",    "match": "^(hashcat|john)\\b","stamp": { "mitre_ttp": "T1110.002", "technique_category": "cred_access" } }
]
```

For every `shell.command_start` event, each pattern is tested. First-match-wins
per field — an earlier pattern can shadow a later one for the same key. The
`stamp` object's keys are free-form; reserved names that downstream tooling
(Ghostwriter, VECTR) understands are `mitre_ttp`, `technique_tool`, and
`technique_category`, but you can add your own for org-specific pipelines.

`match` runs on every shell command under the same time bound as `targetExtractors`
above: a pattern that overruns is stopped and the others carry on.

**Why this is a plugin instead of a core feature:** ATT&CK tagging is opinionated,
tool lists go stale, and most mature shops let a SIEM (ELK, Splunk, Chronicle)
do the tagging with richer context. RedLog ships **no** commandTags out of the
box — install one (or write your own, or leave the shell events raw and tag
them downstream).

### `eventTypes` — label and colour an `agent_type` on the timeline

```jsonc
"eventTypes": [
  { "agentType": "acme_scan", "label": "ACME Scan", "lane": "scanner", "color": "#7c3aed", "icon": "🔭" }
]
```

Pure rendering metadata — it never changes how events are recorded or chained. It does **not** make a new `agent_type` postable: `POST /api/events` accepts only a fixed set of types (for example `external`, `scanner`, `agent`, `shell`), and answers 403 to anything else, including an `acme_scan` declared here. An external producer sends an allowed `agent_type` with its own `subtype` (e.g. `{"agent_type": "scanner", "data": {"subtype": "acme_scan", …}}`); `eventTypes` only styles rows whose `agent_type` is already being recorded.

### `terminalProfiles` — tell the terminal adapter how to treat a tool

```jsonc
"terminalProfiles": [
  {
    "id": "ligolo",                       // lowercase letters, digits, hyphens; unique in this plugin
    "name": "Ligolo-ng",                  // one short line, no colon
    "mode": "pty",                        // 'native' | 'pty' | 'relayed'
    "executables": ["ligolo-proxy"],      // bare command names, at most 16
    "reason": "Brings its own PTY"        // why this mode, one line
  }
]
```

The same shape as the tool profiles in `hooks/command-class.json`. A `pty` tool
is recorded through a PTY, a `native` one is left alone (editors, full-screen
tools, anything you suspend), a `relayed` one has its output captured. RedLog
validates each profile, prefixes its id with the plugin's (`<plugin-id>/ligolo`),
and writes `~/.redlog/terminal-profiles.json`, which the shell adapters read
next to the operator's `~/.redlog/command-class.json`. The operator's own
`redlog class add` still decides last.

A plugin that declares `terminalProfiles` waits in Settings ▸ Plugins until you
approve it, even though it ships no code: a profile can stop a tool being
recorded (`native`) or wrap it in every new terminal (`pty`), so a manifest
dropped into `~/.redlog/plugins/` cannot set one unasked. Until you approve it,
and again after any change to its manifest, it contributes no profile. The
approval dialog lists each profile that would take effect (the tool, its
commands, what happens to them, and your plugin's `reason`), so write the
`reason` for the person approving it. Other plugins that ship no code stay
active from the start, and a plugin with an empty `terminalProfiles` list has
nothing to approve. A third-party plugin that also declares a `tailers` module
can be approved for its profiles; the tailer still does not run.

If RedLog cannot rewrite `~/.redlog/terminal-profiles.json` (the file is held
open by another program, say), Settings ▸ Plugins says so, and new terminals
may still apply the profiles from before until the next successful reload.

A profile that fails is refused whole and named under the plugin in Settings ▸
Plugins; the rest load. These are refused:

- an id or name that does not fit the shapes above, or a duplicate id;
- an executable that is not a bare command name (`a;b`, `a b`, `/usr/bin/x`);
  the `pty` wrapper pastes the name into shell source;
- a name the adapter itself runs, in any mode: `sudo`, `env`, `python3`, `curl`,
  `rm`, `echo` and the rest of the list in `ADAPTER_RESERVED`
  (`src/core/terminal-profiles.ts`);
- a command in the shipped `native` or `pty` default lists, in a different mode
  (`nc`, `ncat`, `stty`, `socat`, …). Repeating the shipped mode is fine; changing
  a default is the operator's call, with `redlog class add`;
- more than 32 profiles in one plugin.

When two profiles disagree on a command, the one that already had it keeps it:
a plugin installed later does not take `vim` from the bundled Vim profile, and
the clash is shown in `redlog class list`. Two plugins that arrive together
cancel out and the command stays relayed until the operator chooses. A plugin
that is removed or disabled gives its commands back at the next load.

A shell already open does not wrap a program that became `pty` after it
started: the class list says so, and that command is recorded as metadata only
(`capture_reason: no-pty-wrapper`) until a new terminal.

### `capture` — a capture integration (like the built-in hooks)

```jsonc
"capture": [
  {
    "id": "acme-cli",
    "name": "ACME CLI",
    "description": "Capture commands run through acme-cli",
    "agentType": "shell",
    "requires": ["acme-cli"],           // any-of; used for availability detection
    "requiresAll": ["node"],            // optional; every one must be on PATH
    "platforms": ["darwin", "linux"],    // optional; omitted = all hosts
    "hookFile": "hooks/acme-wrapper.sh",
    "installMethod": "manual",          // 'shell-source' | 'claude-settings' | 'manual' — anything else fails the plugin
    "manualSteps": [
      { "label": "Wrap the CLI so RedLog captures each call", "command": "\"{hookFile}\" --help" }
    ]
  }
]
```

Plugin capture entries are listed in **Settings ▸ Other capture sources ▸
External capture sources**, not beside the built-in shells. That list has no
install control on `main`: a `manual` entry shows its steps, and a
`shell-source` or `claude-settings` entry shows only how to remove what is
installed. An entry that RedLog would install (anything but `manual`) waits
until you approve the plugin in Settings ▸ Plugins, at its current content: the
approval is pinned to the manifest and to the hook file's bytes, so a changed
hook asks again. When a step of a user plugin has a `command`, the plugin waits
for approval too (a bundled plugin is not asked; if its content changes the row
says so): until it is approved, its
row in Settings ▸ Other capture sources says so and shows no commands, and the
approval dialog lists the commands it covers. A command is shown only while
the plugin's content is still the approved content, checked again each time
it is shown; if the hook file changes, the commands disappear and the plugin
shows **CODE CHANGED** until you approve again. Use the `{hookFile}` placeholder
in `manualSteps` — RedLog fills in the absolute path of the file the approval
pinned. The capture id is namespaced as `<plugin-id>.<id>`.

When the capture is unavailable, Settings names the commands from `requiresAll`
and `requires` that are not on PATH. Nothing is read from `description`.

`platforms` accepts `darwin`, `linux`, and `win32`. Settings groups inapplicable
sources under Other platforms without execution steps. A producer that is
actually running remains visible in the main list even if its manifest names
a different platform; this is presentation metadata, not an ingest permission.

A capture script only records **while RedLog is open** — it reads
`~/.redlog/api-port` and `~/.redlog/api-token` and POSTs to the local API. It is
out-of-process: through the API it can append events like any client, but cannot
change existing events or the chain. It is still a script that runs as you, so
what it can do to files on disk is what you approve when you install it. See
[`examples/plugins/recon-pack`](../examples/plugins/recon-pack) for a full one.

#### Wrapping a new AI agent (the practical guide)

Every dedicated agent hook trades context for coverage. Pick the highest tier
the agent gives you:

| Tier | When | Effort | Context you get |
|---|---|---|---|
| **A. Native hook API** | Agent exposes hook events (Claude Code's `PostToolUse`) | Low | session_id, tool name/input/output, transcript path |
| **B. SHELL wrapper** | Agent lets you override the shell it spawns (Codex `SHELL=…`) | Medium | full command line, exit code, cwd, agent name |
| **C. Fallback: shell hook** | Agent just execs Bash and doesn't tell you it did | None (already covered by `shell-*` built-ins) | command + exit code; no agent attribution |

Only bother writing a plugin for **A** or **B**. If the agent gives you
nothing, the built-in `shell-zsh` / `shell-bash` already catches its output —
just with the caller unknown.

##### Choosing an installMethod

The `installMethod` field decides how RedLog wires the hook into the operator's
environment:

- **`claude-settings`** — writes into `~/.claude/settings.json`'s `hooks` block.
  Only usable when the target agent reads that file. Currently Claude Code is
  the only one; if a new agent adopts the same convention, this will Just Work
  for it too. Uninstall removes only the hook command RedLog wrote, never an
  entry the operator added.
- **`shell-source`** — copies the hook to `~/.redlog/<name>` and appends a
  `source …` line to `shellRcFile` (default: `.zshrc` when `$SHELL` contains zsh, otherwise `.bashrc`). Fires on every shell
  command; use it for wrappers whose entry point IS the shell. `installTarget` is
  the file name only (`acme-hook.sh`; default: the hook file's own name): a bare
  name ending in `.sh`, `.zsh` or `.bash`, with no folder, written directly inside
  `~/.redlog`. `shellRcFile` is one of `.zshrc`, `.bashrc`, `.bash_profile`,
  `.profile`. A value outside these makes the plugin fail to load, with the
  field named; RedLog does not rewrite it.
- **`manual`** — RedLog just prints the setup steps and lets the operator
  paste them. Use for anything that needs manual `SHELL=…` env exports,
  custom systemd units, or agent-specific config edits.

##### Hook script contract

Whichever tier you're in, the hook eventually POSTs one JSON object per event
to `http://127.0.0.1:${port}/api/events`. Minimum shape:

```jsonc
{
  "agent_type": "agent",           // or "shell" if command-line grade
  "data": {
    "subtype": "external_tool",  // free-form; group in the timeline
    "command": "sed -i s/a/b/ foo",
    "output_preview": "…truncated…",
    "session_id": "…",             // if the agent gives you one
    "cwd": "/path/to/engagement",
    "tool": "shell",
    "wrapper": "external-agent"             // your plugin id
  }
}
```

Port + token live at `~/.redlog/api-port` and `~/.redlog/api-token`. Curl
timeouts must be short (`--connect-timeout 1 --max-time 2`) so a paused or
gone RedLog doesn't wedge the agent's tool loop.

Read the current shell adapter and wrapper patterns:

- [`hooks/shell-common.sh`](../hooks/shell-common.sh) — shared transport,
  redaction gate, recording-state check, and spool behavior for POSIX shells.
- Official AI transcript integrations use `src/core/plugins/official-agents.ts` for explicit local installation and `agent-capture-policy.ts` for per-project permission. They do not inject a shell wrapper.

##### Testing your plugin

1. Drop the plugin dir under `~/.redlog/plugins/`.
2. Restart RedLog (or click **Reload** in Settings ▸ Plugins).
3. The plugin should appear in Settings ▸ Plugins as **LOADED** (or **NEEDS
   CONSENT** if it waits for approval), and its capture entry under Settings ▸
   Other capture sources ▸ External capture sources.
4. Run your tool against a disposable local fixture and fire its configured hook.
5. Verify the events land via CLI or timeline:
   ```bash
   redlog-cli events --agent_type agent --limit 3
   ```

If nothing shows up: check RedLog is recording and a project is open, and
inspect your tool's own plugin-loading errors. A producer can post
`system.producer_heartbeat` (`subtype`, `producer`) so capture health sees it
alive; the bundled `pcap-capture` plugin sends one every 15 s. `hooks/redlog-send.sh`
is a ready-made sender for hook scripts.

---

## 🔴 Privileged code contributions

The only code contribution RedLog runs is **`tailers`** — a CommonJS module
exporting a `TailerAdapter`, which RedLog loads to follow an AI agent's
transcript files. Be clear about what that means:

- A tailer module is loaded into RedLog's **main process**. It is not isolated,
  and there is no capability boundary around it; it can reach whatever the main
  process can.
- For that reason tailers are accepted from **bundled plugins only**. A
  third-party plugin that contributes `tailers` stays privileged: its tailer
  never runs, it shows NEEDS CONSENT, and its declarative parts still apply.
- A bundled tailer is still gated by the trust flow below: pinned to a content
  hash and inert until you grant trust.
- No bundled plugin declares `tailers` on `main`. The Claude Code and Codex
  adapters are the official packages in `optional-plugins/`: they install into
  `~/.redlog/plugins/official-ai-claude-code` and `official-ai-codex` with a
  checksum and an install receipt, RedLog loads them through their
  `createAdapter` export, and what gates them is the project's AI capture
  authorization, not `trust.json`. A user folder with one of those names is
  shown as a conflict.

`exporters` and `monitors` are **refused**. Earlier versions documented them as
code that would run in an isolated, capability-scoped process with a `ctx` API.
That process ran nothing from v0.12 onward and was removed (Spec 027); a
manifest that contributes either is rejected with an error rather than loaded
and silently ignored. If you need to get data out of RedLog, use the export
formats or the local HTTP API — both run in RedLog itself and need no plugin
code.

---

## The trust gate

🔴 plugins, and the 🟢 plugins that wait for approval (terminal profiles, an
installable capture hook), are governed by a content-hash-pinned consent record
(`~/.redlog/plugins/trust.json`):

1. On load, RedLog computes a **content hash** over the manifest (id, version,
   `redlogApi`, contributes, capabilities) plus every code file it references
   and every capture `hookFile`.
2. A 🔴 plugin shows as **NEEDS CONSENT** until you review it in
   **Settings ▸ Plugins** and click **Review & trust**. The dialog lists the
   exact capabilities requested.
3. Granting pins the current hash + capabilities.
4. If the content later changes, the hash no longer matches → trust is
   automatically revoked and the plugin shows **CODE CHANGED** until you
   review again. Capabilities are part of the hash, so a manifest that asks
   for more also shows **CODE CHANGED**.
5. **Revoke trust** at any time; RedLog reloads its plugins and the plugin's
   contributions are removed. Nothing is killed: there is no isolated process
   (see above).

This means: shipping new code, or a manifest asking for more power, can never
silently gain execution — a human re-approves every material change.

---

## Installing & managing plugins

1. Copy your plugin folder to `~/.redlog/plugins/<id>/`.
2. Open **Settings ▸ Plugins** and click **Reload** (or restart RedLog).
3. 🟢 plugins are active immediately; toggle them with **Enable/Disable**.
4. 🔴 plugins, and 🟢 plugins with terminal profiles or an installable capture
   hook, show **NEEDS CONSENT** — **Review & trust** to approve them.

The panel shows each plugin's status and what it contributes; a privileged
plugin carries a "runs code" badge and lists the capabilities it requests.
`starter-pack`, `builtin-tools`, `c2-tailers` and `pcap-capture` are not listed
there unless they are disabled: the last two are run by the operator from
Settings ▸ Other capture sources ▸ External capture sources.

To try the examples:

```bash
cp -r examples/plugins/recon-pack ~/.redlog/plugins/
cp -r examples/plugins/codex-hook ~/.redlog/plugins/
```

---

## What can be a plugin

RedLog's extension points, and their tier:

| Extension point | Tier | Status |
|-----------------|------|--------|
| Capture integrations (hooks) | 🟢 | ✅ shipped (`capture`) |
| Loot / secret detectors | 🟢 | ✅ shipped (`lootPatterns`) |
| Redaction rule-packs | 🟢 | ✅ shipped (`redaction`) |
| Target extractors | 🟢 | ✅ shipped (`targetExtractors`) |
| Command taggers (MITRE / custom stamping) | 🟢 | ✅ shipped v0.6.15 (`commandTags`) |
| Event types + timeline lanes | 🟢 | ✅ shipped (`eventTypes`) |
| Terminal tool profiles (native / pty / relayed) | 🟢 | ✅ shipped (`terminalProfiles`) |
| Tailer adapters | 🔴 | ✅ shipped v0.8.2 (`tailers`, bundled only) |
| Exporters / reporters | — | ❌ refused (`exporters`) |
| Background monitors | — | ❌ refused (`monitors`) |
| Mappers | — | ❌ refused (`mappers`) |

**Deliberately NOT extension points:**

| Would-be extension | Why it lives outside RedLog |
|-----|-----|
| Report writers (Ghostwriter / HackerOne / Bugcrowd format) | External tools do this better with fuller context — RedLog's job is the audit log, not the report |
| STIX 2.1 / VECTR / adversary-emulation-plan export | Same — feed a downstream converter from the evidence bundle |
| Downstream ATT&CK correlation | A SIEM (ELK / Splunk / Chronicle) does this with more signal than a pattern list |

**Design principle:** anything that can be expressed as **data** (patterns,
rules, metadata) or as an **out-of-process script** stays 🟢. It needs no trust
unless it changes what is recorded or installs something on your machine
(terminal profiles, installable capture hooks, step commands), as listed under
[Trust tiers](#trust-tiers). Anything that must **run code inside
RedLog** is 🔴: it runs in the main process with no isolation, so it is accepted
from bundled plugins only, pinned to a content hash, and inert until a human
approves it — because in an audit tool, executing untrusted code against the
record is the exact risk the tool exists to prevent.

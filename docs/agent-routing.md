# Agents

> **Status:** current  
> **Scope:** which subagent to use in Claude Code sessions on this repository; not product documentation  
> **Last verified:** 2026-12-23 at `main@35b2c01e` (the model, effort and tools columns compared with the four definitions in `.claude/agents/`; the resolution order below was not re-checked against the docs)

Four subagents, one rule: **every one is pinned to a 5.5 model**, and nothing
here falls back to an older family. The main thread runs whatever model its
session was started with. The owner decided on 2026-12-11 to keep the four
definitions as they were ([ruling 92](records/2026-12-11/DECISIONS.md)), and on
2026-12-23 approved the turn limits, the git guard and two wording changes
below. The models and effort levels did not change; moving a pin to a newer
model needs a new decision.

| agent | model | effort | use it when | tools |
|---|---|---|---|---|
| `scout` | Haiku 5.5 | low | the answer is a fact to look up — grep, read a log, fetch a doc page | read-only |
| `worker` | Sonnet 5.5 | medium | the change is decided and mostly mechanical — implement, run a test loop, draft a PR body | read, edit, run, **no commit/push** |
| `reviewer` | Opus 5.5 | high | before a large change is pushed, or when a commit, PR or decision rests on a claim nobody has checked | read + run, never edits |
| `architect` | Opus 5.5 | xhigh | root cause has resisted two attempts, or a wrong design choice would be expensive | read + run, never edits |

`scout` is the one on Haiku: it only looks things up and cannot edit or run
anything, and its report is re-checked before it is relied on, so a miss costs a
second look rather than a wrong commit. Do not move `worker`, which loops on
failing tests, or the two Opus agents down to it.

The main thread decides when to spawn one. The test is whether it **saves main
context** or **gives an independent second view** — not whether it looks like
division of labour. A one-file read, or anything that needs the conversation's
context, stays on the main thread.

## Calling them — do not pass `model`

The models are pinned here by **full ID** (`claude-haiku-5-5`,
`claude-sonnet-5-5`, `claude-opus-5-5`). The `Agent` tool's own `model` parameter only takes the
aliases `sonnet` / `opus` / `haiku` / `fable`, and a per-invocation value is
resolved **before** the definition's — so passing one would override the pin
with whatever the alias currently resolves to. Pick the agent by
`subagent_type` and leave `model` out.

In the session logs of one Mac, 280 of 324 calls to these four up to 2026-12-07
passed `model`, so most `worker` runs were on the alias and not the pin. The 26
calls after that date passed none.

Resolution order, from the docs: per-invocation `model` → frontmatter `model`
→ `CLAUDE_CODE_SUBAGENT_MODEL` → the main conversation's model.

`effort` has no invocation parameter in the `Agent` tool, so the definition is
the only place it can be set. It overrides the session's effort but not the
`CLAUDE_CODE_EFFORT_LEVEL` environment variable — if that is set, it wins over
all of these.

The effort levels have not been compared on these models. Anthropic's guidance
for Opus 5.5 is to start at `medium` and keep `xhigh` for work with a measured
gain, so `architect` is the first to test, on the same tasks at both levels.

## Every agent has a turn limit

`maxTurns` is a backstop against a run that does not end, set above the longest
run recorded, so it would have cut none of them. API calls per run in the
session logs of one Mac, read on 2026-12-23:

| agent | runs | median | 90th percentile | longest | `maxTurns` |
|---|---:|---:|---:|---:|---:|
| `worker` | 144 | 38 | 122 | 302 | 320 |
| `reviewer` | 46 | 51 | 77 | 111 | 130 |
| `architect` | 18 | 100 | 157 | 243 | 260 |
| `scout` | 9 | 11 | 34 | 34 | 60 |

A run that stops at the limit is **capped**, not finished and not failed: read
what it left, then hand over the rest as a smaller task. A `worker` brief that
needs more than about 120 calls is usually two briefs.

## Every agent names its tools

A definition with no `tools:` line inherits every tool the session has, and each
tool's schema is sent again on every call the agent makes. `worker` had no such
line: its first call carried about 56k tokens before it had read anything,
against about 15k for `reviewer`, which names four tools. Across 41 `worker`
runs recorded on one machine, eight tools made up 5,135 of its 5,222 calls
(`docs/TOKEN-SAVING-TOOLS.md` has the measurement).

So `worker` lists those eight and `Glob`, and its first call in a headless
session went from 47.7k to 24.4k. When a task needs a tool that is not listed,
add it to the definition rather than removing the line. A new agent gets a
`tools:` line from the start.

Definitions are read when a session starts. A session that was already open
keeps the definition it loaded, so an edit here shows up in the next one.

## What a subagent's report is

**Unverified input.** It is a model's account of what it found. Anything that
will affect a commit — a diagnosis, a "this is fixed", a count — is re-checked on
the main thread before it is relied on. The agents are told to report evidence
(file and line, the command and what it printed) rather than conclusions
precisely so that this is cheap.

Check a claim once. When a report shows the command and what it printed, re-check
only the part the commit rests on; do not send a `reviewer` to repeat it.

## Limits that are written into the definitions

`worker` may not commit, push, stash, `git add -A`, or touch `CLAUDE.md`,
settings or its worktree's own `.claude/` directory. `reviewer` and `architect` do not edit
tracked files.

`scripts/agent-git-guard.mjs` enforces the git part for `worker`, `reviewer` and
`architect`: a hook in each definition refuses `git commit`, `push`, `merge`,
`stash`, `add -A` and `gh pr create`/`merge`, in a scratch repository too. It
reads the command text, so a script that runs git gets past it. The rest is
instruction, not sandboxing — `Bash` can do more than the prose allows, so it is
also the first thing to check in a report.

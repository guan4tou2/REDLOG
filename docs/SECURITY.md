# Threat model

> **Status:** current  
> **Scope:** what RedLog protects, whom it does not trust, and which changes need extra care  
> **Last verified:** 2026-12-25 at `main@fa46fbfb`, by reading the files named below; the API row re-checked after #284. No runtime test was run for this page

RedLog is a local record of authorized red-team work. It stores real client
secrets on purpose, so the two failures that matter most are **evidence that is
wrong** and **evidence that leaves the machine unmasked**.

## What is protected

1. The integrity and provenance of recorded events (Constitution I and VII).
2. Captured client data: commands, output, HTTP bodies, screenshots, AI sessions.
3. Operator tokens and source credentials under `~/.redlog`.
4. The operator's own shell and settings, which capture hooks modify.

## Who is not trusted

| Source | Assume | Boundary |
|---|---|---|
| Captured content | Hostile. A target can put markup, escape sequences or prompt injection in it | Sandboxed, context-isolated renderer without Node; CSP; new windows denied |
| Web pages in a local browser | Can send requests to localhost, including by DNS rebinding | API binds `127.0.0.1`. It refuses any request carrying an `Origin` or a cross-site `Sec-Fetch-Site`, and any `Host` other than `127.0.0.1`, `localhost` or `[::1]`, all before `/api/health` and before the token check. It sends no CORS headers, and requires a bearer token outside `/api/health` (`test/api-cross-site.test.ts`) |
| Capture sources | May be buggy or compromised | One credential per source, revocable; a source is not an operator |
| Third-party plugins | May be malicious | Declarative only. Anything that hooks a shell or changes terminal profiles waits for approval |
| Export recipients | Must not receive what policy masks | Every exit masks by the current policy at delivery |

The operator, and any process running as the operator, are trusted. Someone who
can read the local files reads the raw database; disk encryption covers that.

## Changes that need a failing test first and a second reviewer

- The hash chain, seals, anchors, verifiers, or anything that writes events.
- Any new exit: export format, API read, clipboard, agent tool. It must go
  through the shared delivery mask, never its own.
- API authentication, the `Host` check, CORS, or the bind address.
- What a source credential may write or read.
- Plugin trust, hook installation and removal.
- Pause and project switching. Nothing may be recorded while paused, or into the
  wrong project.
- IPC that takes a path, a URL or a command from the renderer.

## Where not to be over-cautious

- Storing raw secrets locally is the design. Do not redact at capture: it
  destroys evidence. Mask at delivery.
- Commands, payloads and exploit output in fixtures are normal for this product.
- Recording the operator's own authorized activity needs no extra consent prompt.
- Do not turn an uncertain state into a blocked one. Say what is unknown.

## Known limits

- A secret that matches no delivery rule leaves as captured. There is no entropy
  rule at delivery.
- Screenshots, recordings and binary bodies are not masked. Exports list them.
- A bundled `tailers` plugin runs in the main process without isolation.
- An installed capture hook runs as the operator, outside RedLog.
- Setting `httpCapture.listenHost` to anything but loopback exposes the proxy to
  that network. The default is `127.0.0.1`.
- No recorded event does not prove that nothing happened.

Details: [redaction](redaction-design.md), [audit trail](audit-trail.md),
[plugin trust](plugin-development.md#trust-tiers), [architecture](ARCHITECTURE.md).

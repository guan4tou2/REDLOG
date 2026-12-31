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
- Installing or removing the capture CA in a system trust store.
- Pause and project switching. Nothing may be recorded while paused, or into the
  wrong project.
- IPC that takes a path, a URL or a command from the renderer.

## Where not to be over-cautious

- Storing raw secrets locally is the design. Do not redact at capture: it
  destroys evidence. Mask at delivery.
- Commands, payloads and exploit output in fixtures are normal for this product.
- Recording the operator's own authorized activity needs no extra consent prompt.
- Do not turn an uncertain state into a blocked one. Say what is unknown.

## System trust store (path B)

On the operator's confirm, RedLog can trust its capture CA so that the
operator's own browser accepts it (`src/main/services/system-ca-installer.ts`).

- **Stores.** On macOS, the System keychain, trusted for SSL only
  (`add-trusted-cert -d -r trustRoot -p ssl`), behind the administrator
  prompt. On Windows, CurrentUser\Root, with no elevation; Windows shows its own
  confirmation. The login keychain and LocalMachine are never named. Linux
  gets no install: the operator imports the exported `.pem`.
- **What is trusted.** One certificate, re-encoded by Node, carried inside the
  step that installs it and checked there against the SHA-1 the operator
  confirmed. On macOS a root-owned temporary copy is checked and added; on
  Windows the certificate is built in memory. A file swapped while the prompt
  is open is not what gets trusted.
- **Ledger.** `<userData>/host-changes/ca-installs.json`, written atomically
  with mode 0600. An entry is written only after the store is read back and
  holds the same DER. An install the store cannot be read back for is recorded
  as unconfirmed, and the operator is told to check the store. A cancelled or
  failed install writes nothing.
- **Remove.** Only a certificate in the ledger. The store is read back first;
  the removal runs only when the certificate there is the recorded DER with a
  mitmproxy subject. A read that fails is never taken for "already gone": the
  entry stays. After the removal the store must no longer hold it.
- **The subject check is a name check.** CN and O `mitmproxy` say nothing about
  who made the certificate. Whoever can write `~/.mitmproxy` also holds
  mitmproxy's CA key and can mint a certificate under any name; that is outside
  what RedLog can check. RedLog guarantees only that the certificate it trusts
  is the one the operator confirmed by SHA-1, and that Remove takes out only
  that certificate.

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

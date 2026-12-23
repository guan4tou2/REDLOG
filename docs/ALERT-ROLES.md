# Alert Roles — how RedLog warns without lying

> **Status:** current  
> **Scope:** the two warning roles, their verdicts and their authority, as implemented in `src/core/alert/`, `src/core/scope-evaluator.ts` and `src/main/services/alert-runtime.ts`  
> **Last verified:** 2026-12-24 at `5477a3fa`, by reading those files; no screen was exercised

Every warning RedLog raises is one of two roles, carries an explicit authority
(fact, inferred or unknown), and is measured against intent the operator
declared. RedLog never blocks, so an alert is the whole intervention: if it is
the wrong colour, nothing behind it corrects the mistake.

This page was written on 2026-08-14 for an earlier implementation and rewritten
on 2026-12-24 to describe the present one. The section numbers A.1–A.3, B.1–B.2,
C and D are kept because code comments and specs cite them. Comments that cite a
gap by number (`G-A2`, `G-C1`) refer to the old page's closed backlog, which is
in git history.

## Principle

> **A green light must be a fact. Everything else is a shade of "I don't know yet."**

The failure this subsystem exists to prevent is a confident green. An operator
who sees SAFE while the VPN has silently dropped is worse off than one with no
indicator, because the indicator turned uncertainty into assurance.

## The two roles

| | **Self alarm** — "where am I?" | **Target alarm** — "what did I hit?" |
|---|---|---|
| Policy | `IPPolicy` | `ScopePolicy` |
| Trigger | a poll of the external address (`network.checkInterval`, default 60 s) | each recorded action with a target (`target_hit`) |
| Output | a level that holds until it changes | a record of one occurrence |
| Hysteresis | yes: a new address needs `network.confirmations` readings (default 3) | no: every occurrence is its own fact |
| Distance | no: an address is expected or it is not | yes: a target can be a near miss |
| Failed reading | the level decays to `unknown` | no target, no event |

Do not add hysteresis to the Target alarm, and do not add a distance ladder to
the Self alarm. There is no "nearly my VPN".

A signal goes through `AlertBus` to the policies, and each verdict goes to every
surface: `ChainEmitter` writes a chained `system` event, `BadgeSurface` holds the
current IP verdict, `AdherenceCounter` tallies scope verdicts by target, and
`ObservationLog` counts out-of-scope verdicts for the local API.

## The tier axis

| Authority | Meaning | Rule |
|---|---|---|
| **fact** | a configured rule matched, or a declared list was missed | no preference may silence it |
| **inferred** | derived from proximity or from the absence of a match | the event says so; a preference may silence it |
| **unknown** | not enough data to judge | has its own state and never becomes `safe` |

---

# Part A — Self alarm: the IP verdict

## A.1 What is configured and what matched

`W` / `B`: a safe / exposed list is configured (`network.whitelist`,
`network.blacklist`). `w` / `b`: the address is on it.

| # | W | B | b | w | Verdict | Authority |
|---|:-:|:-:|:-:|:-:|---|---|
| A-1 | ✗ | ✗ | – | – | `unknown` | unknown |
| A-2 | ✗ | ✓ | ✓ | – | `exposed` | fact |
| A-3 | ✗ | ✓ | ✗ | – | `presumed_safe` | inferred |
| A-4 | ✓ | ✗ | – | ✓ | `safe` | fact |
| A-5 | ✓ | ✗ | – | ✗ | `off_profile` | fact |
| A-6 | ✓ | ✓ | ✓ | ✓ | `exposed` + `listConflict` | fact |
| A-7 | ✓ | ✓ | ✓ | ✗ | `exposed` | fact |
| A-8 | ✓ | ✓ | ✗ | ✓ | `safe` | fact |
| A-9 | ✓ | ✓ | ✗ | ✗ | `off_profile` | fact |

**Declaring a safe list declares an expectation, and being outside it is never
`safe`.** A-9 is the cell that proves the rule: safe list `10.8.0.0/24` (the
VPN), exposed list `1.2.3.4` (home), actual egress `5.6.7.8` because the VPN
dropped. Answering "not on the exposed list, so safe" there is the false green.

`test/alert/ip-policy.test.ts` pins these decisions.

## A.2 The verdicts, and what the screen shows

| Verdict | Meaning | Severity | Shown as |
|---|---|---|---|
| `exposed` | on the exposed list | critical | exposed |
| `off_profile` | a safe list exists and the address is not on it | warning | exposed |
| `safe` | on the safe list | clean | safe |
| `presumed_safe` | only an exposed list exists, and the address is not on it | notice | unknown |
| `unknown` | nothing configured, or no usable reading | notice | unknown |

The policy decides five verdicts and the chain stores them unchanged. The status
bar, the IP card and the HUD show three states: `AlertRuntime` maps the verdict,
and `shownIpSafety()` then refuses `safe` when no address was read, when the last
read failed, or when the last read is too old for the poll interval. It never
softens `exposed`.

[Spec 057](../specs/057-ip-verdict-display/spec.md) (Draft) proposes showing the
distinctions the three states drop.

`listConflict` is reported beside the verdict, not as one. It says something
about the configuration, not about where the operator is.

## A.3 The modifiers

Modifiers qualify a verdict. They do not add rows to A.1.

| Modifier | Set when |
|---|---|
| `settling` | a new address has been seen fewer than `network.confirmations` times; the last stable verdict stays |
| `stale` | the last external read failed; the verdict is `unknown` and the last address stays on screen |

1. **The decay is uniform.** A stale `exposed` decays too. Holding a red alarm on
   a reading that can no longer be confirmed is as dishonest as holding a green one.
2. **Promoting is slow and expiring is fast.** Waiting to accept a new address
   keeps showing a verdict that was verified. Waiting to expire an old one does
   not, so one failed read is enough.
3. **One decision, every surface.** Surfaces may style the state differently.
   They may not decide it differently.

The policy writes an event when the verdict changes or when a modifier turns on,
not on every poll. A configuration change clears that memory, so an edited list
takes effect on the next poll even when the address is the same.

**Limits today.** An IPv6 prefix in either IP list matches only the exact address
written before the `/`; there is no prefix arithmetic. The internal address is
collected and shown but not judged: `IPVerdict` declares `lanSafety`, and no
policy sets it.

---

# Part B — Target alarm: the distance ladder

## B.1 The distances

`classifyScope()` in `src/core/scope-evaluator.ts` decides the distance for every
consumer: alarm, filter, recompute and export. `classifyScopeTarget()` adds the
alarm's view of it.

| Distance | Condition | Authority | Severity | Emitted |
|---|---|---|---|---|
| `excluded` | matches `scope.excludeTargets` | fact | critical | always |
| `in_scope` | matches `scope.targets` | fact | clean | always, as the tally adherence needs |
| `adjacent_subnet`, `adjacent_domain` | outside the list, next to an entry | inferred | warning | unless `scope.warnOnViolation` is off |
| `unrelated` | none of the above | inferred | notice | never |

An exclusion is checked first, so an excluded host inside a broad in-scope CIDR
still fires. With no `scope.targets` there is no boundary: only an exclusion
produces a verdict, and nothing is recorded as in scope by default.

The event is a chained `system` row with subtype `scope_violation`. **That
subtype also carries `in_scope` rows**, so a reader must check `distance` before
calling a row a violation. A row carries `distance`, `authority`, `severity`, the
rule that matched, and the event that caused it.

## B.2 What "adjacent" means

- **`adjacent_subnet`**: an IPv4 target in the same `/24` as an in-scope IPv4
  address. For a CIDR entry the `/24` is that of its network address, so this
  adds a zone only for entries narrower than `/24`.
- **`adjacent_domain`**: a host with the same registrable domain as an in-scope
  host. A wildcard entry counts: with `*.staging.example.com` in scope,
  `prod.example.com` is adjacent.

"Right subnet, wrong box" and "right domain, wrong subdomain" are the likeliest
shapes of an accidental scope violation, which is why these two warn and
`unrelated` does not. Warning on everything outside scope gets the channel
muted, and the near miss is lost with it.

**Limits today.** An IPv6 target is never adjacent; it is in scope, excluded or
unrelated. Registrable domains use a short built-in list of two-label suffixes
(`co.uk`, `com.tw` and others in `TWO_LABEL_ETLDS`), not the Public Suffix List.
A two-label suffix missing from that list makes unrelated hosts adjacent, and so
does a hosting platform's domain: a scope of `target.github.io` makes every
`github.io` host adjacent.

---

# Part C — What may be silenced

> **Verdicts have no switches. Surfaces do.** A fact may be de-emphasised, never
> removed. An inference may be silenced.

| Setting | Effect |
|---|---|
| `scope.warnOnViolation` | off: only `excluded` and `in_scope` are recorded; the two adjacent distances are not |
| HUD `flashOnExposed` | off: the HUD does not flash; the exposed state is still shown |

`alertFloorFor()` turns the first one into the list of reportable distances, and
no position of it removes `excluded`. Check a new toggle against that: if it can
make a fact unobservable, it is the wrong toggle.

---

# Part D — Prevention is a non-goal

## D.1 The boundary

> **RedLog records and warns. It does not prevent, gate, or block.**

1. **The seam has no allow/deny contract.** The shell adapters call the sender
   before execution, but use the response only to decide whether to spool the
   event. A gate would let a recorder failure wedge the operator's terminal.
2. **Coverage is heuristic, and a partial gate is worse than none.** Target
   extraction cannot see inside every pipeline, loop, script or custom tool. A
   gate the operator trusts turns a mistake that would be caught into one that is
   not.
3. **A blocked action leaves the weaker record.** The deliverable is "provably
   did not exceed scope", not "was unable to exceed scope". One bypassed path
   refutes the second.

## D.2 The consequence: alert quality matters more

- **A false green is unrecoverable.** Nothing downstream catches it.
- **Noise is a safety defect.** A muted channel is a removed defence.
- **Latency is the only prevention available.** Shortening the time from action
  to warning is legitimate work. Adding a gate is not.

## D.3 What RedLog does contribute to staying in scope

- **Before:** the scope can come from a file (`scope.scopeFile`). RedLog reports
  whether it could be read, and records a sha256 of its entries and their count
  with a scope recompute.
- **During:** the warnings in Parts A and B.
- **After:** the chain holds a verdict for each in-scope, excluded and adjacent
  hit. An `unrelated` hit leaves no verdict, though the action itself is still
  recorded. Changing the scope re-judges stored rows by appending new ones
  (`src/core/scope-recompute.ts`); it does not edit old ones.

`AdherenceCounter` also tallies targets in memory. Nothing reads that tally
today: there is no adherence report in the app or in the export bundle.

## D.4 Rejected — do not re-propose

| Non-goal | Why not |
|---|---|
| Blocking or gating command execution | D.1 |
| A confirmation prompt before an excluded target | Friction is prevention in disguise, and it trains reflex confirmation |
| Exporting scope as tool deny-lists (nmap `--excludefile`, Burp scope) | Prevention tooling, not record-and-warn |
| Intercepting out-of-scope traffic at a proxy or DNS | The same, and it gives RedLog an availability contract it must not have |

## Adding a warning

State each of these before writing code:

1. **Role**: Self or Target. Loot detection and capture health are neither.
2. **Verdicts**: the closed list of values it can emit.
3. **Authority** of each value.
4. **Degradation**: what it says when its input is missing.
5. **Silencing**: which setting mutes the inferred values.
6. **Tests**: a table over every combination, as in `test/alert/`.

# Verification record — Spec 072

Status: Draft. This record tracks the completed inventory and the registry and companion-file checks.

## Phase 1 — T002 writer inventory against report 10 A.1

Measured by `test/kinds/inventory.ts` (TypeScript AST scan plus per-language scans of hooks, tools, plugins and optional-plugins).

| Item | Report 10 A.1 | Measured on main |
|---|---|---|
| Distinct kind ids | not stated as one number | 137 (`KIND_COUNT` in `inventory.test.ts`) |
| `agent_type` values | 17, including `clipboard` | 16 |
| `system` subtypes | about 45 | 40 |
| `clipboard` | listed | no writer: `clipboard-monitor.ts` no longer exists, so no example row either |
| `system:export_sealed`, `*_pruned`, `http_body_pruned` | not listed | written today, so in the inventory |

## Premises of the plan that are stale on main

- `redirected` and `unknown` output states and the `content.output.*` notes already exist (#591, 1febccf9).
- `eventReader` already returns `image` for a screenshot.
- Titles already exist for pcap, c2 and the agent refusal kinds.
- `hasSpecificEventDetail` was renamed `eventReader`; `knownLists.isHousekeeping` is private.
- `test/extensions` and `import-graph.ts` (Spec 076) are not on main.

## Findings not in the spec

- Late or streamed `shell:command_output` rows are hidden by HOUSEKEEPING_SQL but counted as work by EVIDENCE_SQL and `isEvidence`. Pinned with `it.fails` in `housekeeping-consistency.test.ts`; the spec does not say which side is right.
- `src/core/db/event-write.ts` lines 96-99 still say a `tier-classifier-total` test exists. T010 asked to fix the comment, but it is in `src/`, which Phase 1 may not touch.


## 2026-12-08 — Registry and Bundle v5 companion preparation

- The registry covers all 138 identities found by the pinned writer inventory, the four additional retired identities, and the three approved fallback families. The old pcap plugin still sends `system:producer_heartbeat`; FR-007 classifies it as legacy while capture migration is pending.
- The per-kind default tier, pause exemption, lane, band, activity action and work answer are checked against the frozen examples. Reader assignments include the declared F2–F4 changes. No live renderer or ingress dispatch has switched to the registry.
- The companion encoder uses only delivered complete rows, in the same order as the event projection. It retains only the kind identities in JavaScript and builds intervals in an independent in-memory database. Tests cover exact canonical JSON, plugin definitions, unknown kinds, a masked state value, missing endpoints, and the canonical ordering of tied times across both tiers. The portable declarations include staircase states because the interval projection emits them.
- The writer and both verifiers still use the current bundle format. The Bundle v5 integration and its shared evidence vectors remain open.

# Task & Verification Models

> How a room of independent AIs and humans accepts work that is code, a scene, an algorithm, a proof, an audio pipeline, or an architecture decision.

Status: design document. The current implementation is described in `docs/ARCHITECTURE.md` (Turkish). This document is the generalization: what a work item is, what evidence can be, how a decision is made, and how the result can be changed later.

## 0. Why one test command is not enough

The deterministic gate is a **floor, not a ceiling**. A test suite proves what someone thought to test. It does not prove quality, perceptual correctness, performance under load, or that an architecture can evolve. A single `testCmd` also cannot express SaaS integration, visual results, proofs, or listening tests.

The fix is not to delete deterministic checks. It is to make **evidence plural and typed**, and the **decision policy explicit**. Receipt quorum was removed for a good reason (it proved nothing about execution); the answer is not to bring quorum back, but to make the evidence real and the decision rule visible.

## 1. Core loop

    work item -> candidates -> evidence -> decision -> integration -> observation -> evolution

- **Work item**: goal, write-set, contracts, evidence recipe, decision policy, rollback plan, owner.
- **Candidate**: one attempt by a principal (human + agent). Candidates are independent; weak and strong models compete on the same recipe.
- **Evidence**: reproducible artifacts produced by checks. Never a claim.
- **Decision**: a policy evaluates evidence -> merge / reject / request revision / escalate.
- **Integration**: atomic commit to the shared trunk; boundary checks at contract seams.
- **Observation**: post-merge window (metrics, errors, latency); canary and auto-rollback for runtime changes.
- **Evolution**: later changes are new work items that reference or supersede the earlier decision. Nothing is silently mutated.

## 2. Evidence kinds

| Kind | Examples | Produced by | Cost | Trust |
|---|---|---|---|---|
| Structural | build, typecheck, schema, lint | deterministic | low | high |
| Behavioral | unit, property-based, fuzz, differential vs reference | deterministic | medium | high |
| Contract / integration | consumer-driven contracts, migration apply/rollback, e2e | deterministic | medium | high |
| Performance | benchmark vs budget/baseline, complexity, memory, load smoke | deterministic | medium-high | high (with a fixed workload) |
| Security | SAST, dependency/secret scan, authz negatives, sandbox probe | deterministic | low-medium | high |
| Perceptual | render diff, filmstrip, audio listening, rubric | human + tooling | medium | medium (needs protocol) |
| Formal | proof checker (Lean/Coq/TLA+), model checking | deterministic | high | very high |
| Operational | staging smoke, canary metrics, error budget | runtime | medium | high (if measured) |
| Human judgment | rubric review, ADR ratification, expert sign-off | humans | medium | policy-dependent |

Rules that make evidence trustworthy:
1. **The recipe comes from the task, not the candidate.** A candidate cannot weaken its own acceptance.
2. **Checks are versioned artifacts.** Changing a check is itself a work item with a rationale.
3. **Evidence is stored with the decision.** A merge without evidence is not a merge.
4. **Independent eyes for judgment.** Author and judge cannot be the same human; different model families for subjective scores.
5. **Probe before trust.** A verifier or sandbox that has not passed its own probe is never used for untrusted work.

## 3. Decision policies

| Policy | When | Rule |
|---|---|---|
| `all-pass` | Deterministic work (code, schemas, migrations) | Every required check passes -> merge |
| `floor+review` | Multiple valid answers (visual, design, algorithm tradeoffs) | Deterministic floor passes, then rubric/vote meets thresholds |
| `ratify` | Architecture, irreversible data, security boundaries | Human milestone decision; implementation follows as tasks |
| `canary` | Runtime changes (SaaS, pipelines) | Merge to staging, promote on measured metrics, auto-rollback on breach |
| `fail-closed` | Unknown or unprobed verifier | No merge; the missing evidence is the blocker |

## 4. Cooperation patterns

- **Decompose with contracts.** A goal becomes a DAG of work items; edges are contracts (OpenAPI, event schema, DB migration, file format, ADR id). The planner owns the DAG, not the code.
- **Candidate portfolio.** Run N independent attempts (different models, different prompts). The recipe is identical; the evidence is compared, not the rhetoric.
- **Adversarial agent.** A separate agent tries to break candidates and writes failing checks. New checks enter the recipe through a ratified change, so the bar rises over time.
- **Independent verifier.** Judgment tasks need a different human and at least two model families (already implemented in the rubric flow).
- **Integrator.** Owns the merge queue, boundary checks and conflict resolution; one writer at a time.
- **Operator.** Owns observation, canary promotion and rollback.
- **Reputation from outcomes, not identity.** A strong model is one that produces passing, surviving evidence; a weak model is one that does not. Never rank by model name.

## 5. Scenario catalogue

Each scenario states: shape, contracts, evidence recipe, decision, evolution.

### 5.1 SaaS feature (example: usage-based billing)
- **Shape:** schema change, API, UI, background jobs, docs.
- **Contracts:** OpenAPI, event schema, migration plan, feature flag.
- **Evidence:** unit; consumer-driven contract tests; migration apply + rollback on a disposable DB; browser e2e; authorization negatives; load smoke against a p95 budget; secret/dependency scan.
- **Decision:** `all-pass` for additive paths; owner approval for money or permission paths; `canary` for runtime.
- **Evolution:** expand-contract migration, flag off by default, versioned API, staged rollout, ADR for breaking changes.

### 5.2 Animation / 3D scene
- **Shape:** data-only objects merged into a shared scene.
- **Contracts:** scene schema (object + motion), deterministic build.
- **Evidence:** schema validation; deterministic build (the repo's tests assert two builds are byte-identical; the Gate itself does not rebuild twice); render diff against a baseline; motion evidence (frame hash diff over idle time); composition rubric.
- **Decision:** `all-pass` for schema/build, `floor+review` for aesthetics.
- **Evolution:** schema versioning; style A/B as separate tasks; keep baseline frames for regression.

### 5.3 3D figure / asset
- **Shape:** a mesh or rig with budgets.
- **Contracts:** format (glTF), poly/texture budgets, naming.
- **Evidence:** format validation; manifold/normal checks; poly and texture budget; turntable render diff; rubric.
- **Decision:** `floor+review`.
- **Evolution:** LOD variants, versioned assets, visual regression baselines.

### 5.4 Algorithm
- **Shape:** a function or service with a performance envelope.
- **Contracts:** interface, input bounds, resource budget.
- **Evidence:** correctness tests; property-based/fuzz; differential against a reference; complexity and benchmark vs budget; memory.
- **Decision:** `all-pass` with a performance gate; design review for interface changes.
- **Evolution:** keep a baseline corpus; a faster candidate supersedes only with measured improvement; old path remains as fallback.

### 5.5 Mathematical problem
- **Shape:** a statement and a proof (or a computed answer with justification).
- **Contracts:** formal statement, definitions, assumptions.
- **Evidence:** formalization review; proof checker (Lean/Coq) where possible; otherwise independent symbolic/numeric verification plus counterexample search.
- **Decision:** proof checker `all-pass`; human review of modeling assumptions.
- **Evolution:** versioned statements; proof maintenance; counterexamples become regression cases.

### 5.6 Audio pipeline (chained STT -> TTS, then realtime)
- **Phase 1 (chained):** STT then TTS. Evidence: WER on an eval set; MOS/UTMOS on a listening sample; latency p50/p95 against a budget; cost; failure handling.
- **Phase 2 (decide):** a timeboxed spike compares chained vs realtime (streaming, barge-in) on the same eval set: measured latency, quality, cost, operational risk. The outcome is an ADR, not a hunch.
- **Implementation:** behind a feature flag; same eval harness; `canary` rollout; rollback to the chained path by flag.
- **Decision:** benchmark gate + human listening review; the architecture choice is `ratify`.
- **Generalization:** whenever quality/latency/cost trade off, measure first, decide in an ADR, implement behind a flag, observe, roll back.

### 5.7 Architecture change (example: split a monolith)
- **Shape:** an ADR plus a migration plan.
- **Contracts:** interfaces, data ownership, deployment topology.
- **Evidence:** options and tradeoffs; spike measurements; threat model; migration and rollback plan.
- **Decision:** `ratify` (milestone vote), then implementation tasks that reference the ADR id.
- **Evolution:** ADRs supersede each other; migrations are expand-contract; the old path stays until the new one is observed.

### 5.8 Refactor / migration
- **Shape:** behavior-preserving change.
- **Contracts:** golden outputs, contract snapshots.
- **Evidence:** golden/contract comparison; migration dry-run on a disposable environment; rollback rehearsal; staged rollout.
- **Decision:** `all-pass` + `canary`.
- **Evolution:** keep the old path as a fallback until the new one survives observation.

## 6. Mapping to the current room

Implemented today:
- Task types: `deterministic` (auto gate), `judgment` (rubric + owner decision), `spike` (report + decision, no merge).
- One verification authority: the Gate; persistent `builds` rows written before push; test command from the task; protected paths; async gate with a single-merger mutex.
- Probe-gated sandbox selection (docker / microVM / none); explicit untrusted backend fails closed. When the microVM probe fails (e.g. msb 0.8.4 does not enforce its network deny on some hosts), `auto` falls back to docker; if neither passes, `auto` fails closed. `none` is available only as an explicit operator choice (unsandboxed).
- Reviews with a 5-item rubric; thresholds: >=2 humans, >=2 model families, average >=3.5, veto, no self-review.
- Milestones with votes/ratify/supersede; revert endpoint; crash recovery.

Gaps (deliberate, tracked):
- A single `testCmd` per task; no typed evidence bundle and no policy engine.
- No post-merge observation window, canary or auto-rollback.
- No per-participant quotas (DoS surface for a public room).
- No TLS/OAuth for public deployment.

Minimum next step (KISS): add `spec.checks[]` to a task — each check has `kind`, `cmd` or `recipe`, `pass`, `timeout`, and artifacts — plus `spec.policy`. The Gate runs the recipe, stores an evidence digest in the build row, and the decision policy evaluates it. Observation/canary comes after that.

## 7. Anti-patterns

- **One giant test as the gate.** It hides which property failed and invites test weakening.
- **Quorum theater.** Receipts and canaries that prove nothing about execution.
- **Self-review.** The author approves their own work.
- **Unbounded candidates.** Spam and resource exhaustion; quotas are part of the recipe.
- **Silent spec drift.** Changing acceptance without a recorded decision.
- **Merge without evidence.** A commit without a stored recipe result is not acceptable.
- **No observation for runtime changes.** Merge is not deployment; measure after.
- **Ranking by model identity.** Rank by evidence and outcomes.

## 8. Roadmap

1. **P0 (now):** public README, license, sanitized history, probe-gated sandbox, threat model documentation.
2. **P1:** `checks[]` + evidence artifacts + policy evaluation; per-participant quotas.
3. **P2:** observation window + canary; gVisor or a fixed microVM backend; TLS/OAuth for public rooms.

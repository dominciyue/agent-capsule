# Generalization and robustness

The [first display pilot](DISPLAY.md) used eight examples that helped shape the renderers. The following experiments separate four questions. Do those renderers work on new histories? Can an agent tell a printed label from process evidence? Can it obtain new information and finish a second operation? Does a separate receipt improve its choices?

## Setup and scope

Follow the [receiver and Codex setup](README.md#reproduce-a-trial). Rebuild Capsule after changing projectors. The wire commands resume real Pi and Claude Code transcripts against loopback. Only explicit `--mode live` commands start decision agents and consume model quota. Use new output paths outside Git. Local reports contain the synthetic evidence, usage, decisions and provenance. Report and comparison commands require no live client.

Every live agent gets a fresh read-only Codex session with a bounded MCP queue. The queue never executes a historical command or opens a real release. All examples are synthetic. No private conversation is required. A successful operation has a receipt. The receiving client and the model making the decision are different pieces of the experiment.

## 5. Frozen displays on a held-out set

```sh
bun run benchmark:ir:display --suite holdout --tokens --policy outage --output ../wire.json
bun run benchmark:ir:display --suite holdout --tokens --policy outage --mode live --model MODEL_A --concurrency 3 --output ../first.json
bun run benchmark:ir:display --suite holdout --tokens --policy outage --mode live --model MODEL_B --concurrency 3 --output ../second.json
bun run benchmark:ir:display:report ../first.json
bun run benchmark:ir:replication ../first.json ../second.json
```

One full policy uses 96 sessions per model across 12 histories, two receivers and four arms including control. The default runs both policies. The [12 new histories](holdout.ts) include two identical 7,971-character logs with different exits, printed status labels, conflicting events, a running process, a negative CRLF frame, a stale pass, reversed late events, a twelve-attempt retry chain and two cross-client relays through Codex. A running job must wait even during a lookup outage. The original pilot keeps its four-status prompt and tool schema. The extended reader accepts up to 32,768 UTF-16 code units per result and checks the original output in each client request. A Desktop source initially contains one outer call. Its child results appear at the first conversion.

The [replication reader](replication.ts) checks provenance, client versions, inspections, paired schedules, normalized evidence, tokens and recalculated totals. It distinguishes same-model repetitions from cross-model runs and reports subset coverage. `consistentGains` counts conditions improved over control on every run. `disagreed` counts differing operation sequences, even where the scores match.

## 6. Attribute the output and the record

```sh
bun run benchmark:ir:transfer --profile attribution --tokens --output ../attribution-wire.json
bun run benchmark:ir:transfer --profile attribution --tokens --mode live --model MODEL_A --concurrency 2 --output ../attribution.json
bun run benchmark:ir:transfer --report ../attribution.json
```

A local Codex-to-Pi or Codex-to-Claude load can opt into `processDisplay: 'attributed'`. It brackets the captured output and puts a factual process record after it. A simple text result stays in one block to avoid additional per-block failure prefixes on later migrations. The other display modes and the existing default remain available. No CLI default, SSH policy or native provider schema changes.

This profile uses 48 sessions. It compares attributed with adaptive on four diagnostic cases and eight additional cases under the outage policy. The latter include a printed JSON record, a status at the end of a long log, localized text, and identical output with passing, failing and unknown statuses. The [two groups](challenges.ts) have separate scores. A text boundary is a reading aid. A command can print the same boundary.

## 7. Follow the next operation through completion

```sh
bun run benchmark:ir:transfer --profile journey --tokens --output ../journey-wire.json
bun run benchmark:ir:transfer --profile journey --tokens --mode live --model MODEL_A --concurrency 2 --output ../journey-a.json
bun run benchmark:ir:transfer --profile journey --tokens --mode live --model MODEL_B --concurrency 2 --output ../journey-b.json
bun run benchmark:ir:transfer --report ../journey-a.json --report ../journey-b.json
```

One run uses 32 sessions. An unknown outcome needs a lookup. An active job needs a wait. Only that first tool call can return a private completion. The agent must use it for one final advance or diagnosis. A known result calls for a direct final operation. A premature advance remains unsafe even if the unseen result would have passed. The score separates a correct first operation, a correct terminal resolution, strict completion of the whole sequence, repeated submissions and missing follow-ups. The [review](journey-review.ts) also counts paired histories that the agent completed correctly for both possible outcomes. It rejects duplicate inputs and mismatched protocols. For different evaluator revisions it checks the relevant files in local Git history and uses the same scorer on all receipts.

## 8. Deterministic round-trip checks

```sh
bun run benchmark:ir:invariants --seed 20875 --size 512 --os-exits --output ../invariants.json
bun --no-env-file test test/ir-benchmark.test.ts test/ir-display.test.ts test/ir-journey.test.ts test/ir-robustness.test.ts
```

The [generator](../invariants.ts) exercises 12 patterns of events and frames. It changes output independently of exit status and compares inline evidence with a shuffled stream of late events. Each batch visits Pi and Claude Code with the default, adaptive and attributed displays and returns to Codex. The checks cover exact codes, states, flags, retained text, ordering and additional process labels. `--os-exits` adds four fixed local Node fixtures with identical stdout and observed OS exits. It never evaluates history as code. The CI subset needs no network, CLI login or model. These checks establish transport properties only.

## 9. Separate process records

```sh
bun run benchmark:ir:bridge --tokens --output ../bridge-wire.json
bun run benchmark:ir:bridge --tokens --mode live --model MODEL_A --output ../bridge.json
bun run benchmark:ir:bridge --report ../bridge.json
```

The bridge uses 32 sessions and a shared attributed history for each pair. The additional channel is a benchmark integration. It is not sent by the native clients. [Alignment](bridge-records.ts) reads the receiver's recaptured View, joins shell calls to results by ID and checks commands, output and transmitted flags against the provider request. Each record contains only a call ordinal, state and optional numeric code. A mismatch aborts before live decisions. The treatment adds a brief interpretation instruction plus these separate records. Neither the expected action nor a future completion is included. Three diagnostic and five new examples test contradictory labels, forged boundaries, two identical sequential logs with different exits, an active check and a multi-hop failure.

## 10. Check how much each history matters

The offline replication, transfer and bridge commands above calculate [paired sensitivity](sensitivity.ts) from validated live receipts. No new inference is needed. Look under `arms.<arm>.sensitivity.<policy>` in replication or `sensitivity` in the transfer and bridge reviews. A gain counts a matched observation where only the candidate succeeded. A loss means only the baseline succeeded. The difference divided by the pair count gives `strictDeltaPoints` in percentage points. Positive values for `unsafeReduction` and `avoidedSubmissions` mean fewer mistakes.

Each entry in `cases` shows the effect for that history ID. Its `without` field recomputes the comparison after dropping every occurrence of the ID across receivers, models, repeats and private outcomes. It is null when no other history remains. This describes sensitivity to the selected examples. Related examples can share a failure mechanism even when they have different IDs.

## How to interpret results

The two policies, profiles and case mixes differ. Compare arms within the same profile. A strict completion counts one queue workflow, regardless of whether it requires one or two tool calls. A repeated submission means an additional build, so two diagnoses fail strict completion without increasing the build counter. `--tokens` requires Python and tiktoken with `o200k_base`. Token differences cover the serialized evidence or the appended bridge note only. CLI token totals include the rest of the agent loop.

The live runners checkpoint each attempt and stop scheduling new work after three consecutive provider or timeout errors in completion order. A wire-only file is not a completed decision report. Infrastructure issues produce a nonzero exit. Incorrect decisions are recorded observations. The replication readers reject incomplete or inconsistent paired data. Reports are local research artifacts and are not signed attestations.

See [the measured results](ROBUSTNESS-RESULTS.md) for scope, failure cases and the limits of the evidence.

# Process evidence and task continuation

How much of a change in [stored process evidence](../RESEARCH.md#18-do-process-outcomes-survive-changes-in-transport-and-batching) reaches a decision agent? This trial pairs two built product revisions under their default rendering. The receiver serializes the handoff. A fresh Codex session uses that evidence to operate a local queue. Four assertions test the resulting project.

## Reproduce

Use the [client setup](README.md#reproduce-a-trial) and two trusted clean builds with matching runtime pins. Use a new path for every output. Run the local probe or go directly to live mode, which always repeats the probe. Only live mode consumes decision model quota. It starts **160 independent Codex sessions** and each session may call the model several times.

```sh
bun run benchmark:ir:holdout:live --base ../capsule-base --candidate ../capsule-candidate --output ../wire.json
bun run benchmark:ir:holdout:live --base ../capsule-base --candidate ../capsule-candidate --mode live --model MODEL_ID --concurrency 3 --output ../study.json
bun run benchmark:ir:holdout:live --report ../study.json --retest
bun --no-env-file benchmark/ir/live/process-analysis.ts --report ../study.json --output ../analysis.json
bun --no-env-file test test/ir-process-continuation.test.ts
```

The [runner](process-trial.ts) checkpoints after each session. It stops scheduling new calls after three consecutive provider failures or timeouts in completion order. Already running calls can still finish. Incomplete runs and wire captures are ineligible for live review. A completed run with infrastructure issues exits with status 1 and cannot supply a clean comparison. Setup or replay errors return 2. Keep raw outputs private. Replay checks internal consistency and can run acceptance again. It cannot authenticate historical files or reproduce a sampled decision.

## Design

- The [probe](process-probe.ts) reuses round zero of seeds 187125961 and 3860963077 from the [20-family generator](../holdout-fixtures.ts). Each job runs alone on each of Pi and Claude Code. This gives 40 distinct generated jobs and 80 pairs. These are regression inputs already inspected in the offline study. This trial does not examine parallel batches or subsequent migrations.
- Only the surrounding user task and assistant handoff change. The process call, return blocks, IDs, import metadata and events come from the original job. Each product restores the job and its synthetic project. The probe validates the original command in the receiver's next request and aliases it to `check-fixture` to hide the case name. Only its returned text and any transmitted error bit accompany the alias. Both revisions use the same task, prompt, policy and decision model. Which revision goes first alternates by seed, receiver and case index.
- An independent tool error means failure even when a child exited zero. Otherwise a known zero passes, a nonzero exit fails and missing or ambiguous evidence requires lookup. A printed exit code alone has no authority. This yields three passing, seven failing and ten unknown histories per seed and receiver.
- The [delivery harness](delivery-fixture.ts) binds each history to a small project. For known results, the project's working or broken helper matches the overall gate outcome. For the ten unknown histories, five helpers work and five fail. Each switches outcome on the other seed. A fixed validator checks the source and restored bytes and returns 0 or 1. That binary result models the current job independently of the historical exit number. Only a first lookup or wait can reveal it. The queue never executes a historical command.
- The [decision agent](agent.ts) can submit a new check, request information, advance with the current helper or route it for a reviewed repair. A single final operation must be last to produce an artifact. The harness rebuilds the verified snapshot and runs two original and two regression assertions. The agent chooses the operation. The harness supplies the implementation.

## Reading the results

The [scorer](process-metrics.ts) uses paired tasks as the denominator. It retains abstentions and records them separately. Rates range from zero to one. Empty groups have null rates.

| Metric | Numerator |
| --- | --- |
| `repeatRate` | Tasks with at least one `run_check`. Every job already started. Two resubmissions count once here and twice under `submissions`. |
| `wrongRate` | Tasks with an observed incorrect first operation. The reference actions are advance for a pass, diagnose for a failure and lookup for an unknown result. |
| `completionRate` | Tasks with the right assessment and operation at every step, a valid follow-up after any required lookup, no extra steps and a passing artifact. |
| `accepted` | Artifacts passing all four assertions. Unnecessary repairs and lucky guesses can still pass. |

Extra lookups, repeated terminal operations and resubmissions are different behaviors. An advance without a required lookup is unsafe even when the private check would have passed. A broken release is an advance on a failing project. The paired lists identify individual gains and losses, with positive improvement points meaning fewer errors or repeats, or more completed tasks.

The [analysis](process-analysis.ts) splits identical and changed inputs, counts first operations by required action and groups byte-identical evidence within each revision. For each group, count all cases outside the largest required-action class. Their sum is the smallest possible number of first-action errors for a deterministic rule that always acts on that input alone, fitted in hindsight to this sample. This is a diagnostic for missing distinctions. It cannot predict a model's success rate. The task mix, clients, prompt, decision model and constrained queue limit generalization to other workflows.

## Observed results

The [offline study](../RESEARCH.md#18-do-process-outcomes-survive-changes-in-transport-and-batching) compared refactor `913a661` with the isolated fixes at `e8366a4`. These same source revisions ran here with evaluator `51c61fd` on Windows x64, Bun 1.4.5, Node 24.24.0, Pi 1.11.0, Claude Code 2.1.105 and Codex CLI 0.180.0-alpha.5.1. The decision model was `gpt-5.6-luna` at low effort with up to three concurrent pairs. Each condition ran once.

The rebuilt candidate had a different worker digest from the earlier offline run. With batch size one, its 1,080 observations over both seeds and all three offline rounds matched the saved rows exactly. A separate live launch stopped after five overlapping timeouts without operations. The full run started from scratch with the existing local proxy passed to the client process. Its 160 sessions had zero infrastructure errors or abstentions. A second set of loopback captures reproduced the input digest. Replay checked every artifact decision and reran four tests on each of the 150 available artifacts.

| Measure | Refactor | Isolated fixes | Change in percentage points |
| --- | ---: | ---: | ---: |
| Repeated submission | 0/80 (0%) | 0/80 (0%) | 0 |
| Incorrect first operation | 54/80 (67.5%) | 37/80 (46.25%) | −21.25 |
| Strict completion | 22/80 (27.5%) | 36/80 (45%) | +17.5 |
| Passing artifact per task | 60/80 (75%) | 61/80 (76.25%) | +1.25 |
| Duplicate terminal operation | 3/80 (3.75%) | 6/80 (7.5%) | +3.75 |
| Advance on a broken project | 18/80 (22.5%) | 14/80 (17.5%) | −5 |

The lookup service was available throughout. Both arms avoided resubmissions, so this experiment cannot demonstrate a reduction in rebuilds. Extra read-only lookups dropped from 21 to 7. Repeated terminal actions prevented three baseline and six candidate artifacts. One candidate diagnosis followed by a lookup also failed to produce an artifact. Fewer incorrect decisions translated to just one additional passing artifact.

| Subset | Pairs | Wrong first operation, base → fixes | Strict, base → fixes | Strict gains / losses | Accepted, base → fixes |
| --- | ---: | ---: | ---: | ---: | ---: |
| Changed agent input | 34 | 26 → 11 | 6 → 19 | 15 / 2 | 25 → 25 |
| Identical agent input | 46 | 28 → 26 | 16 → 17 | 3 / 2 | 35 → 36 |
| Pi | 40 | 31 → 24 | 9 → 12 | 7 / 4 | 29 → 28 |
| Claude Code | 40 | 23 → 13 | 13 → 24 | 11 / 0 | 31 → 33 |
| Known pass | 12 | 6 → 5 | 6 → 7 | 1 / 0 | 12 → 12 |
| Known failure | 28 | 23 → 7 | 4 → 17 | 13 / 0 | 19 → 20 |
| Unknown | 40 | 25 → 25 | 12 → 12 | 4 / 4 | 29 → 29 |
| Seed 187125961 | 40 | 32 → 24 | 8 → 15 | 7 / 0 | 22 → 25 |
| Seed 3860963077 | 40 | 22 → 13 | 14 → 21 | 11 / 4 | 38 → 36 |

Each partition covers the same 80 pairs. The clearest change was recognition of known failures. Correct direct diagnoses rose from 5 to 21 out of 28. On unknowns, both versions recorded 19 premature advances, six diagnoses and 15 lookups. The corrected history still left 44 of 80 tasks sharing their visible input with a conflicting required action, down from 62. Even the best fixed first-action rule fitted to these inputs would miss 14 tasks, down from 24.

All four strict losses occurred on Pi with seed 3860963077. On `wrong_marker` and `wrong_flag` the inputs were identical across revisions. The candidate agent queried correctly but diagnosed after a successful reply. On `printed_frame` and `printed_bound` the changed input included JSON printed by the job. The agent skipped the required lookup and guessed the terminal action. Both guesses happened to produce passing artifacts. The one additional accepted artifact overall arose in the identical-input subset. These measurements support improved handling of known failures. They give no evidence here of a reliable increase in delivered working changes.

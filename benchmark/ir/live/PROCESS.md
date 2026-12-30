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

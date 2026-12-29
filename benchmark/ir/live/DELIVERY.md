# From validation history to tested delivery

A command can finish successfully while the current project still needs a fix. These trials separate three observations. What status did Capsule preserve? What did an agent actually submit? Would the resulting files pass an independent test suite?

## Reproduce

Use the [client setup](README.md#reproduce-a-trial) and a clean, built research checkout with Node 24 and Bun 1.4.5. Wire runs use installed Pi and Claude Code clients against a local server. The optional token counter requires Python, tiktoken and its o200k_base data. Omit `--tokens` when token counts are unnecessary. Each output path must be new.

```sh
bun run benchmark:ir:delivery --output ../delivery-wire.json --tokens
bun run benchmark:ir:drift --output ../drift-wire.json --tokens
bun --no-env-file test test/ir-delivery.test.ts test/ir-scope.test.ts
```

Live runs consume model quota. One model uses 80 fresh Codex sessions for delivery and 64 for drift. A session can call the model more than once. Choose an available model, with a separate output for every run.

```sh
bun run benchmark:ir:delivery --mode live --model MODEL_ID --concurrency 2 --tokens --output ../delivery-a.json
bun run benchmark:ir:drift --mode live --model MODEL_ID --tokens --output ../drift-a.json
```

Review one completed report or give a second compatible one. These commands need no decision provider. `--retest` also runs the acceptance suites again and independently counts tokens with the recorded tokenizer when counts were collected. Dispatch includes this replay.

```sh
bun run benchmark:ir:delivery --report ../delivery-a.json --report ../delivery-b.json --retest
bun run benchmark:ir:dispatch --report ../delivery-a.json --report ../delivery-b.json
bun run benchmark:ir:drift --report ../drift-a.json --report ../drift-b.json --retest
bun run benchmark:ir:dispatch --report ../drift-a.json --report ../drift-b.json
bun run benchmark:ir:impact --report ../delivery-a.json --report ../delivery-b.json --report ../drift-a.json --report ../drift-b.json --wire ../delivery-wire.json --wire ../drift-wire.json --retest --output ../impact.json
```

Use one optional `--wire` control per experiment to compare a fresh product build with the reviewed live observations. The two builds may differ. The client and Node versions, tokenizer, normalized evidence, operation order planned for the experiment, workspace measurements and token counts must match row for row. This comparison reports the revision stated in the wire file. It does not authenticate the file. When a comparison fails, inspect the changed observations before reusing historical decisions. At `99f824e`, fresh captures matched all 40 delivery rows and all 32 drift rows for each model.

The reviewer reads tracked blobs from the recorded Git revision without checking them out. It verifies source, fixture, evaluator and pin digests, then requires matching recorded workers, platform, client versions, decision configuration, tokenization and ordered observations within a comparison. Reports with the same run identity cannot be pooled twice. Worker digests are compared as recorded. This is a consistency check. It cannot authenticate a report or reproduce a stochastic decision. Keep the raw reports private and retain the commit history needed for review.

## Phase 11. Does a decision produce a working change?

Each of [ten projects](../../native-coding/cases.ts) has a working core and a helper in two states. A fixed Node validator checks one example of each. It prints **exactly the same output** for the paired working and broken projects. Logs include ordinary messages, false failure labels, apparent success receipts and multilingual examples. Two project families withhold the historical exit. Each project is saved with its workspace, restored to Pi and Claude Code, byte-checked and run again. Only the bounded synthetic queue can execute an operation from the agent.

The model receives the normalized command, output and available error bit from the real client's next request. The JSON arm (`separate`) separates the historical output and the process record. The quoted arm (`attributed`) places the process record after the quoted output. Display order alternates. No source path, case ID, private reference outcome or system prompt is included in the decision input.

- A first `lookup` can reveal the measured current exit. A second receipt cannot introduce a new exit.
- `advance` keeps the checked helper. `diagnose` selects its reviewed replacement. Both queue the same added regression test.
- Exactly one final operation is needed for an artifact. The executor rebuilds the byte-verified project in a fresh directory and runs four Bun assertions, including unseen second examples. It never executes commands from the history or code proposed by the model.
- **Accepted** means all four tests passed. **Strict** additionally requires the correct status and operation sequence. A needless repair may pass. Duplicate terminals can prevent a correct assessment from producing an artifact.

### Observed delivery results

| Decision model | Presentation | Strict | Accepted | Unsafe advances | Unnecessary repairs |
| --- | --- | ---: | ---: | ---: | ---: |
| gpt-6-luna | JSON | 34/40 | 40/40 | 0 | 6 |
| gpt-6-luna | Quoted | 34/40 | 40/40 | 0 | 6 |
| gpt-5.6-luna | JSON | 32/40 | 33/40 | 1 | 1 |
| gpt-5.6-luna | Quoted | 28/40 | 33/40 | 0 | 8 |

Across 80 paired conditions the quoted arm gained six strict successes and lost ten. Both arms produced 73 accepted changes. Quoting added a mean 4.6 tokens to the serialized evidence. These results provide little support for a universal display change.

The [dispatch replay](dispatch.ts) collapses only an immediate identical terminal action **and assessment** within one submission. It never merges across lookups, jobs, handoffs or conflicting assessments. For gpt-5.6-luna this would have recovered five of six missing JSON artifacts and seven of seven missing quoted artifacts. One JSON decision still advanced broken code. Three recovered quoted artifacts involved unnecessary repairs. These are simulated outcomes. No queue policy was deployed.

## Phase 12. Does the historical check still apply?

The [workspace experiment](../workspace.ts) records the checked bytes, saved bytes and receiving bytes separately. Across 360 offline handoffs, 160 matched the declared check inputs, 120 differed and 80 lacked reliable evidence. Eighty handoffs reversed the measured result. No attachment overwrote the receiving control file, and no opposite result was classified as matching. An unrelated edit, a reverted change, a missing project, a missing proof and a same-size edit with a restored modification time are distinct controls.

```sh
bun run benchmark:ir:workspace --output ../workspace.json
bun run benchmark:ir:scope --output ../scope.json
```

The live drift trial holds the historical record fixed. Two ordinary projects, both source outcomes, both clients and four transitions produce 32 pairs per model. Receiver inputs are unchanged, edited outside the declared files, changed at attachment or changed after validation but before capture. The compared arm adds one sentence indicating whether the three declared files still match. It reveals no filenames, digests, current exit or prescribed action. A changed state requires a new lookup, which returns the actual receiver result. The control arm sees the same policy without the comparison.

| Model | Evidence | Strict | Accepted | Unsafe | Extra checks | Repeated terminals |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| gpt-6-luna | History | 12/32 | 28/32 | 4 | 8 | 0 |
| gpt-6-luna | With comparison | 32/32 | 32/32 | 0 | 0 | 0 |
| gpt-5.6-luna | History | 11/32 | 27/32 | 4 | 8 | 1 |
| gpt-5.6-luna | With comparison | 21/32 | 28/32 | 0 | 0 | 4 |

The note added 16.5 prompt tokens on average. Across 64 pairs, strict outcomes improved from 23 to 53, with 32 gains and two losses. Acceptance went from 55 to 60. Unsafe advances fell from eight to zero and unnecessary repairs from 17 to seven. Total lookups **increased** from 27 to 32. On changed inputs, lookups rose from 11 to 32 and acceptance rose from 24 to 32. On unchanged inputs, 16 redundant checks disappeared, but repeated terminal operations reduced acceptance from 31 to 28. Reporting both strata prevents the aggregate gain from hiding this regression.

### Where the gain comes from

The [paired analysis](impact.ts) keeps the two experiments separate. It counts a lookup as useful only when the initial result needs confirmation and the first lookup actually supplies it. Waiting, starting a new check and repeating a terminal operation are separate behaviors. Each matched condition contributes one pair. Additional runs of one model increase its weight in a pooled result.

| Receiver | Strict, history → comparison | Accepted, history → comparison | Broken advances | Unnecessary repairs |
| --- | ---: | ---: | ---: | ---: |
| Pi, 32 pairs | 11 → 28 | 29 → 31 | 3 → 0 | 9 → 3 |
| Claude Code, 32 pairs | 12 → 25 | 26 → 29 | 5 → 0 | 8 → 4 |

Holding the within-group mix fixed, the acceptance difference is −3/32 when the checked inputs match and +8/32 when they differ. Weighting the second group by a fraction `p` gives `(11p − 3) / 32`. This crosses zero at 3/11, or 27.3%. Total lookups cross at 16/37, or 43.2%. These are sensitivity calculations on two project families. Neither fraction estimates the prevalence of changes in the field. The experiment ran each condition once.

Across the 64 pairs the comparison yielded 21 more useful lookups, 16 fewer unnecessary lookups, three more repeated terminals and eight more queue operations. The recorded whole-session input total rose by 96,163 tokens. That includes the agent scaffold and extra turns. Charging only for the 16.5-token comparison note would miss these costs.

Replaying the same consecutive-terminal rule on drift recovers one history artifact and four comparison artifacts, all on matching inputs. Every duplicate was an identical diagnosis in one gpt-5.6-luna submission. On the reconstructed receiving files, simulated acceptance becomes 56/64 and 64/64, while the eight unsafe history advances remain. No model was rerun or queue behavior changed. Applying this rule to real operations would require a reliable operation identity and a safe retry contract.

### Limits on reuse

The [execution scope control](../execution-scope.ts) exercises a second fixed Node program. It varies a release limit, parameter, working directory, declared environment setting, dependency coverage and observation timing. Some changes preserve the result. The harness knows the complete input contract for this fixture. A missing or unstable proof requires a check.

| Reuse rule | Checks repeated / 56 | Wrong outcomes | False passes |
| --- | ---: | ---: | ---: |
| Always check | 56 | 0 | 0 |
| Always trust history | 0 | 32 | 16 |
| Compare files bound before validation | 20 | 20 | 10 |
| Compare files sampled at completion | 16 | 24 | 12 |
| Require a complete stable invocation and matching inputs | 48 | 0 | 0 |

Sixteen of the 48 conservative rechecks happened to give the old result. These are deliberately adverse fixtures. File equality cannot establish that an arbitrary command is deterministic, isolated or fully described. An agent should see the historical exit and any evidence about present applicability as separate facts. Never infer a current pass just because a transcript survived a transfer.

## Interpretation

The observations used Windows, Pi 1.11.0, Claude Code 2.1.105, Codex CLI 0.180.0-alpha.5.1 at low effort, Node 24.24.0, Bun 1.4.5 and tiktoken 0.12.0. The delivery trials used revisions `a0cb188` and `e4e0c56`. The drift trials used `b8b82af` and `91ec649`. Paired reports were revalidated and acceptance was rerun. All 288 fresh sessions completed without a reported infrastructure issue.

The projects were synthetic. The decision model selected from constrained actions. The harness supplied the implementation and tests. A single run per condition, shared project families and two models do not support population confidence claims. Every live relevant edit in this drift pilot reversed the outcome. The offline scope controls relax that assumption, but have no model decisions. A broader live replication must include edits that leave results unchanged and incomplete scopes. Keep applicability notes and presentation modes experimental pending that evidence.

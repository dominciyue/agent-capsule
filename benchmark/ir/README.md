# Capsule IR Benchmark

For real agent decisions on resumed Pi and Claude Code requests, see [Agent continuation trials](live/README.md). Live inference is opt-in and runs separately from the offline suite.

The [process display experiment](live/DISPLAY.md) measures the impact and token cost of making shell exits visible in those requests.

The [robustness suite](live/ROBUSTNESS.md) adds seeded round trips, held-out cases, multi-step decisions and matched cross-model reports. See [measured results](live/ROBUSTNESS-RESULTS.md).

The [delivery and workspace trials](live/DELIVERY.md) measure whether a handoff produces a tested change and when a previous validation can still apply.

The [follow-up experiments](RESEARCH.md) cover selective sharing, diagnostic retention, client compaction, repeated saves and incremental transport. They include measured counterexamples and the limits of each prototype.

Use this offline suite to compare how two versions of Capsule preserve evidence during a handoff. Each case supplies synthetic native records or a capture fixture, a destination and an independent expectation. The runner exercises real saves, projections, restores and bundle imports in temporary directories. It never issues a model request, executes a historical command or registers a desktop session.

## Run

Use Bun 1.4.5 and Node 24. Follow the [build instructions](../../CONTRIBUTING.md#build-on-windows-linux-or-macos) in each trusted checkout first. Rebuild after changing a projector. Run these commands from the repository root.

```sh
bun run benchmark:ir --list
bun run benchmark:ir --case IR-003 --case IR-009 --check
bun run benchmark:ir --json
bun run benchmark:ir --output baseline.json
bun --no-env-file test test/ir-scoring.test.ts test/ir-benchmark.test.ts
```

For a broader verification run, use the following commands on a clean build. Quick and extended runs check 12 and 14 stages respectively. They require no installed agent, provider, tokenizer or credentials. The extended run includes isolated malformed commands, larger output matrices and same-tick file rewrites through 16 MiB plus one byte. Allow several minutes.

```sh
bun run benchmark:ir:verify --output ../quick.json
bun run benchmark:ir:verify --extended --output ../extended.json
bun run benchmark:ir:verify --review ../extended.json
```

Recorded runs require clean product and evaluator inputs. Use an unrecorded run while editing. Review checks the stage order, counts, source tree, build fingerprints, pins, platform and Bun version. A later documentation commit can still review the same inputs. Keep the recorded revision reachable. Review checks consistency and does not rerun the stages or authenticate a report. The optional client and compression experiments are separate.

Normal runs print the outcome of each case and return 0 when the suite completes. Use `--check` to return 1 if any expectation is unmet. Invalid input or an incomplete run returns 2. A report is written only after the selected cases finish. Choose a new file each time. The runner refuses to overwrite files.

## Compare two software versions

Use the same runner for both measurements. Pass the path to a second, already built, trusted Git checkout with the same runtime pins. It can predate this benchmark. The runner imports that checkout's TypeScript modules, so it executes code from that directory with local permissions. Use a separate invocation per version.

```sh
bun run benchmark:ir --checkout ../capsule-base --output before.json
bun run benchmark:ir --checkout ../capsule-candidate --output after.json
bun run benchmark:ir:compare --base before.json --candidate after.json
```

The comparison prints JSON with individual regressions, improvements, remaining failures and measurement deltas. A passing check that starts failing returns 1 even if a different check improves. No new regressions returns 0. Incompatible or inconsistent reports return 2. A missing case or changed expectation cannot silently improve the score. Comparisons require matching case and check sets, evaluator fingerprint, runtime pins, platform, architecture and Bun version.

The report records the tested revision, dirty flag, source digest, worker digest and evaluator digest. The source digest covers JS and TypeScript in `src` and `integrations`. The worker digest covers the built capture worker and Pi projector. The evaluator digest comes from the runner checkout, including the native transcript reader. Text digests normalize CRLF. Use clean checkouts for published comparisons. Keep local reports outside Git unless reviewed for publication.

### Seeded checks against a release candidate

Use `--checkout` on both sides of a seeded comparison, even when one product is the current checkout. This loads a trusted, prebuilt product and exercises its default display only. Each sample has ten observations across inline and shuffled events, including Pi and Claude round trips. Without `--checkout`, the research build also runs the adaptive and attributed displays for 26 observations per sample. The report lists the actual `displayModes`. Compare runs with matching modes, profile, seed, batch size, sample counts, evaluator and runtime pins.

```sh
bun run benchmark:ir:invariants --checkout ../capsule-candidate --seed 3356681 --size 156 --os-exits --output ../native.json
bun run benchmark:ir:invariants --checkout ../capsule-candidate --seed 3356681 --size 156 --os-exits --receipts --output ../receipts.json
```

Receipt fixtures mark the result as a Capsule import so that the product can validate its call ID, version and outcome. This profile tests historical facts before and after recapture. It does not measure whether a model would act on them.

The [strict scorer](process-score.ts) pairs each expected ID with exactly one call and result. It accepts out-of-order parallel results and checks the command, name, text blocks, source, status, numeric code and independent tool error. The display contract covers only these bounded synthetic inputs. Unexpected annotations or changed block boundaries are reported as output differences even when a human might interpret the text the same way. [Mutation tests](../../test/ir-process-score.test.ts) exercise missing and duplicate IDs, swapped results, partial text, extra blocks and contradictory metadata.

Use `mismatches.results` over `counts.resultChecks` for the fraction of expected result observations with any mismatch. Each job counts once per route even if its status, code and flag all differ. `counts.failed` is the total across `mismatches.byField`, including unmatched IDs reported separately with `job: null`. It can exceed the number of expected observations. The detailed examples stop at 32 and the totals continue counting. Re-run both sides when the evaluator changes.

### Process holdout

The [holdout](process-holdout.ts) is a separate default-mode experiment. It keeps the original 21 cases, 119 checks and existing verification plans stable. Each round creates 20 [synthetic jobs](holdout-fixtures.ts) with unique commands. Parallel results arrive in reverse order, followed by late completions. Some jobs have identical output but differ in their import marker, receipt binding, outer error, printed expression or text block boundaries.

Each job contributes nine observations. Score the source View once, then inspect each receiver file, its recaptured View, the return file in Codex and the returned View through both Pi and Claude. The [file reader](process-native.ts) checks the actual written result, including the error flag or bound receipt, before recapture. These tests use temporary profiles and do not send model requests. Only point `--checkout` at a trusted, built Git tree.

```sh
bun run benchmark:ir:holdout --checkout ../capsule-base --seed 187125961 --rounds 3 --batch-size 7 --output ../base.json
bun run benchmark:ir:holdout --checkout ../capsule-candidate --seed 187125961 --rounds 3 --batch-size 7 --check --output ../candidate.json
bun run benchmark:ir:holdout --base ../base.json --candidate ../candidate.json
bun --no-env-file test test/ir-process-score.test.ts test/ir-process-holdout.test.ts
```

Use new output files. A recorded trial requires a clean product tree. The default run reports gaps without failing. With `--check`, a mismatch or unmatched record returns 1. Comparison returns 1 on a new failure even if another field improved. Invalid inputs return 2. Comparison checks the evaluator, expected job and route list, totals, inputs, runtime and pins. Change either the product or the batch size in each comparison. Reports contain failure field names and product fingerprints. They omit raw transcripts. Validation checks internal consistency and cannot authenticate recorded observations.

`mismatched` counts affected job and route pairs once. `evidenceOnly` is the subset limited to process metadata, which includes missing structured state on older versions. `byField.error` counts incorrect tool error flags and `byField.output` includes changes to annotations and block boundaries. Fields can overlap. Repeated views of the same job are dependent observations. These counts cannot estimate the percentage of users who would make a wrong decision.

The development seed is 724. The first held-out run uses seeds 187125961 and 3860963077, three rounds each and batch sizes 1, 7 and 32. Freeze the scorer and fixtures before measuring. After inspecting the results, treat these seeds as regression inputs and reserve fresh seeds for later evaluation.

The [study review](review-holdout.ts) checks the full two-seed grid across two product versions. It rejects missing runs, mismatched file labels and mixed product revisions within one arm. Both a new failure and a changed set of failed fields across batch sizes return 1. See [the first measured study](RESEARCH.md#18-do-process-outcomes-survive-changes-in-transport-and-batching) for reproduction and interpretation.

The [paired continuation trial](live/PROCESS.md) takes the first round of both seeds through the installed clients, real queue decisions and independent project acceptance tests. It measures repeated submissions, incorrect first actions and strict task completion separately.

## What is measured

| Cases | Evidence and expected behavior |
| --- | --- |
| IR-001–004 | Codex to Pi and Claude Code. Single-variable changes to child exit codes, native command-end events and stdout. Check outcome distinctions, explicit flags, command order and paired results. |
| IR-005–008 | Compare ordered authored turns including corrections, prohibitions, repeated prompts and ambient input. IR-007 also checks Codex replay and DSH. |
| IR-009–011 | Verify Pi ancestry and edits against hand-authored expectations. A Codex compaction must survive as hidden Pi context without adding an authored turn. |
| IR-012 | A fresh restore must recover the captured file. Attaching with `skip-workspace` must preserve the receiver's different version. |
| IR-013–014 | Return to Codex through Pi or Claude, check archive bytes and recaptured results, then test authored dialogue across Codex → Pi → Claude → Codex. |
| IR-015–016 | Import a bundle twice. Compare full projection with delta import after linear and branched appends, including the expected active turns. The delta check tests object transport. It makes no assumption that the parser supports incremental capture. |
| IR-017–018 | Keep a private terminal as historical data. Derive a one-turn text share and scan the complete reachable object graph for an excluded marker. |
| IR-019 | Compare 64-byte and 1 MiB tool outputs. Report bundle, Native and View message bytes. Check Pi output exactly. Temporary path lengths can affect total bytes, so prefer the within-run difference. |
| IR-020 | Use an explicit Pi registry capture to vary whether the same read call is custom or built in. Inspect DSH arguments and the conversion receipt. |
| IR-021 | Pair interleaved and late Codex process events with their results. Check exact exit codes, states and error flags after Pi and Claude recapture and on return to Codex. Reject synthetic command-end events. |

[Scoring](score.ts) compares declared observations with fixture expectations. A paired difference is necessary to distinguish known and unknown results. Additional checks reject contradictory structured exit evidence. Arbitrary prose is not interpreted. Outcome readers inspect result text, error flags and structured status. IDs or timestamps never count as evidence of success. A process exit alone cannot establish completion of a business task.

The [native reader](../../test/regression-corpus/native-surface.ts) reads the target file independently of recapture. Use the [migration benchmark](../README.md) for actual next requests, sandboxed tool execution and live task quality. The cases here deliberately target defects. Their failure fraction does not estimate a user's migration failure rate.

## Baseline and CI

On Windows, the original 20 scenarios reproduced 16 unmet checks out of 110 on `79057c9`. The process status fix in `df1098a` passed all 110 with the same evaluator. Adding IR-021 brings the suite to 119 checks. With independently rebuilt products and the evaluator from `99f824e`, the expanded suite had 21 unmet checks on `79057c9` and zero on `99f824e`. All 21 differences were improvements. Re-run both sides if the evaluator changes.

| Case | Unmet | Observation |
| --- | ---: | --- |
| IR-001 | 4 | Missing and null exit codes collapse to the same target result as zero. |
| IR-002 | 5 | Three distinct native inputs produce one View outcome. Neither target distinguishes zero from absent or flags the failure. |
| IR-004 | 3 | An error marker inside stdout changes the View and both target error flags. |
| IR-013 | 4 | After returning to Codex, unknown and zero collapse and the structured failure flag is lost. |
| IR-021 | 5 | The source View, two recaptures and two return trips lose exact numeric outcomes. |

[Unit tests](../../test/ir-scoring.test.ts) check the evaluator with duplicate, missing, invented, reordered and contradictory records. The [integration gate](../../test/ir-benchmark.test.ts) requires every check to pass. All five scenarios remain in the suite as regression cases.

### Process evidence

For a Codex shell call, a unique native command-end event supplies the exit code, even if the event follows the result. Duplicate events or reused call IDs make this evidence ambiguous. When no event is present, capture checks for a previously imported receipt or a complete provider header before the output boundary. Code-mode children keep their own frame evidence. Output-only chunks cannot erase a recorded exit. Conflicting codes, null and missing codes do not establish a successful exit.

The View and Pi carry `details.processStatus`. Claude displays a separate note for a typed Codex exit or an unknown code-mode child outcome. Generated Claude and Codex transcripts can carry a versioned `capsuleProcessStatus` on the enclosing row, bound to the tool call ID. It contains only a state and an optional numeric code alongside its version and ID. This lets Capsule recapture the outcome without guessing from stdout or generating a native command-end event. A client that rewrites a transcript or supplies its own request archive may drop this extra metadata. These cases measure offline handoffs before a live continuation.

## Add a case

Choose the next stable ID in [cases.ts](cases.ts). Start with the smallest synthetic contrast and a control. Specify the observation point, the expected facts and the forbidden changes. Keep case IDs and check keys stable across product revisions. Include at least one adverse mutation for new scoring logic. Build inputs from invented data in [fixtures.ts](fixtures.ts), with no personal paths or real sessions. Check both the expected receiver behavior and the evidence that must remain in the archive, when applicable. Re-run both measurements whenever the evaluator changes.

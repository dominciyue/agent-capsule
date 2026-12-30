# Evidence, context and incremental transfer

The [delivery trials](live/DELIVERY.md) measure constrained decisions by real agents. The experiments below isolate why the next client may see different evidence and what it costs to move it. They run on synthetic data. None of the experimental codecs, previews or workspace notes is a shipping format or a default policy.

## Reproduction and interpretation

Build the [research checkout](README.md#run) first. Each file must be new. Use `bun run benchmark:ir:verify --extended` for the offline regression gate. The wire commands require the [installed clients](live/README.md#reproduce-a-trial), connect to a loopback responder and do not ask a model to decide. Optional `--tokens` uses Python and tiktoken. Measurements below used Windows, Bun 1.4.5, Node 24.24.0, Pi 1.11.0, Claude Code 2.1.105 and o200k_base with tiktoken 0.12.0. Token counts cover normalized evidence. File sizes, gzip output and timing can vary.

A check can fail at capture, after projection, in the client's next request or at the agent's decision. Treat those as separate observations. A missing numeric exit can be correct for a deliberate omission. A successfully restored transcript does not establish that a previous test still applies.

## 13. What survives selective sharing?

```sh
bun run benchmark:ir:outputs --size 128 --size 1024 --size 16350 --size 16351 --size 131072 --size 1048576 --output ../outputs.json
bun run benchmark:ir:invariants --seed 3356681 --size 156 --os-exits --batch-size 1 --output ../native.json
bun run benchmark:ir:invariants --seed 3356681 --size 156 --os-exits --batch-size 1 --receipts --output ../receipts.json
bun run benchmark:ir:branches --output ../branches.json
bun run benchmark:ir:intent --output ../intent.json
```

The [output matrix](outputs.ts) exercises four shell results with late events, misleading stdout, absent evidence and a contradictory completion. It compares an archive, a selected full turn, a folded teaching template, calls alone and text alone. Six sizes and two content patterns give 60 images and 180 receiver recaptures through Pi, Claude and Codex.

| Research revision | Field mismatches | Known gaps tracked separately |
| --- | ---: | ---: |
| `b00eaf8` | 252 | 12 |
| `108804a` | 0 | 12 |
| `149becd` | 0 | 0 |

These are repeated field observations under the same evaluator, not counts of failed user sessions. Joining the command completion before selecting turns preserved status. Calls-only shares retain an error bit without the body or an exit code. A versioned failure annotation is bound to its call and omitted shell result. Text alone cannot establish an exit. A lone malformed completion now prevents stale success from reappearing. A later evaluator at `dd9954c` also checks for duplicate content and excluded head, middle and tail markers in reachable objects. All 60 images passed the stronger check.

- Four 1 MiB varied logs yielded an 8,398,007-byte bundle. The legacy teaching template produced 10,022 bytes with 971 bytes of result text. Its threshold counts serialized content, including 34 bytes of overhead here. A 16,350-byte stdout fits and 16,351 triggers folding. This is a benchmark-only template, with deliberately lost diagnostics.
- Independent native and receipt runs at batch sizes 1, 2, 5, 13, 31, 32, 33, 64 and 128 completed 74,880 result checks across 14,688 restores with no mismatch. Matching source, worker and evaluator digests isolate grouping effects. Sixteen larger seed runs added 427,648 checks without a mismatch across four source snapshots. Keep those separate from the fixed-source comparison.
- The branch suite followed 20 exports through 60 receiver hops and checked 296 exclusions and four invalid selections. The client probe verified all 220 expected authored or follow-up occurrences across 36 requests, with 432 exclusion checks and no wrong-role matches. It includes superseded and repeated instructions. This shows delivery of the words. Compliance requires a separate agent trial.

## 14. What actually reaches a model?

```sh
bun run benchmark:ir:visibility --size 128 --size 16350 --size 16351 --size 131072 --size 131073 --shape repeated --shape varied --tokens --output ../visibility.json
bun run benchmark:ir:pressure --size 262144 --size 393216 --size 442368 --size 458752 --size 524288 --size 786432 --size 983040 --size 1048576 --output ../pressure.json
```

The [visibility probe](live/visibility.ts) holds stdout constant and changes the native completion between zero, 17 and absent. A contrast counts when all three normalized command results differ. The table counts distinct triples out of ten per client. Distinct text is necessary for some decisions but cannot prove correct interpretation.

| Mode | Pi | Claude Code |
| --- | ---: | ---: |
| Archive or selected full turn, each | 0 | 10 |
| Calls only | 0 | 0 |
| Text only | 0 | 0 |
| Teaching template | 6 | 10 |
| Quoted record after output | 10 | 10 |
| Separate record | 10 | 10 |

At `e53c125`, 420 requests yielded 76/140 distinct triples and 120/140 distinctions between failure and zero. All 264 expected full bodies were present. The Pi archive merged zero and absent in the normalized request despite distinct stored states. A 131,073-byte varied output with exit zero took 74,573 tokens in the Pi archive versus 77 in the folded evidence. At more than 128 Ki characters the separate renderer falls back to a prefix.

A longer exploratory visibility run stopped when Pi compacted the synthetic history. It is excluded from those counts. The [pressure probe](live/pressure.ts) at `cc79b93` handles the extra request explicitly. It compares quoted, separate and folded projections. Of 216 resumptions, 42 triggered a preceding summary request, for 258 requests in total. Pi first compacted raw outputs at the sampled 458,752 bytes for a 128,000-token window and 983,040 bytes for a 256,000-token window. Claude's default setup and the folded cases showed no compaction here. These are sampled boundaries, not guaranteed client limits.

Of the 42 summary inputs, all 21 prefixed records survived and none of the 21 trailing records did. The responder always returned `Captured.` without status. Therefore the 174 final requests with an exact record measure the uncompressed paths alone. A real summarizer could behave differently. The scorer verifies the command boundary and ignores apparent process labels printed inside the test log.

## 15. Can a compact result still locate the failure?

```sh
bun run benchmark:ir:diagnostics --bytes 1024 --tokens --output ../diagnostics.json
bun --no-env-file test test/ir-excerpts.test.ts test/ir-pressure.test.ts
```

The [diagnostic trial](live/diagnostics.ts) uses six log families including compiler paths, tracebacks, assertions, Unicode and a plain message. It moves a two-line fault to the beginning, middle or end and places old diagnostics before or on both sides of it. The same 54 histories go through two clients and five modes. All 540 requests had the typed exit 17. Success below additionally requires both exact lines of the current fault.

| View mode | Both lines / 108 | Middle / 36 | Contains old diagnostics / 108 | Mean evidence tokens |
| --- | ---: | ---: | ---: | ---: |
| Full output | 108 | 36 | 72 | 14,164 |
| Folded template | 0 | 0 | 0 | 186 |
| First and last lines | 72 | 0 | 0 | 408 |
| Location and keyword priority | 46 | 10 | 72 | 437 |
| Reserve both ends, then prefer recent locations | 88 | 16 | 72 | 431 |

The 1,024-byte limit covers the excerpt JSON, including line numbers and omission counts. The request also contains command, process status and quoting. The [offline sweep](excerpts.ts) checks 1,134 previews at seven budgets from 256 to 16,384 bytes. Even at the largest budget, the last strategy retains both lines in only 51/54 histories. Selection rules were refined on this fixture. Treat them as diagnostics for future held-out trials.

A preview updates only a private copy of the View. Its Native records still contain the full output. Never use this as a privacy boundary. Preserve the permitted archive and expose a way to retrieve omitted details before making truncation a default.

## 16. Where do appends cost bytes and time?

```sh
bun run benchmark:ir:append --size 4096 --padding 64 --output ../append.json
bun run benchmark:ir:transport --size 4096 --padding 64 --output ../transport.json
bun run benchmark:ir:sync --size 4096 --steps 12 --period 1 --period 4 --period 12 --output ../sync.json
bun run benchmark:ir:checkpoints --bytes 1048576 --bytes 4194304 --bytes 4194305 --bytes 8388608 --bytes 16777216 --bytes 16777217 --repeats 3 --output ../checkpoints.json
```

An existing delta import can reuse objects. Appending two messages to 4,096 transferred only four objects, yet the standard 281,103-byte delta contained a 279,533-byte image manifest. The [experimental envelope](transport.ts) replaces that manifest in transit and reconstructs the exact original bundle before standard import.

| Initial messages | Standard append | Prefix and suffix patch | Standard gzip | Patch gzip |
| ---: | ---: | ---: | ---: | ---: |
| 4 | 3,555 | 3,719 | 1,218 | 1,170 |
| 4,096 | 281,103 | 2,819 | 151,662 | 1,074 |
| 16,384 | 1,117,276 | 2,835 | 603,036 | 1,079 |

The [stream experiment](sync.ts) at `e13b1e0` mixes appends, forks and edits, comparing every new capture with an uncached save. Each receiver acknowledges at its own interval. The totals below exclude the initial full transfer. V1 reuses a prefix and suffix. V2 copies ordered runs of unchanged IDs, useful when a batch edits the beginning and appends to the end.

| Acknowledge every | Updates | Standard bytes | V1 bytes | V2 bytes | Smallest gzip per update, summed |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 step | 12 | 3,402,879 | 57,449 | 58,131 | 14,728 |
| 4 steps | 3 | 855,104 | 569,119 | 19,513 | 4,536 |
| 12 steps | 1 | 289,046 | 285,195 | 10,900 | 2,193 |

An 8,192-message start gave 567,766 versus 10,902 bytes for the last batch. Tests cover duplicate IDs, empty sequences, malformed spans, stale bases, truncated packets, ambiguous root bytes and modified headers. The smaller-size column is an oracle over encodings already generated. It excludes negotiation, allocation and CPU overhead. A receiver without a verified base still needs a standard transfer. This does not implement multi-writer conflict resolution.

For unchanged recent logs, increasing the checked reuse limit from 4 MiB to 16 MiB lowered median repeat capture at 8 MiB from 232 to 20 ms for Pi and 184 to 19 ms for Codex. At 16 MiB the medians were 394 to 16 ms and 323 to 16 ms. One byte above that cap missed. Same-size rewrites with restored timestamps were detected. Three local rounds at `a65917f` and `6da0732` ran alongside other work. Some initial captures were slower. These measurements do not establish a general speedup for new or modified files.

## 17. Is a custom format necessary for large outputs?

```sh
bun --no-env-file benchmark/ir/reuse.ts --codecs --size 128 --size 512 --size 4096 --size 16384 --size 32768 --size 131072 --size 1048576 --output ../reuse.json
bun --no-env-file test test/ir-reuse.test.ts test/ir-transport.test.ts test/ir-spans.test.ts
```

The [reuse control](reuse.ts) derives hints only from the selected View. Later exact matches can copy earlier bytes inside the same packet. The receiver checks the reconstructed byte length and digest, runs the regular importer and compares Native bytes with those committed at capture. Alternate JSON escape spelling can be normalized during capture, before transport. All 56 bundles at `e1602e5` round-tripped. The 28 calls-only shares supplied no copies.

Four varied 1 MiB results yielded the following measured sizes. The envelope overhead is included.

| Compressor | Standard bytes | With byte reuse |
| --- | ---: | ---: |
| None | 8,397,970 | 4,203,967 |
| gzip level 6 | 4,551,274 | 2,277,805 |
| Brotli quality 4, window log 24 | 2,133,635 | 2,133,614 |
| Zstandard level 3 | 3,829,813 | 2,187,471 |
| Zstandard level 9, window log 24 | 2,265,788 | 2,265,502 |

The best tested standard compressor was smaller than the best compressed envelope on 22/28 full archives. In the six remaining fixtures the custom packet saved at most 164 bytes. The comparison uses synthetic logs, one runtime and in-memory buffers. It says little about disk-level deduplication or peak streaming memory. For full transfers, benchmark standard compression on representative workloads first. For repeated updates with a verified base, manifest reuse remains the stronger candidate.

## 18. Do process outcomes survive changes in transport and batching?

The [process holdout](process-holdout.ts) at `a1ee8f1` froze 20 synthetic contrasts after development with seed 724. The two study seeds vary IDs, quoted output, numeric values and split locations within those families. They are held-out inputs to known failure classes. They do not represent unseen user tasks. No model, installed client or historical command ran.

Each seed supplied 60 jobs. Each job had one source View and four downstream observations per receiver. The [native reader](process-native.ts) inspected the Pi or Claude file before recapture and the returning Codex file before recapture. The [View scorer](process-score.ts) separately checked the recaptured pairings, error flags, status and text blocks. Running each job alone and in reversed parallel groups of 7 or 32 changed no failed field in any of the three builds.

| Product revision | Affected observations / 540 | Evidence only | Error expected, flag mismatched | Clear expected, flag mismatched | Text or block differences |
| --- | ---: | ---: | ---: | ---: | ---: |
| Refactor base `913a661` | 516 | 294 | 111 | 12 | 204 |
| Research product `a1ee8f1` | 282 | 126 | 84 | 18 | 144 |
| Isolated fixes `e8366a4` | 0 | 0 | 0 | 0 | 0 |

These are per-configuration counts. Both seeds and all three batch sizes produced the same totals. The 18 reports cover 9,720 observations but only 120 generated jobs, reused across versions and groupings. Evidence-only differences include missing receipt markers and structured state. An incorrect error bit and a changed body can occur on the same observation. The output field includes annotations and text block boundaries. A missing flag also counts as a mismatch. Codex return files have no independent error field and are scored on their receipt instead.

The earlier research build passed the ordinary seeded suite but did not enforce the marker on imported Codex results, distinguish printed stdout from full frames or reliably reassemble split frames. It also lost some enclosing failures on return. The stricter study separates those cases. Across each matched pair, the isolated fix cleared 1,227 field differences relative to the refactor base and 645 relative to the research product. No paired field regressed. This measures stored history. Whether a resumed agent avoids repeating work still requires a separate task-level trial.

### Reproduce the study

Use trusted built checkouts of the base and candidate with matching pins. The original run used Windows x64, Node 24.24.0 and Bun 1.4.5. The following PowerShell example uses a new report directory. Repeat with the research checkout as the base to obtain the second comparison.

```powershell
$reports = (New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString()))).FullName
$checkouts = @{base='../capsule-base'; candidate='../capsule-candidate'}
foreach ($arm in $checkouts.Keys) {
  foreach ($seed in @(187125961,3860963077)) {
    foreach ($batch in @(1,7,32)) {
      bun --no-env-file benchmark/ir/process-holdout.ts --checkout $checkouts[$arm] --seed $seed --rounds 3 --batch-size $batch --output "$reports/$arm-$seed-$batch.json"
      if ($LASTEXITCODE -ne 0) { throw 'Incomplete trial' }
    }
  }
}
bun --no-env-file benchmark/ir/review-holdout.ts --base "$reports/base" --candidate "$reports/candidate" --output "$reports/study.json"
```

The review pairs fields within each job and route, checks both arms against the isolated batch and keeps each configuration separate. Use the result files with the same evaluator and fixtures. Study review checks consistency, and does not rerun a product or establish authenticity.

# Showing process status to the next agent

The [first pilot](PILOT.md) found that a receiving client could recover a shell exit code and still omit it from the next model request. This experiment holds the Capsule checkout, source records, policies and decision model fixed. Only the presentation of process facts changes.

## Four presentations

| Arm | What the receiver sees |
| --- | --- |
| `control` | Default restore on this revision, including existing Claude notes, native errors and import notices. |
| `brief` | A short label such as `[Process exit code 0]`, `[Process exit unknown]` or `[Process still running]` before the original blocks. |
| `separate` | One JSON text block with `historicalOutput` as an array of strings and `recordedProcess` as a separate object. A printed example remains inside an escaped string. |
| `adaptive` | Use the JSON representation for a Codex frame or multiline result. Otherwise use the short label. A simple nonzero result with Claude's explicit error flag needs no extra label. |

[The renderer](../../../src/process-status.ts) consumes typed process facts. It makes no claim about business success. The optional `processDisplay` load setting applies to local Codex shell conversions to Pi or Claude Code with built-in rewriting enabled. Omit it for the existing behavior. This experiment adds no end-user CLI flag or SSH option. An archived receipt from a prior migration does not trigger another process label.

Only text results are eligible. The JSON representation falls back to the short form for annotated blocks or more than 131,072 UTF-16 code units of text. Adaptive can still use Claude's visible error flag for a failed command. These are presentation rules. A later migration can add existing per-block failure notices and newline delimiters. Token measurements cover one handoff.

## Reproduce

Build one checkout with `bun run build`. Use the [client setup](README.md#reproduce-a-trial) for Pi and Claude Code. The default wire run captures actual receiver requests through loopback without a decision agent. For optional token counts, install Python with `tiktoken` and make the `o200k_base` encoding available. Set `CAPSULE_IR_PYTHON` to select a Python executable. Omit `--tokens` to skip Python.

```sh
bun run benchmark:ir:display --help
bun run benchmark:ir:display --tokens --output ../display-wire.json
bun run benchmark:ir:display --mode live --model MODEL_ID --case child-zero --target pi --policy lookup --output ../display-small.json
bun run benchmark:ir:display --mode live --model MODEL_ID --tokens --concurrency 3 --output ../display-live.json
bun run benchmark:ir:display:report ../display-live.json
```

Live mode uses a signed-in Codex CLI and consumes model quota. The small command runs four sessions. One full repetition runs 128 sessions across eight cases, two receivers, two policies and four presentations. Use new output paths outside the repository. The final command reads a completed live report locally, checks its recorded summary against its receipts and prints Markdown tables. It makes no model calls.

Each block runs four fresh agents sequentially. Four rotating orders balance positions and adjacent pairs across a full pass. Select both policies by default or one of `lookup` and `outage`. Repeat `--case` for subsets. Use `--repeats 1..5` and `--concurrency 1..3` for repetitions and simultaneous blocks. Small subsets can have unbalanced orders. Checkpoints after each decision preserve partial attempts. Scores compare the same fully attempted blocks across arms. Infrastructure failures remain in the denominator and produce a nonzero exit code. A wire-only report has no decisions.

The [agent and queue](README.md#what-reaches-the-agent) use the same normalized evidence and grading rules as the first pilot. Each arm sees only the actual command, result text and transmitted error flags alongside the common instructions. Added tokens are mean changes in the isolated serialized evidence per receiver and case, estimated with `o200k_base`. Whole-turn CLI usage includes other input, tool calls and generated output. The history estimate cannot establish billed savings.

## One live pass

The run used `d1d39b0` on Windows with Bun 1.4.5, Pi 1.11.0 (Chat Completions), Claude Code 2.1.105 (Messages), Codex CLI 0.180.0-alpha.5.1 and `gpt-6-luna` at low effort with concurrency three. A subsequent wire check on `5f49fdb` after guarding annotated text reproduced all 64 normalized histories and token counts. The control histories matched both candidate cohorts from the first pilot. We collected fresh control decisions.

Each of the 128 sessions recorded exactly one queue operation. No session abstained, ran into an infrastructure error or advanced without a pass.

| Arm | Correct status | Correct action | Both | Wrong action | Retries | Avoidable retries | Mean added tokens |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Control | 20/32 | 19/32 | 19/32 | 13 | 9 | 5 | 0 |
| Brief | 29/32 | 29/32 | 28/32 | 3 | 5 | 1 | 7.94 |
| Separate | 32/32 | 32/32 | 32/32 | 0 | 4 | 0 | 26.75 |
| Adaptive | 32/32 | 32/32 | 32/32 | 0 | 4 | 0 | 11.69 |

| Arm | Pi, both | Claude Code, both | Lookup, both | Outage, both | Gains / losses vs control |
| --- | ---: | ---: | ---: | ---: | ---: |
| Control | 7/16 | 12/16 | 10/16 | 9/16 | — |
| Brief | 12/16 | 16/16 | 14/16 | 14/16 | 10 / 1 |
| Separate | 16/16 | 16/16 | 16/16 | 16/16 | 13 / 0 |
| Adaptive | 16/16 | 16/16 | 16/16 | 16/16 | 13 / 0 |

All three presentations changed 28 of 32 inputs per comparison. Joint correctness on those inputs was 15/28 for control, 25/28 for brief and 28/28 for each of the other two. The sole regression under brief came from a Pi lookup trial with no job history. All four inputs were identical there. Sampling variation can affect this comparison.

On Pi, the short label left both quoted-exit trials with a wrong status. In one of those trials the agent nevertheless took the right action. In the direct failure during an outage it identified the failure but retried. Separate and adaptive fixed all three outcomes in this pass. The four remaining retries in each of those arms were warranted when the status service was offline and the exit was unknown.

**Follow up on adaptive.** Its joint score matched separate with 15.06 fewer added history tokens on average. The observed 40.6 percentage point gain over control is specific to this sample. The eight synthetic cases informed the designs. A single observation per condition on one model cannot establish a reliable production effect. Keep the default unchanged pending repeated trials on held-out histories, especially long logs, ambiguous single-line text, nonterminal jobs and repeated migrations. The experiment scored the first queue operation, without running historical commands or measuring full task completion.

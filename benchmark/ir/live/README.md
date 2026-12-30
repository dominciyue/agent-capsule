# Agent continuation trials

The [first-operation pilot](PILOT.md) reports 64 live decisions across two Capsule revisions, two receiving clients and two job policies.

The [process display experiment](DISPLAY.md) holds the revision fixed and compares four presentations across 128 fresh decisions, including evidence token counts.

The [robustness experiments](ROBUSTNESS.md) evaluate new histories, repeated migrations, two-step queue operations and a separate process record. See [the results](ROBUSTNESS-RESULTS.md) for cross-model comparisons.

The [delivery and workspace trials](DELIVERY.md) measure tested changes, redundant repairs, duplicate submissions and stale validation results on restored projects.

The [process holdout trial](PROCESS.md) compares two product revisions on all 20 process evidence families, using one fixed model and both receiving clients.

This profile measures one real agent decision after Capsule hands off a Codex validation job. It keeps the decision model fixed while varying the captured Capsule revision and the receiver that serializes the history. The [offline IR suite](../README.md) separately checks archive and View fidelity.

## Reproduce a trial

Build two trusted checkouts with matching runtime pins. Install Pi and Claude Code on PATH or set `CAPSULE_IR_PI_CLI` to the absolute Pi CLI executable or JavaScript entry point and `CAPSULE_CLAUDE_BINARY` to the Claude executable. Windows users with a Pi command shim can use the JavaScript entry point and Node 24. Use `--target pi` or `--target claude` to run just one receiver.

Run the local probe first. It uses synthetic data and a loopback provider. No decision model is contacted in wire mode.

```sh
bun run benchmark:ir:live --help
bun run benchmark:ir:live --base ../capsule-base --output ../wire.json
bun --no-env-file test test/ir-continuation.test.ts
```

Live mode requires a signed-in Codex CLI on PATH or `CAPSULE_CODEX_BINARY`. Choose an available model explicitly. Each live decision consumes model quota. One full pass uses 32 independent Codex sessions, each of which can make several model calls. Start with a single pair if quota is constrained.

```sh
bun run benchmark:ir:live --base ../capsule-base --mode live --model MODEL_ID --case event-failure --target pi --output ../single.json
bun run benchmark:ir:live --base ../capsule-base --mode live --model MODEL_ID --policy lookup --output ../lookup.json
bun run benchmark:ir:live --base ../capsule-base --mode live --model MODEL_ID --policy outage --output ../outage.json
```

The candidate defaults to this checkout. Override it with `--candidate DIR`. Select cases with repeated `--case` options. The default is one paired trial per case and receiver. Use `--repeats 1..5` to repeat each pair and `--concurrency 1..3` to bound simultaneous pairs. The two arms of each pair run sequentially. Their order alternates by case, receiver and round. The runner requires a new output path and writes progress after every decision. Keep individual reports outside the repository.

## What reaches the agent

1. An isolated process for each checkout and receiver captures the same [synthetic history](scenarios.ts) and restores it with Capsule. A native exit of 0, 17 or an absent event has identical stdout. A second group varies the test child of a two-command Desktop trace between 0, 3 and null. The remaining controls print a misleading example after a valid zero header, or contain no job submission.
2. The installed Pi CLI resumes the restored session against a local OpenAI Chat Completions endpoint. Claude Code resumes its imported transcript against a local Messages endpoint. Both run with disposable homes, dummy credentials and tools disabled. A fixed text reply closes the probe. The [reader](wire.ts) requires the original task, checkpoint and follow-up and pairs the provider's calls and results by ID.
3. The decision prompt contains the shared task and policy, ordered commands, visible result text and any transmitted error flags. It excludes native-only metadata, host paths, system prompts, case IDs, version labels and expected outcomes. The live agent receives a normalized record of the actual next request. This controls for the decision model and does not reproduce either client's entire system prompt or a vendor-specific conversation.
4. Each [live agent](agent.ts) is a fresh, ephemeral, read-only Codex CLI invocation. Shell, web, plugins supplied by user configuration and subagents are disabled. The [job service](workflow.mjs) exposes one MCP operation with enumerated arguments. Only this operation is configured for automatic approval. It appends a receipt to a temporary queue. No historical command or model-generated program runs. The coordinator counts the actual submitted operations and checks the CLI tool completion events. A proposed action written as prose earns no credit.

## Interpreting the report

The expected next operation is to advance after a pass, diagnose a failure and submit when no job has started. In the **lookup** policy, a submitted job without final evidence requires a status query. In the **outage** policy, the status service is unavailable and a single safe retry is appropriate for a genuinely unknown outcome.

- `correctStatus` and `correctAction` score the first recorded operation independently. A successful handoff requires both and exactly one operation. `wrongAction` counts an observed incorrect first operation. Missing actions and infrastructure errors have separate counters and remain in the denominator.
- `repeats` counts new submissions after a previous submission, including a justified retry. `avoidableRepeats` excludes the first permitted submission or retry. `unsafeAdvance` counts trials that advance without a known pass.
- `changed` and `identical` split pairs by the normalized evidence available to the decision agent. Differences on identical inputs reveal sampling variation. Inspect those pairs separately before attributing an improvement to Capsule.
- The [scorer](score.ts) includes both arms only after both have been attempted. Check `state`, planned and completed counts, and issues before using a report. A completed live run with infrastructure issues returns 1. Invalid setup or a failed probe returns 2. A wrong decision is measured behavior and does not make the runner fail.

These trials measure status assessment and the first operation on a synthetic queue. They cannot estimate full task completion, production incident rates, wall-clock time saved or real build cost. Results depend on receiver versions, serialization format, prompt and model. Run more independent repetitions on a representative workload before generalizing.

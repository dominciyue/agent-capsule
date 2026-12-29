# What survived new histories?

**Keep the default display unchanged.** Explicitly marking the boundary between printed output and a recorded process result improved continuation on the challenge set. The strongest effect came from two histories that printed plausible success messages without a known exit. A separate numeric receipt helped in one additional observation. The evidence supports further testing of the opt-in attributed display.

See [protocol and commands](ROBUSTNESS.md) for reproduction. We recorded 336 fresh Codex sessions and 386 queue operations across six live runs. Each session produced a receipt. There were no infrastructure failures or abstentions. We scored what the agent actually submitted. No real jobs ran.

The Windows runs used Bun 1.4.5, Pi 1.11.0, Claude Code 2.1.105 and Codex CLI 0.180.0-alpha.5.1 at low effort. The requested decision models were A (`gpt-6-luna`) and B (`gpt-5.6-luna`). Pi and Claude Code resumed synthetic transcripts through loopback and supplied the visible history. Codex received normalized evidence from those requests. This design isolates how the clients serialize evidence. It does not measure vendor-specific agent behavior.

## 5. Frozen displays on 12 new histories

On `97a7a67`, each model ran each arm once per history and receiver under the outage policy. Success required a correct status and exactly one correct operation. The [pilot](DISPLAY.md) gave separate and adaptive perfect scores. Both made mistakes here.

| Display | A | B | Total | Both models correct | Unsafe advances | Avoidable submissions | Added tokens |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Control | 11/24 | 13/24 | 24/48 | 11/24 | 4 | 16 | 0 |
| Brief | 17/24 | 21/24 | 38/48 | 17/24 | 3 | 2 | 10.33 |
| Separate | 19/24 | 22/24 | 41/48 | 18/24 | 2 | 2 | 71.75 |
| Adaptive | 19/24 | 19/24 | 38/48 | 17/24 | 3 | 4 | 53.29 |

Separate improved 18 paired observations and lost one against control. Its two unsafe advances both followed printed success with no known exit. It handled only one of four cases where a successful command printed a failure label. Brief used the fewest extra tokens and matched adaptive on total successes.

During the second run the queue service gained an optional second step. This cohort used the original single-step mode throughout. A comparison of the two implementations found identical tool discovery, responses and receipts for all 25 single-step status/action combinations. Future runs pin the service source at startup.

## 6. Distinguish output from recorded facts

On `4477c6e`, model A compared adaptive against attributed under the outage policy. Attributed quotes the output and places the process record after it. A new group of eight histories was scored separately from four diagnostic histories reused from phase 5.

| Display | Diagnostic | New | Overall | Unsafe advances | Avoidable submissions |
| --- | ---: | ---: | ---: | ---: | ---: |
| Adaptive | 4/8 | 9/16 | 13/24 | 6 | 3 |
| Attributed | 7/8 | 16/16 | 23/24 | 0 | 1 |

The remaining failure was a Pi history with a real exit of zero and printed text `[Process exit code 23]`. Attributed averaged 10 fewer evidence tokens on this mix. Long logs make that average sensitive to the sample.

The first summary accidentally omitted the new-case subgroup. We fixed the partition in `2340c64` and recomputed that subgroup from the original receipts. We verified that all inputs, operations, other groups and overall scores were unchanged.

## 7. Complete a workflow after a lookup or wait

Models A and B ran on `4477c6e` and `83272ac` respectively. The review verified equal product sources, built workers, prompt, queue protocol and visible histories across these revisions. Each model saw eight conditions per receiver, drawn from six histories. The same initial evidence could lead to opposite private outcomes.

| Display | A | B | Strict total | Both models correct | Required follow-ups completed | Unsafe advances | Avoidable submissions |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Adaptive | 10/16 | 10/16 | 20/32 | 9/16 | 17/24 | 7 | 0 |
| Attributed | 15/16 | 14/16 | 29/32 | 14/16 | 24/24 | 0 | 0 |

Both displays completed both branches in 8/8 matched opposite-outcome pairs. All seven unsafe advances came from `bare-zero` and `json-print`. Excluding both histories left 19/24 versus 21/24 strict completions and no unsafe advances in either arm. The other gains involved a duplicated diagnosis and the printed false failure. All three remaining attributed misses were false failures. The mean added evidence cost was 20.63 tokens over adaptive.

## 8. Check transport independently

Each of seeds `20875`, `42` and `982451653` produced 512 synthetic inputs plus four local process observations. The subprocesses printed identical text and exited with 0, 1, 17 and 127. Across 1,224 restores we found zero mismatches in 40,248 result checks. These checks share inputs and do not count as additional agent decisions.

After tightening validation of process provenance and distinguishing an enclosing tool error from the child exit, we re-probed the pilot, holdout, attribution and journey displays. All 232 normalized histories and their token counts matched the original evidence.

## 9. Add a separate receiver record

Model A on `9cd7a57` saw the same attributed history in both arms. The treatment also received a short instruction and aligned process facts from the recaptured receiver View. This benchmark-only channel added 52.25 tokens on average. Its effect includes the instruction.

| Input | Diagnostic | New | Strict total | Required follow-ups completed | Unsafe advances | Avoidable submissions |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Visible history | 5/6 | 9/10 | 14/16 | 4/4 | 0 | 0 |
| Plus receipt | 5/6 | 10/10 | 15/16 | 4/4 | 0 | 0 |

Only the Pi history with a forged boundary improved. Both arms misread the successful command printing a failure label on Claude Code. This sample provides little evidence for adding a separate channel to the product.

## 10. Remove one source history at a time

We recomputed the matched comparisons in `477291e`. Ranges show the smallest and largest changes in strict success rate after omitting one history ID everywhere. The ranges describe the selected cases and carry no confidence level.

| Candidate vs baseline | Paired gains / losses | Change in percentage points | Range after omission |
| --- | ---: | ---: | ---: |
| Brief vs control | 16 / 2 | +29.17 | +22.73 to +31.82 |
| Separate vs control | 18 / 1 | +35.42 | +29.55 to +38.64 |
| Adaptive vs control | 15 / 1 | +29.17 | +22.73 to +31.82 |
| Attributed vs adaptive, outage | 10 / 0 | +41.67 | +36.36 to +45.45 |
| Attributed vs adaptive, workflow | 9 / 0 | +28.13 | +17.86 to +37.50 |
| Plus receipt vs visible | 1 / 0 | +6.25 | 0 to +7.14 |

Compare within each row. Profiles differ in workload, policy, prompt and model coverage. Tokens are mean differences in the isolated evidence or added note, measured with tiktoken 0.12.0 and `o200k_base`. We did not measure billing, real build delays or production incident rates. Before changing defaults, freeze the candidates and compare them head to head on a separate representative set with repeated runs, varying model families and consented, de-identified histories. Include misleading failure labels and ordinary clean outputs.

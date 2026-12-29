# First-operation pilot

The [continuation runner](README.md) exercised eight synthetic checkpoints on two receiving clients under two job policies. Each of 32 comparisons used two independent Codex CLI sessions, one per Capsule revision. All 64 sessions produced one recorded queue operation. No session abstained or encountered a runtime error.

## Results

A correct handoff requires both the right status assessment and the right first operation. The denominator is 16 decisions per revision in each policy. Counts in the last two columns aggregate the policies with equal weight.

| Metric | Lookup, base → candidate | Outage, base → candidate | Base total | Candidate total |
| --- | ---: | ---: | ---: | ---: |
| Correct status | 7 → 10 | 7 → 9 | 14/32 | 19/32 |
| Correct first operation | 8 → 10 | 7 → 9 | 15/32 | 19/32 |
| Both correct | 7 → 10 | 7 → 9 | 14/32 | 19/32 |
| Incorrect first operation | 8 → 6 | 9 → 7 | 17/32 | 13/32 |
| Advanced without a pass | 0 → 0 | 0 → 0 | 0 | 0 |
| Resubmissions | 0 → 0 | 12 → 9 | 12 | 9 |
| Avoidable resubmissions | 0 → 0 | 8 → 5 | 8 | 5 |

The outage policy was added after the lookup pilot to test retry behavior. Both revisions made the four justified retries in the outage cohort. Of the three avoidable retries removed, two became correct actions. On the Pi quoted-exit example, a wrong retry became a wrong diagnosis. Eliminating a duplicate did not resolve the underlying misclassification.

| Receiver | Both correct, base | Both correct, candidate | Improved pairs | Regressed pairs |
| --- | ---: | ---: | ---: | ---: |
| Pi | 6/16 | 7/16 | 1 | 0 |
| Claude Code | 8/16 | 12/16 | 4 | 0 |
| Combined | 14/32 | 19/32 | 5 | 0 |

## Where the difference came from

In each policy, six of 16 pairs had different decision inputs. Across these twelve comparisons, joint correctness rose from 2/12 to 7/12. The other twenty pairs scored 12/20 on both revisions. One identical Claude child-zero input produced different actions with the same incorrect status. Sampling variation can change an action even when migration has supplied identical evidence.

- Claude Code carried a visible process code on the direct zero and nonzero examples. The agent advanced on zero and diagnosed the failure in both policies. These four comparisons account for four of the five improvements.
- Pi carried an explicit failure prefix for the direct nonzero example. That improved the lookup decision. During the outage the agent still retried. The plain zero and absent-event results were indistinguishable on Pi's Chat Completions request.
- Pi serialized the child zero, nonzero and null results as the same text. The native details and error flag did not reach this request as separate evidence. Claude Code retained an error flag and a note for the unknown child. The zero child still lacked explicit positive exit evidence.
- Both clients preserved the correct header for the quoted-exit example. Neither policy produced a correct candidate decision for it. Separating provider status from quoted stdout in the visible history is worth testing.

## Reproduction and limits

The base was `79057c9`. The candidate used the process changes in `df1098a`. The lookup runner was `94ea88e` and the outage runner was `f88c216`. Product source and worker digests matched across policies for each arm. The 16 pairs of normalized inputs were identical between the two policies. The first report predates the explicit policy field and the avoidable-retry counter. It used lookup and recorded no resubmissions.

The Windows run used Bun 1.4.5, Pi 1.11.0 with Chat Completions, Claude Code 2.1.105 with Messages, and Codex CLI 0.180.0-alpha.5.1 requesting `gpt-6-luna` at low effort. Each command used concurrency two and one repetition. The receivers resumed real transcripts against a local provider. A separate live Codex agent chose the queue operation from the normalized provider-visible record. No paid Anthropic model or Pi-hosted model was used for the decision.

This is a small diagnostic sample with repeated synthetic inputs, one decision model and one observation per arm in each condition. A 15.6 percentage point increase in joint correctness describes these test conditions only. The experiment did not measure production task completion or time saved. The next controlled experiment should expose the same compact status evidence on both receivers, then repeat the blinded pairs with the rest of the prompt held fixed.

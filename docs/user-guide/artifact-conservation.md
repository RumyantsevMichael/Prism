# Slice reviews through MCP

A slice whose accepted design requires review completes on an independent review of its [verification run](workflow.md#verification).
The review record keeps the review's waves, lanes, findings, and conflicts, and agents read and change it only through typed MCP operations.

1. Accept the slice's design and implement it.
2. Run `verify_slice` until it passes.
3. Start an `implementation-review` wave with `update_review` and `start_wave`, which reviews the tree that the latest passing run tested.
4. Reviewers record findings and lane results, and the delivery worker records fixes, through review operations.
5. Accept current lane results and the review wave, then set the slice `done`.

Lane coverage holds project-relative path prefixes.
Every review tool takes the slice's `initiative` and `slice` identifiers instead of a file path.
A refused write lists its problems in the error message.

`get_conservation_evidence` pages immutable evidence such as repository snapshots and search receipts.
`get_review` pages the review ledger and reports whether its generated `review.md` needs regeneration.
Pass `wave` to `get_review` to keep only the findings that wave raised, that wave, or its conflicts.
`check_review_gate` explains prerequisites; the write operations enforce the same checks.
In a correction wave it also lists, for each lane, the files whose bytes changed since the previous wave of the same mode, which the reviewer re-reads in full instead of the whole slice.
For completion of a slice whose accepted design requires review, `check_review_gate` reports `review_stale` exactly when `set_status done` would refuse on it: the accepted wave reviewed another tree than the latest verification run tested, and `paths` names what changed between them.
`start_wave` takes `lanesFrom`, the id of an earlier wave whose lanes it copies with their reviewers and coverage, so a lane meant to carry forward keeps them exactly.
A refused `carry_lane` names the first condition that failed in `problems`: `carry_source_missing`, `carry_source_not_clean`, `carry_findings_changed`, `carry_inputs_changed` with the `input` and, for a changed tree, its `paths`, `carry_lane_changed` with the `field` and the coverage `added` and `removed`, or `carry_reviewer_exchanged`.
A change refused because the actor is not the review's coordinator or delivery worker names the id the review records.
`release` and `checkpoint_pause` remove active coordination without claiming completion.

## Reviews from earlier versions

Earlier versions of Prism planned changes in a change map and reviewed it in design-audit and comparison waves.
Prism no longer writes, derives, or compares change maps, and the review browser no longer lists them.
A review record from that time stays readable, with its waves, findings, and assessments.
A design-audit wave accepted then still lets its slice enter implementation, and an accepted comparison wave stays accepted.
A change map wave that was never accepted cannot be accepted now, so start an `implementation-review` wave of the slice's verified result instead.
Legacy Markdown findings remain readable, and explicit migration preserves their content but never imports historical `CLEAN` as current acceptance.

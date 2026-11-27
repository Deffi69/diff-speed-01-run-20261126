# fast-diff — a faster drop-in for makefun-diff 1.0.0

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/Deffi69/diff-speed-01-run-20261126/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/Deffi69/diff-speed-01-run-20261126/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

A faster drop-in for make.fun's own `makefun-diff 1.0.0` for the [make.fun "Diff two texts faster" bounty](https://make.fun/c/diff-speed-01-run-20261126) — $100, closes 29 Nov 2026 13:07 WIB. One program (`solve.js`, dependency-free, Node 22) answers every case exactly as `makefun-diff 1.0.0` does, and faster: the same rule, computed with far less work.

## How it works

1. **Intern the lines.** Each distinct line string becomes a small integer id (one `Map` shared by both texts, built fresh per case), so every line comparison in the search is an integer comparison, never a string one.
2. **Typed-array Myers.** The search keeps its furthest-reaching point per diagonal in one flat `Int32Array` trace — one entry per (depth, diagonal) — instead of a linked list of path objects per diagonal per depth. No object is allocated inside the search at all. An entry holds the old lines consumed after that depth on that diagonal, plus one (0 where no path reached); the only out-of-range reads are the deletion source at `k = -d` and the insertion source at `k = +d`, whose slots land on a diagonal of the wrong parity and are never written, so they read 0 too. The winning path is walked back from the trace.
3. **The search itself is makefun-diff's own.** The common prefix, then the common suffix, of the lines left; between them Myers's greedy search from the first lines, keeping on each diagonal the path reaching furthest into the old text and, when a deletion and an insertion reach the same point, the deletion's; never moving past either text's end; no edge diagonal pruned; every run of equal lines followed as far as it goes; the first path to reach both ends is the script. The patch is built from that script exactly as `makefun-diff` builds it.

Everything is deterministic — no clock, no environment, no randomness, nothing cached from one case to the next.

## Local verification (practice set from the kit)

| Entry | Practice result |
|---|---|
| House baseline `makefun-diff 1.0.0` | 4/4 cases, whole program ≈ 1.85 s CPU |
| **This entry** | **4/4 cases, answers byte-identical to the baseline, whole program ≈ 1.10 s CPU** |

Per-case `run()` medians over interleaved runs on this machine: this entry ≈ 141 ms vs the baseline's `diffPatch` ≈ 328 ms (**2.29×**). Net of the do-nothing control (≈ 0.22 s CPU: Node start-up plus reading the cases and writing the answers), the entry is ≈ **1.85×** faster than the house baseline.

Differential-tested against the reference on 88 cases beyond the practice set — generated cases from the kit's own generator across 10 seeds and all index patterns (CRLF pairs, bare endings), plus 29 edge cases (empty texts, identical texts, single lines, all-different texts, repeated-line runs, moved blocks, swaps, CRLF mixes, unicode, 5,000-character lines) and synthetic large-edit-distance cases (D = 4,000 and D = 6,000, exercising the trace's growth) — all identical to `makefun-diff 1.0.0`.

Run it locally with the kit's scorer:

```sh
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
MAKEFUN_OUTPUT_DIR=out MAKEFUN_REFERENCE_DIR=<kit>/practice/reference \
  MAKEFUN_SCORES_DIR=scores node <kit>/program/scorer/main.ts
```

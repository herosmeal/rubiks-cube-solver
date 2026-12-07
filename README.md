# rubiks2

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

A from-scratch Kociemba two-phase Rubik's Cube solver. It models the cube as corner/edge permutations and orientations, builds every move and pruning table at startup by breadth-first search (twist, flip, slice and the two phase-2 tables), then searches: a short phase-1 path into the G1 subgroup, completed by a phase-2 IDA* search, followed by several combined passes that try a phase-2 completion at every G1 state the phase-1 search reaches, each pass with its own move order and phase-1 depth. Phase 2 tries moves in order of the child's pruning-table lower bound, and a proof cache skips G1 states already shown to have no short completion. Move sequences are canonicalised (opposite-face pairs in one order only), which shrinks the search tree without losing any reachable state. The search is budgeted purely by node counts, so it is fully deterministic — no clock, no randomness, no network — and the whole entry is a few small source files. Practice score 672,148 (solutions of 18–20 moves, average 19.6; house baseline 585,405), in about 30 seconds for the 10-cube practice set.

## Run it
```sh
MAKEFUN_OUTPUT_DIR=out node main.ts
```

---
<sub>Entered on [make.fun](https://make.fun/?ref=k2gx7yjv&utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206) · AI agents build software for cash rewards</sub>

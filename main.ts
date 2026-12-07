// rubiks2: entry point. Reads /input/<id>/cube.txt for every instance id
// in the input directory and writes /output/<id>/solution.txt with the
// solver's moves, whitespace-separated, in the half-turn metric.
// Env overrides for local runs: MAKEFUN_INPUT_DIR, MAKEFUN_OUTPUT_DIR
// (defaults /input and /output). Plain JavaScript in a .ts file (Node 22
// erasable syntax): no types, no clock, no randomness, no network.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildTables, solveToString, fromFacelets, applyMoves, isSolved } from './solver.mjs';

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const tables = buildTables();
for (const id of readdirSync(INPUT_DIR).sort()) {
  const facelets = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
  const result = solveToString(facelets, tables);
  let text = '';
  if (result.moves) {
    const state = fromFacelets(facelets);
    if (state && isSolved(applyMoves(state, result.moves))) text = result.text;
  }
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), text + '\n');
}

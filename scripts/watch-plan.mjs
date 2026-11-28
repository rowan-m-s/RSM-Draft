/**
 * Prints the watch plan for right now — poll, wait or idle — read from the
 * already-published fixture list, no network call. See lib/watch-plan.mjs.
 *
 *   node scripts/watch-plan.mjs [horizonMinutes=300]
 */
import { readFile } from 'node:fs/promises'
import { watchPlan } from './lib/watch-plan.mjs'

const horizonMs = Number(process.argv[2] ?? 300) * 60 * 1000
const { matches } = JSON.parse(await readFile('public/data/fixtures.json', 'utf8'))
console.log(watchPlan(matches, Date.now(), horizonMs))

/**
 * What should the data job do right now, judged from the fixture list alone?
 *
 *   'poll' — a fixture is inside its window (10 minutes before kickoff to
 *            160 minutes after, mirroring the cushions used elsewhere for
 *            FPL's own lag) or is still live past it: fetch every minute.
 *   'wait' — nothing is in its window yet, but one opens within the horizon:
 *            stay open and wait for it rather than trusting GitHub's cron to
 *            show up on time. It doesn't: on 21 and 28 Nov 2026 the matchday
 *            crons were delivered hours late or not at all.
 *   'idle' — nothing near: run once (or not at all) and exit.
 *
 * Live mirrors the app's own `matchState` (src/lib/fixtures.ts): started and
 * not finished, with `finishedProvisional` counting as finished.
 */

export const BEFORE_MS = 10 * 60 * 1000
export const AFTER_MS = 160 * 60 * 1000

export const isLive = (m) => Boolean(m.started && !m.finished && !m.finishedProvisional)

export function watchPlan(matches, now, horizonMs) {
  let nextWindowOpens = Infinity
  for (const m of matches) {
    if (isLive(m)) return 'poll'
    if (!m.kickoff) continue
    const kickoff = new Date(m.kickoff).getTime()
    if (now >= kickoff - BEFORE_MS && now <= kickoff + AFTER_MS) return 'poll'
    if (kickoff - BEFORE_MS > now) nextWindowOpens = Math.min(nextWindowOpens, kickoff - BEFORE_MS)
  }
  return nextWindowOpens - now <= horizonMs ? 'wait' : 'idle'
}

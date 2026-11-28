import { describe, expect, it } from 'vitest'
import { AFTER_MS, BEFORE_MS, watchPlan } from './watch-plan.mjs'

const KICKOFF = '2026-11-28T15:00:00Z'
const KO = new Date(KICKOFF).getTime()
const MIN = 60 * 1000
const HORIZON = 300 * MIN
const notStarted = { kickoff: KICKOFF, started: false, finished: false, finishedProvisional: false }

describe('watchPlan', () => {
  it('polls from 10 minutes before kickoff, before anything is live', () => {
    expect(watchPlan([notStarted], KO - BEFORE_MS, HORIZON)).toBe('poll')
  })

  it('waits when a window opens within the horizon', () => {
    expect(watchPlan([notStarted], KO - BEFORE_MS - MIN, HORIZON)).toBe('wait')
    expect(watchPlan([notStarted], KO - BEFORE_MS - HORIZON, HORIZON)).toBe('wait')
  })

  it('is idle when the next window is beyond the horizon', () => {
    expect(watchPlan([notStarted], KO - BEFORE_MS - HORIZON - MIN, HORIZON)).toBe('idle')
  })

  it('keeps polling through the window after a provisional finish', () => {
    const done = { ...notStarted, started: true, finishedProvisional: true }
    expect(watchPlan([done], KO + AFTER_MS, HORIZON)).toBe('poll')
    expect(watchPlan([done], KO + AFTER_MS + MIN, HORIZON)).toBe('idle')
  })

  it('keeps polling a match still live past its window', () => {
    const late = { ...notStarted, started: true }
    expect(watchPlan([late], KO + AFTER_MS + 30 * MIN, HORIZON)).toBe('poll')
  })

  it('bridges the gap between a 15:00 and a 17:30 kickoff', () => {
    const evening = { ...notStarted, kickoff: '2026-11-28T17:30:00Z' }
    for (let t = KO - BEFORE_MS; t <= KO + 5 * 60 * MIN; t += MIN) {
      expect(watchPlan([notStarted, evening], t, HORIZON)).toBe('poll')
    }
  })

  it('ignores fixtures with no kickoff yet', () => {
    expect(watchPlan([{ kickoff: null, started: false }], KO, HORIZON)).toBe('idle')
  })
})

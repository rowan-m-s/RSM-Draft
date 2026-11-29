import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CardImage } from './Img'
import motmGraphics from '../config/motm-graphics.json'
import { money } from '../lib/season'
import { asset } from '../lib/assets'
import { TICKER_LOOP_GAP_MS, TOTAL_MS as KOCH_TOTAL_MS } from '../lib/kochTimeline'
import type { Dataset } from '../data'
import type { ManagerKey } from '../types'

/** The Koch-only reveal's backdrop for its first two beats. See the Sting
 *  component for why it is Koch-only. */
const BREAKING_NEWS_BG = asset('images/reveal/breaking-news.webp')

/**
 * The breaking news sting for a confirmed Koch of the Week or Manager of the
 * Month. Television mechanics, our palette: a colour panel wipes in, BREAKING
 * cuts in hard, the panel wipes out to the card, a ticker runs the headline.
 * All linear and stepped, no easing, no sound.
 *
 * Koch gets an extra beat the Month does not: BREAKING NEWS plays over a new
 * backdrop photo, then "HAAAAS ANYONE SEEN" flashes the name around the
 * screen a few times, then a hard cut to the ordinary card, about 2.7s in
 * all. Koch only — "has anyone seen" mocks, which is wrong for Manager of
 * the Month, and the backdrop does not apply there either unless asked.
 *
 * Rules, all kept here:
 *  - fires on confirmation only: a Koch needs the week's confirmed (FPL's
 *    dataChecked, or our own locallyFinalised — Addendum §2/§3), a MOTM
 *    needs the month settled. Provisional cards never reach this component.
 *  - and not before revealFromUtc: 00:00 London the day after the week's
 *    last match (for a MOTM, the month's last week), or the earliest our
 *    own finalisation buffer could have elapsed, whichever is later. So it
 *    plays the first time someone opens the site after that.
 *  - plays once per person: seen ids are kept in localStorage, so once it
 *    has shown on a device it never shows there again.
 *  - dismissable at any point, by tap, the button or Escape.
 *  - reduced motion skips straight to the card, ticker static.
 *  - Koch queues before MOTM when both land together.
 *  - only the latest award of each type is news; older ones are marked seen
 *    silently, so a new phone is not greeted by the whole season.
 *
 * `?reveal=preview` plays the latest confirmed awards regardless of what has
 * been seen, and does not mark them seen. For checking it without waiting
 * for a Tuesday.
 */

const SEEN_KEY = 'rsm:reveals-seen'
const STALE_DAYS = 10

interface RevealItem {
  id: string
  kind: 'koch' | 'motm'
  /** Not before this instant, whatever the data says. */
  revealFromUtc: string | null
  managerKeys: ManagerKey[]
  points: number
  /** Which graphic set, per manager. */
  setFor: (key: ManagerKey) => 'koch' | 'motm'
  playerCodeFor?: (key: ManagerKey) => number | null
  /** A one-off graphic for this award (motm-graphics.json), else null. */
  variantFor?: (key: ManagerKey) => string | null
  label: string
  /** The manager's MVP for the period, on the MOTM card and ticker. */
  mvp?: { playerName: string; points: number } | null
  /** The money line under the number: "−£5" for a Koch, "£20 won" for a MOTM. */
  money: string
  moneyTone: 'red' | 'green'
  /** Extra for the ticker, e.g. the Koch's scapegoat. */
  tickerExtra?: string
}

function readSeen(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(SEEN_KEY) ?? '[]') as string[])
  } catch {
    return new Set()
  }
}

function writeSeen(ids: Iterable<string>) {
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify([...ids]))
  } catch {
    // Private mode, or storage full: the sting plays again next time, which is harmless.
  }
}

/** Every confirmed award, oldest first, Koch before MOTM within a day. */
export function confirmedAwards(data: Dataset): RevealItem[] {
  const items: RevealItem[] = []
  for (const gw of data.gameweeks) {
    if (!gw.confirmed || gw.kochKeys.length === 0) continue
    items.push({
      id: `koch-gw${gw.id}`,
      kind: 'koch',
      revealFromUtc: gw.revealFromUtc ?? null,
      managerKeys: gw.kochKeys,
      points: gw.scores[gw.kochKeys[0]] ?? 0,
      setFor: () => 'koch' as const,
      playerCodeFor: (key) => gw.kochGraphicByManager?.[key] ?? null,
      label: `Koch of the Week · GW${gw.id}`,
      money: `−${money(5)}`,
      moneyTone: 'red',
      tickerExtra: gw.kochKeys
        .map((key) => gw.scapegoatByManager?.[key])
        .filter((s): s is NonNullable<typeof s> => Boolean(s))
        .map((s) => `Scapegoat: ${s.playerName}, ${s.points} ${s.points === 1 ? 'pt' : 'pts'}`)
        .join(' · '),
    })
  }
  for (const month of data.months) {
    if (!month.settled || month.winnerKeys.length === 0) continue
    const lastWeek = data.gameweeks.filter((g) => g.month === month.id).at(-1)
    items.push({
      id: `motm-${month.id}`,
      kind: 'motm',
      revealFromUtc: lastWeek?.revealFromUtc ?? null,
      managerKeys: month.winnerKeys,
      points: month.totals[month.winnerKeys[0]] ?? 0,
      setFor: () => 'motm',
      variantFor: (key) =>
        (motmGraphics as Record<string, Record<string, string>>)[month.id]?.[key] ? month.id : null,
      label: `Manager of the Month · ${month.label}`,
      mvp: month.topPerformerByManager?.[month.winnerKeys[0]] ?? null,
      money: `${money(month.potPerWinner)} won`,
      moneyTone: 'green',
      tickerExtra: (() => {
        const mvp = month.topPerformerByManager?.[month.winnerKeys[0]]
        return mvp ? `MVP: ${mvp.playerName}, ${mvp.points} ${mvp.points === 1 ? 'pt' : 'pts'}` : undefined
      })(),
    })
  }
  return items
}

/** What to play now: the latest unseen of each kind, Koch first, unless stale. */
function queueFor(data: Dataset, seen: Set<string>, preview: boolean): RevealItem[] {
  const all = confirmedAwards(data)
  const latestKoch = [...all].reverse().find((i) => i.kind === 'koch')
  const latestMotm = [...all].reverse().find((i) => i.kind === 'motm')
  const latest = [latestKoch, latestMotm].filter((i): i is RevealItem => Boolean(i))
  if (preview) return latest

  // Anything that is not the latest of its kind is old news: mark it seen
  // without playing, so a fresh device does not replay the season.
  const older = all.filter((i) => !latest.includes(i)).map((i) => i.id)
  if (older.some((id) => !seen.has(id))) writeSeen(new Set([...seen, ...older]))

  // And the latest only counts as news for a while after it lands.
  const generated = new Date(data.generatedAt).getTime()
  const fresh = (item: RevealItem) => {
    const gw =
      item.kind === 'koch'
        ? data.gameweeks.find((g) => `koch-gw${g.id}` === item.id)
        : data.gameweeks.filter((g) => g.month === item.id.replace('motm-', '')).at(-1)
    const expected = gw?.confirmExpectedUtc ? new Date(gw.confirmExpectedUtc).getTime() : generated
    return generated - expected < STALE_DAYS * 24 * 60 * 60 * 1000
  }
  // And never before its reveal time: the morning after the last match.
  const now = Date.now()
  const due = (item: RevealItem) => !item.revealFromUtc || new Date(item.revealFromUtc).getTime() <= now
  return latest.filter((i) => !seen.has(i.id) && due(i) && fresh(i))
}

export function Reveal({ data }: { data: Dataset }) {
  const preview = useMemo(() => new URLSearchParams(window.location.search).get('reveal') === 'preview', [])
  // Re-evaluated whenever the data changes (a reload, or the scheduled
  // refresh landing), so a confirmation that arrives while the tab is open
  // still plays at the right moment.
  const [queue, setQueue] = useState<RevealItem[]>(() => queueFor(data, readSeen(), preview))
  useEffect(() => {
    setQueue((current) => (current.length > 0 ? current : queueFor(data, readSeen(), preview)))
  }, [data, preview])
  const current = queue[0] ?? null

  const dismiss = useCallback(() => {
    if (!current) return
    if (!preview) writeSeen(new Set([...readSeen(), current.id]))
    setQueue((q) => q.slice(1))
  }, [current, preview])

  if (!current) return null
  const nameOf = (key: string) => data.league.managers.find((m) => m.key === key)?.displayName ?? key
  // Koch of the Week only: whoever has a kochName is announced by it instead
  // of displayName, here and nowhere else. Falls back to nameOf for everyone
  // without one, so this is a no-op for the rest of the league.
  const kochNameOf = (key: string) => data.league.managers.find((m) => m.key === key)?.kochName ?? nameOf(key)
  return <Sting key={current.id} item={current} nameOf={nameOf} kochNameOf={kochNameOf} onDone={dismiss} />
}

/**
 * One sting. The timeline is CSS: every layer has its own keyframes with
 * `steps(1)` or linear timing, started together and offset by delay. The
 * component only knows how to end.
 */
function Sting({
  item,
  nameOf,
  kochNameOf,
  onDone,
}: {
  item: RevealItem
  nameOf: (k: string) => string
  kochNameOf: (k: string) => string
  onDone: () => void
}) {
  /* One speed for the ticker, entrance and loop alike: the CSS cannot know
     the track's width, so it is measured here and the two durations are set
     from it. 85px a second, television pace. */
  const trackRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const track = trackRef.current
    if (!track) return
    const SPEED = 85
    track.style.setProperty('--ticker-loop', `${(track.scrollWidth / 2 / SPEED).toFixed(2)}s`)
  }, [])

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const names = item.managerKeys.map(nameOf).join(' & ')
  // Koch of the Week's own announcement name: the same reveal is "about" the
  // same person either way, so the ticker headline uses it too, not just the
  // flash/card text. Every other kind keeps the ordinary names unchanged.
  const announcedNames = item.kind === 'koch' ? item.managerKeys.map(kochNameOf).join(' & ') : names
  const headline = `${item.label.split(' · ')[0]}: ${announcedNames}, ${item.points} pts`
  // The award and its footnote (scapegoat, MVP) are separate items on the
  // ticker, each with its own slot and a gap between, not one run-on line.
  const tickerItems = [headline, item.tickerExtra].filter((t): t is string => Boolean(t))
  const tone = item.kind === 'koch' ? 'pink' : 'green'

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onDone()
    }
    window.addEventListener('keydown', onKey)
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = previous
    }
  }, [onDone])

  // The Koch-only sequence has its own timeline (src/lib/kochTimeline.ts);
  // the Month's original sting takes its own, much longer one. The ticker is
  // shared, so it is the one piece told explicitly when to start — read from
  // the same constants the CSS is generated from, so the two can never drift.
  const tickerDelay = item.kind === 'koch' ? `${KOCH_TOTAL_MS}ms` : undefined
  const tickerLoopDelay = item.kind === 'koch' ? `${KOCH_TOTAL_MS + TICKER_LOOP_GAP_MS}ms` : undefined

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={headline}
      onClick={onDone}
      className={`sting fixed inset-0 z-50 overflow-hidden bg-pl-bg text-pl-text select-none sting-${tone} ${reduced ? 'sting-still' : ''}`}
    >
      {item.kind === 'koch' ? (
        <KochContent item={item} names={announcedNames} nameOf={nameOf} />
      ) : (
        <MotmContent item={item} names={names} nameOf={nameOf} />
      )}

      {/* 4. The ticker. */}
      <div
        className="sting-ticker absolute inset-x-0 bottom-0 flex h-12 items-center overflow-hidden border-t border-pl-border bg-pl-surface pb-[env(safe-area-inset-bottom)]"
        style={tickerDelay ? { animationDelay: tickerDelay } : undefined}
      >
        <span className="display sting-accent-bg z-10 flex h-full shrink-0 items-center px-4 text-sm tracking-wider text-pl-bg uppercase">
          Breaking news
        </span>
        {/* Two identical halves, the track slides one half-width then repeats,
            so the bar is always full and the loop is seamless. */}
        <div
          ref={trackRef}
          className="sting-ticker-track flex whitespace-nowrap"
          style={tickerLoopDelay ? { animationDelay: tickerLoopDelay } : undefined}
        >
          {[0, 1].map((half) => (
            <span key={half} className="flex shrink-0">
              {[0, 1, 2, 3, 4, 5].flatMap((i) =>
                tickerItems.map((text, j) => (
                  <span key={`${i}-${j}`} className="flex items-center gap-10 pl-10">
                    <span className="text-sm font-semibold tracking-wide uppercase">{text}</span>
                    <span className="sting-accent-bg h-1.5 w-1.5 shrink-0 rounded-full" aria-hidden="true" />
                  </span>
                ))
              )}
            </span>
          ))}
        </div>
      </div>

      <button
        type="button"
        onClick={(event) => {
          // The overlay dismisses on any tap; do not let this tap count twice.
          event.stopPropagation()
          onDone()
        }}
        className="absolute top-[calc(0.75rem+env(safe-area-inset-top))] right-3 z-20 rounded border border-pl-border bg-pl-bg/60 px-2.5 py-1 text-xs font-semibold text-pl-text"
      >
        Dismiss
      </button>
    </div>,
    document.body
  )
}

/** Manager of the Month's original sting, unchanged: panel wipe, BREAKING
 *  NEWS, the word stack, then the card as the panel leaves. */
function MotmContent({
  item,
  names,
  nameOf,
}: {
  item: RevealItem
  names: string
  nameOf: (k: string) => string
}) {
  return (
    <>
      {/* 1. The panel, wiping in from the left then out to the right, with
          2. BREAKING cut in on it, so it leaves with the panel. */}
      <div className="sting-panel absolute inset-0">
        {/* BREAKING NEWS cuts in hard, then drifts forward slowly while a
            bar wipes across beneath it — motion without any flashing. */}
        <div className="sting-breaking absolute inset-0 flex flex-col items-center justify-center px-6 text-center">
          <div className="sting-drift">
            <p className="display text-[14vw] leading-none tracking-tight sm:text-[9rem]">BREAKING NEWS</p>
            <span className="sting-underline mx-auto mt-5 block h-1.5 w-3/5 bg-pl-bg sm:h-2" aria-hidden="true" />
          </div>
        </div>
        {/* The announcement lands a word at a time, one per line. */}
        <div className="sting-breaking2 absolute inset-0 flex flex-col items-center justify-center px-6 text-center">
          <p className="sting-word sting-w1 display text-[13vw] leading-[1.05] tracking-tight sm:text-[6.5rem]">NEW</p>
          <p className="sting-word sting-w2 display text-[13vw] leading-[1.05] tracking-tight sm:text-[6.5rem]">MOTM</p>
          <p className="sting-word sting-w3 display text-[13vw] leading-[1.05] tracking-tight sm:text-[6.5rem]">
            ANNOUNCED
          </p>
        </div>
      </div>

      {/* 3. The card, cut in once the panel has gone. */}
      {/* Centred in the space between the dismiss button and the ticker,
          not stacked from the top: on a phone the image, name and score
          otherwise sit in the upper two thirds with a hole beneath. */}
      <div className="sting-card absolute inset-x-0 top-12 bottom-12 flex items-center justify-center px-6">
        <div className="flex max-w-3xl flex-col items-center gap-3 sm:flex-row sm:gap-8">
          {item.managerKeys.map((key) => (
            <span key={key} className="sting-el sting-el-1 contents">
              <CardImage
                set={item.setFor(key)}
                playerCode={item.playerCodeFor?.(key) ?? null}
                variant={item.variantFor?.(key) ?? null}
                managerKey={key}
                alt={`${nameOf(key)}, ${item.label}`}
                className="sting-el sting-el-1 aspect-square w-[74vw] max-w-[350px] shrink-0 sm:w-96 sm:max-w-none"
              />
            </span>
          ))}
          <div className="text-center sm:text-left">
            <p className="sting-el sting-el-2 eyebrow sting-accent-text">{item.label}</p>
            <p className="sting-el sting-el-3 display mt-1.5 text-3xl leading-[1.1] sm:mt-2 sm:text-6xl">{names}</p>
            <p className="sting-el sting-el-4 mt-2 text-base text-pl-muted sm:mt-3 sm:text-lg">
              <span className="display tnum sting-accent-text text-4xl sm:text-5xl">{item.points}</span> pts
            </p>
            {item.mvp && (
              <p className="sting-el sting-el-4 mt-2 text-lg text-pl-muted">
                MVP · <span className="font-semibold text-pl-text">{item.mvp.playerName}</span>{' '}
                <span className="tnum">
                  ({item.mvp.points} {item.mvp.points === 1 ? 'pt' : 'pts'})
                </span>
              </p>
            )}
            {/* The consequence, set apart from the score it follows. */}
            <p
              className={`sting-el sting-el-5 display mt-3 border-t border-pl-border pt-3 text-xl sm:mt-6 sm:pt-4 sm:text-2xl ${item.moneyTone === 'red' ? 'text-pl-red' : 'text-pl-green'}`}
            >
              {item.money}
            </p>
          </div>
        </div>
      </div>
    </>
  )
}

/**
 * The Koch-only sequence: BREAKING NEWS over the new backdrop, fully
 * separate from a five-slot flash beat, then a hard cut to the ordinary
 * card. One shared 4400ms clock — see the CSS.
 *
 * Every flash slot is its own layer, not folded into the backdrop's
 * position, so only the text moves and the photo beneath never does: a
 * rapidly-cutting full-screen flash is a real photosensitive epilepsy
 * trigger and most people affected do not have reduced motion enabled, so
 * the backdrop stays completely still regardless.
 */
const MOCK_LINES = ['GOOOD TEAM', 'ENCOURAGING SIGNS', 'GOOOOD MANAGER']
const SEEN_LINE = 'HAAAAS ANYONE SEEN'
const FLOATER_COUNT = 5

function shuffled<T>(items: T[]): T[] {
  const copy = [...items]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
  }
  return copy
}

/** Six floater slots, filled by cycling the three mocking lines shuffled —
 *  every line appears at least once, which two appear a second time varies
 *  by reveal. */
function floaterLines(): string[] {
  const first = shuffled(MOCK_LINES)
  const second = shuffled(MOCK_LINES)
  return [...first, ...second].slice(0, FLOATER_COUNT)
}

function KochContent({ item, names, nameOf }: { item: RevealItem; names: string; nameOf: (k: string) => string }) {
  const floaters = useMemo(() => floaterLines(), [item.id])

  return (
    <>
      {/* Beats 1 and 2: BREAKING NEWS, then the flash beat, both over the new
          backdrop. Gone in one fade the instant the card lands. */}
      <div
        className="koch-overlay absolute inset-0 bg-cover bg-center"
        style={{ backgroundImage: `url(${BREAKING_NEWS_BG})` }}
      >
        <div className="absolute inset-0 bg-pl-bg/55" aria-hidden="true" />

        {/* Beat 1a: BREAKING NEWS, its own moment — a clean gap separates it
            from 1b below, which is itself separated from the flash beat. */}
        <div className="koch-breaking absolute inset-0 flex flex-col items-center justify-center px-6 text-center">
          <p className="display text-[14vw] leading-none tracking-tight sm:text-[9rem]">BREAKING NEWS</p>
        </div>
        {/* Beat 1b: white, not text-pl-bg — that near-black sits fine on the
            Month's amber panel but is nearly invisible on this dark photo,
            which is exactly the bug this whole sequence started from. */}
        <div className="koch-phase2 absolute inset-0 flex flex-col items-center justify-center px-6 text-center">
          <p className="koch-word koch-word1 display text-[13vw] leading-[1.05] tracking-tight sm:text-[6.5rem]">
            NEW
          </p>
          <p className="koch-word koch-word2 display text-[13vw] leading-[1.05] tracking-tight sm:text-[6.5rem]">
            KOCH
          </p>
          <p className="koch-word koch-word3 display text-[13vw] leading-[1.05] tracking-tight sm:text-[6.5rem]">
            ANNOUNCED
          </p>
        </div>

        {/* The mocking lines: a separate layer from the centred narrative
            below, scattered off-centre, running the whole time alongside
            it rather than taking turns in the same spot. Red throughout. */}
        {floaters.map((line, i) => (
          <div key={i} className={`koch-floater-${i + 1}`} aria-hidden="true">
            <p className="display max-w-[44vw] text-[5.5vw] leading-tight tracking-tight text-pl-red uppercase sm:text-2xl">
              {line}
            </p>
          </div>
        ))}

        {/* The centred narrative's final beat: "HAAAAS ANYONE SEEN" wipes
            in, bigger, and keeps growing the whole time it is on screen —
            it is never removed or replaced. The name reveals underneath it
            in the same place, its own wipe, once "seen" has held alone for
            a moment — joining it, not swapping it out from under it. */}
        {/* Allowed to wrap, deliberately — two words to a line still reads
            as bold and dramatic at 375px; it is only a single word like the
            name that breaks awkwardly mid-word, which is the thing nowrap
            is for. */}
        <div className="koch-flash-seen-alone" aria-hidden="true">
          <p className="koch-haaas display max-w-[80vw] text-[10vw] leading-[1.05] tracking-tight text-pl-amber uppercase sm:text-6xl">
            {SEEN_LINE}
          </p>
          <p className="koch-name-reveal display mt-2 max-w-[85vw] text-nowrap text-[14vw] leading-[0.95] tracking-tight text-pl-amber uppercase sm:text-7xl">
            {names}?
          </p>
        </div>
      </div>

      {/* Beat 3: a hard cut to the ordinary card, fully assembled at once
          rather than built up piece by piece — there is no time left to
          stagger it, and a hard cut is the point. */}
      <div className="koch-sting-card absolute inset-x-0 top-12 bottom-12 flex items-center justify-center px-6">
        <div className="flex max-w-3xl flex-col items-center gap-3 sm:flex-row sm:gap-8">
          {item.managerKeys.map((key) => (
            <CardImage
              key={key}
              set={item.setFor(key)}
              playerCode={item.playerCodeFor?.(key) ?? null}
              variant={item.variantFor?.(key) ?? null}
              managerKey={key}
              alt={`${nameOf(key)}, ${item.label}`}
              className="aspect-square w-[74vw] max-w-[350px] shrink-0 sm:w-96 sm:max-w-none"
            />
          ))}
          <div className="text-center sm:text-left">
            <p className="eyebrow sting-accent-text">{item.label}</p>
            <p className="display mt-1.5 text-3xl leading-[1.1] sm:mt-2 sm:text-6xl">{names}</p>
            <p className="mt-2 text-base text-pl-muted sm:mt-3 sm:text-lg">
              <span className="display tnum sting-accent-text text-4xl sm:text-5xl">{item.points}</span> pts
            </p>
            {/* The consequence, set apart from the score it follows. */}
            <p
              className={`display mt-3 border-t border-pl-border pt-3 text-xl sm:mt-6 sm:pt-4 sm:text-2xl ${item.moneyTone === 'red' ? 'text-pl-red' : 'text-pl-green'}`}
            >
              {item.money}
            </p>
          </div>
        </div>
      </div>
    </>
  )
}

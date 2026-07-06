import {
  Activity,
  memo,
  Profiler,
  type CSSProperties,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { ChatMessage, type Message } from './ChatMessage'
import { getSnapshot, metrics, subscribe } from './metrics'
import {
  getVisible,
  resetVisibility,
  setVisible,
  subscribeVisible,
} from './visibilityStore'
import './App.css'

const ROW_GAP = 8 // px of margin below each row, kept in sync with .row CSS

type Strategy = 'activity' | 'activitycv' | 'cv' | 'selfvirtual' | 'none' | 'virtual'

const STRATEGY_LABEL: Record<Strategy, string> = {
  activity: 'Activity',
  activitycv: 'Activity + CV',
  cv: 'CV only',
  selfvirtual: 'Self-virt (CV)',
  none: 'None (naive)',
  virtual: 'Virtualized',
}

const STRATEGY_BANNER: Record<Strategy, string> = {
  activity: 'Activity: keep off-screen in DOM, hidden',
  activitycv:
    'Activity + content-visibility: browser skips off-screen rendering; Activity tears down effects (no IntersectionObserver)',
  cv: 'content-visibility only: browser skips off-screen rendering, but ALL effects stay live (no Activity)',
  selfvirtual:
    'Self-virtualized: each row unmounts its own content when content-visibility marks it skipped (state lost, effects torn down); wrapper stays as a spacer',
  none: 'None: render everything, all mounted',
  virtual: 'Virtualized: unmount off-screen (remove from DOM)',
}

const SAMPLE = [
  'Sure — here is how you can set that up step by step.',
  'Could you share the full stack trace? It will help narrow it down.',
  'Great question. The key difference is how state is preserved across renders.',
  'I refactored the component to memoize the expensive computation.',
  'Let me know if you want me to add tests for the edge cases as well.',
  'The build passes locally now; the failure was a missing peer dependency.',
  'Here is a shorter version that avoids the extra allocation on every tick.',
  'That warning is safe to ignore in development but should be fixed before prod.',
]

function makeMessages(count: number): Message[] {
  const out: Message[] = []
  for (let i = 0; i < count; i++) {
    const base = SAMPLE[i % SAMPLE.length]
    const text = `${base} ${'Additional context. '.repeat((i % 4) + 1)}`
    out.push({
      id: i,
      role: i % 2 === 0 ? 'assistant' : 'user',
      text,
      height: 74 + ((i * 37) % 88),
    })
  }
  return out
}

const COUNT_OPTIONS = [100, 300, 800, 10000] as const

/** First index whose offset is strictly greater than `x` (binary search). */
function upperBound(offsets: number[], x: number): number {
  let lo = 0
  let hi = offsets.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (offsets[mid] <= x) lo = mid + 1
    else hi = mid
  }
  return lo
}

/**
 * One list row. Its content strategy:
 *  - activity: wrapped in <Activity>, hidden when off-screen (state kept).
 *  - none:     rendered directly, always mounted.
 *  - virtual:  rendered directly, but the row only exists in the DOM while it
 *              is inside the virtual window (off-screen rows are unmounted).
 */
const Row = memo(function Row({
  message,
  strategy,
}: {
  message: Message
  strategy: Strategy
}) {
  // Each row subscribes only to its own visibility, so scrolling re-renders
  // just the rows that cross the viewport boundary — not the whole list.
  const subscribe = useMemo(
    () => (cb: () => void) => subscribeVisible(message.id, cb),
    [message.id],
  )
  const getSnapshot = useMemo(
    () => () => getVisible(message.id),
    [message.id],
  )
  const visible = useSyncExternalStore(subscribe, getSnapshot)

  const usesActivity = strategy === 'activity' || strategy === 'activitycv'
  const drivenByVisibility = usesActivity || strategy === 'selfvirtual'
  const effectsActive = !drivenByVisibility || visible

  let badgeText: string
  if (usesActivity) badgeText = visible ? '● visible' : '○ off-screen'
  else if (strategy === 'selfvirtual')
    badgeText = visible ? '● rendered' : '▥ blocked'
  else if (strategy === 'virtual') badgeText = '◆ rendered'
  else if (strategy === 'cv') badgeText = '▤ cv'
  else badgeText = '■ mounted'

  // content-visibility does the rendering skip natively for the CV strategies.
  const rowStyle: CSSProperties = { height: message.height }
  if (
    strategy === 'activitycv' ||
    strategy === 'cv' ||
    strategy === 'selfvirtual'
  ) {
    rowStyle.contentVisibility = 'auto'
    rowStyle.containIntrinsicSize = `auto ${message.height}px`
  }

  return (
    <div className="row" data-id={message.id} style={rowStyle}>
      <span
        className={`badge ${effectsActive ? 'on' : 'off'}`}
        title={STRATEGY_BANNER[strategy]}
      >
        {badgeText}
        <span className="badge-fx">{effectsActive ? 'fx on' : 'fx off'}</span>
      </span>
      {usesActivity ? (
        <Activity mode={visible ? 'visible' : 'hidden'}>
          <ChatMessage message={message} />
        </Activity>
      ) : strategy === 'selfvirtual' ? (
        visible ? <ChatMessage message={message} /> : null
      ) : (
        <ChatMessage message={message} />
      )}
    </div>
  )
})

function Banner({ strategy }: { strategy: Strategy }) {
  const m = useSyncExternalStore(subscribe, getSnapshot)
  const avg = m.commitCount ? m.totalCommitMs / m.commitCount : 0

  return (
    <div className={`banner mode-${strategy}`}>
      <div className="banner-mode">{STRATEGY_LABEL[strategy]}</div>
      <Stat label="FPS" value={m.fps} good={m.fps >= 50} bad={m.fps < 30} />
      <Stat
        label="Heap"
        value={m.heapMB ? `${m.heapMB}MB` : 'n/a'}
        hint="used JS heap size (performance.memory, coarse/quantized)"
      />
      <Stat
        label="UA memory"
        value={m.uaMemoryMB ? `${m.uaMemoryMB}MB` : '…'}
        hint="measureUserAgentSpecificMemory() — precise, sampled every ~5s (needs cross-origin isolation)"
      />
      <Stat
        label="DOM rows"
        value={m.domRows}
        hint="row elements currently present in the DOM"
      />
      <Stat
        label="Active effects"
        value={m.activeEffects}
        hint="live subscriptions currently mounted"
      />
      <Stat
        label="Ticks/sec"
        value={m.ticksPerSec}
        hint="work performed by live messages each second"
      />
      <Stat
        label="Long frames"
        value={m.longFrames}
        bad={m.longFrames > 0}
        hint="LoAF: animation frames that took >50ms (jank)"
      />
      <Stat
        label="Worst frame"
        value={`${m.worstFrameMs.toFixed(0)}ms`}
        bad={m.worstFrameMs > 100}
        hint="LoAF: longest single animation frame"
      />
      <Stat
        label="FX setup"
        value={m.totalMounts}
        hint="effect setups (Activity re-runs these on show; component stays mounted)"
      />
      <Stat
        label="FX teardown"
        value={m.totalUnmounts}
        hint="effect cleanups (Activity runs these on hide WITHOUT unmounting; state is kept)"
      />
      <Stat label="Commits" value={m.commitCount} />
      <Stat label="Last commit" value={`${m.lastCommitMs.toFixed(1)}ms`} />
      <Stat label="Avg commit" value={`${avg.toFixed(1)}ms`} />
    </div>
  )
}

function Stat({
  label,
  value,
  hint,
  good,
  bad,
}: {
  label: string
  value: number | string
  hint?: string
  good?: boolean
  bad?: boolean
}) {
  return (
    <div className="stat" title={hint}>
      <div className={`stat-value ${good ? 'good' : ''} ${bad ? 'bad' : ''}`}>
        {value}
      </div>
      <div className="stat-label">{label}</div>
    </div>
  )
}

export default function App() {
  const [count, setCount] = useState<number>(300)
  const [strategy, setStrategy] = useState<Strategy>('activity')
  const messages = useMemo(() => makeMessages(count), [count])

  const scrollRef = useRef<HTMLDivElement>(null)
  const [range, setRange] = useState({ start: 0, end: 0 })

  // Cumulative vertical offsets for virtualization.
  const layout = useMemo(() => {
    const offsets: number[] = []
    let acc = 0
    for (const m of messages) {
      offsets.push(acc)
      acc += m.height + ROW_GAP
    }
    return { offsets, total: acc }
  }, [messages])

  // --- Activity strategies: drive each row's visible/hidden mode. ------------
  // 'activity' uses an IntersectionObserver; 'activitycv' instead reuses the
  // browser's content-visibility state via contentvisibilityautostatechange —
  // no observer at all. Both write to the per-row store, so App never
  // re-renders on scroll.
  useLayoutEffect(() => {
    resetVisibility()
    const root = scrollRef.current
    if (!root) return

    if (strategy === 'activity') {
      const observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            const id = Number(entry.target.getAttribute('data-id'))
            setVisible(id, entry.isIntersecting)
          }
        },
        { root, rootMargin: '150px 0px', threshold: 0 },
      )
      root.querySelectorAll('[data-id]').forEach((el) => observer.observe(el))
      return () => observer.disconnect()
    }

    if (strategy === 'activitycv' || strategy === 'selfvirtual') {
      const els = Array.from(root.querySelectorAll<HTMLElement>('[data-id]'))
      const onChange = (e: Event) => {
        const el = e.currentTarget as HTMLElement
        const id = Number(el.getAttribute('data-id'))
        setVisible(id, !(e as unknown as { skipped: boolean }).skipped)
      }
      // Seed initial state (the event only fires on subsequent changes).
      const rootRect = root.getBoundingClientRect()
      const margin = 150
      for (const el of els) {
        const id = Number(el.getAttribute('data-id'))
        const r = el.getBoundingClientRect()
        setVisible(
          id,
          r.bottom > rootRect.top - margin && r.top < rootRect.bottom + margin,
        )
        el.addEventListener('contentvisibilityautostatechange', onChange)
      }
      return () => {
        for (const el of els)
          el.removeEventListener('contentvisibilityautostatechange', onChange)
      }
    }
  }, [messages, strategy])

  // --- Virtual strategy: window the list based on scroll position. -----------
  useLayoutEffect(() => {
    if (strategy !== 'virtual') return
    const root = scrollRef.current
    if (!root) return
    // Scroll events are already frame-aligned by the browser, so compute the
    // window synchronously — no rAF (which pauses on backgrounded tabs).
    const update = () => {
      const top = root.scrollTop
      const bottom = top + root.clientHeight
      const overscan = 6
      const start = Math.max(0, upperBound(layout.offsets, top) - 1 - overscan)
      const end = Math.min(messages.length, upperBound(layout.offsets, bottom) + overscan)
      setRange({ start, end })
    }
    update()
    root.addEventListener('scroll', update, { passive: true })
    return () => root.removeEventListener('scroll', update)
  }, [strategy, layout, messages.length])

  // Report how many rows are actually in the DOM for the current strategy.
  const domRows =
    strategy === 'virtual' ? Math.max(0, range.end - range.start) : messages.length
  useEffect(() => {
    metrics.setDomRows(domRows)
  }, [domRows])

  const onProfilerRender = (
    _id: string,
    _phase: unknown,
    actualDuration: number,
  ) => {
    metrics.committed(actualDuration)
  }

  return (
    <div className="app">
      <Banner strategy={strategy} />

      <div className="controls">
        <h1>
          Chat log &amp; <code>&lt;Activity&gt;</code> vs virtualization harness
        </h1>
        <div className="controls-row">
          <div className="seg strategy">
            {(['activity', 'activitycv', 'cv', 'selfvirtual', 'none', 'virtual'] as const).map(
              (s) => (
              <button
                key={s}
                className={s === strategy ? 'active' : ''}
                onClick={() => setStrategy(s)}
              >
                {STRATEGY_LABEL[s]}
              </button>
            ))}
          </div>

          <div className="seg">
            {COUNT_OPTIONS.map((c) => (
              <button
                key={c}
                className={c === count ? 'active' : ''}
                onClick={() => setCount(c)}
              >
                {c >= 1000 ? `${c / 1000}k` : c} msgs
              </button>
            ))}
          </div>

          <button className="reset" onClick={() => metrics.reset()}>
            reset stats
          </button>
        </div>
        <p className="hint">
          Compare three strategies for a long chat log.{' '}
          <strong>Activity</strong> keeps every row in the DOM but hides
          off-screen ones (state kept, effects torn down).{' '}
          <strong>None</strong> renders and mounts everything.{' '}
          <strong>Virtualized</strong> unmounts off-screen rows entirely —
          watch <strong>DOM rows</strong> collapse, at the cost of losing
          off-screen state. The <code>IntersectionObserver</code> only runs for
          the Activity strategy.
        </p>
      </div>

      <Profiler id="chat" onRender={onProfilerRender}>
        <div className="log" ref={scrollRef}>
          {strategy === 'virtual' ? (
            <div style={{ height: layout.total, position: 'relative' }}>
              {messages.slice(range.start, range.end).map((message, i) => {
                const index = range.start + i
                return (
                  <div
                    key={message.id}
                    className="vrow"
                    style={{ transform: `translateY(${layout.offsets[index]}px)` }}
                  >
                    <Row message={message} strategy="virtual" />
                  </div>
                )
              })}
            </div>
          ) : (
            messages.map((message) => (
              <Row key={message.id} message={message} strategy={strategy} />
            ))
          )}
        </div>
      </Profiler>
    </div>
  )
}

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
import {
  defineChatMessageElement,
  getHost,
  getHostVisible,
  getMountedIds,
  getVisibleHostIds,
  observeHostVisibility,
  resetHosts,
  subscribeHostVisible,
  subscribeMounted,
  subscribeVisibleHosts,
} from './chatMessageElement'
import { createPortal } from 'react-dom'
import './App.css'

const ROW_GAP = 8 // px of margin below each row, kept in sync with .row CSS

// Focusable elements used by the Portal (flat 1 layer) keyboard bridge.
const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

type Strategy =
  | 'activity'
  | 'activitycv'
  | 'cv'
  | 'selfvirtual'
  | 'portal'
  | 'portalunmount'
  | 'portallayer'
  | 'portalflat'
  | 'portalvirtual'
  | 'none'
  | 'virtual'

const STRATEGY_LABEL: Record<Strategy, string> = {
  activity: 'Activity',
  activitycv: 'Activity + CV',
  cv: 'CV only',
  selfvirtual: 'Self-virt (CV)',
  portal: 'Portal (Activity)',
  portalunmount: 'Portal (unmount)',
  portallayer: 'Portal (1 layer)',
  portalflat: 'Portal (flat 1 layer)',
  portalvirtual: 'Portal (virtual)',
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
  portal:
    'Portal (Activity): <chat-message> web components own visibility; React portals content in and keeps it mounted, using Activity to hide off-screen (state kept)',
  portalunmount:
    'Portal (unmount): same web components, but React mounts/unmounts content based on the CSS visibility signal (off-screen content is destroyed, state lost)',
  portallayer:
    'Portal (1 layer): VIRTUALIZED shells (only the visible window exists in the DOM) as empty spacers, with ALL visible content rendered into ONE shared portal container (positioned) — so DOM nodes stay bounded AND React attaches only one event-delegation set instead of one per host',
  portalflat:
    'Portal (flat 1 layer): EVERY <chat-message> shell stays in the DOM (visibility self-reported by the web component via content-visibility), and ALL visible content is portaled into ONE shared container in visual order — one event-delegation set, correct Tab order, and a keyboard bridge that pulls off-screen rows into view so the whole list stays reachable. N shell nodes (shells are NOT virtualized).',
  portalvirtual:
    'Portal (virtual): the shells themselves are virtualized — only the visible window of <chat-message> hosts exists in the DOM (mounted/unmounted on scroll), with React content portaled in. Bounds DOM node count at any list size.',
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

const FILLER = [
  'Here is a bit more detail about what is happening and why it matters in practice.',
  'You can reproduce it locally by starting the dev server and watching the console output.',
  'The fix keeps component state stable while avoiding an extra allocation on every render.',
  'We measured the difference across several runs and the improvement was consistent each time.',
  'This approach scales cleanly as long as the working set of mounted rows stays bounded.',
  'If you scroll away and come back, notice whether the state and scroll position are retained.',
  'The trade-off is between memory footprint, listener count, and how much work happens per frame.',
  'Let me know if you want me to expand on any of these points or add a concrete example.',
]

function makeMessages(count: number): Message[] {
  const out: Message[] = []
  for (let i = 0; i < count; i++) {
    const base = SAMPLE[i % SAMPLE.length]
    const text = `${base} ${FILLER.join(' ')}`
    out.push({
      id: i,
      role: i % 2 === 0 ? 'assistant' : 'user',
      text,
      height: 190 + ((i * 37) % 80),
    })
  }
  return out
}

const COUNT_OPTIONS = [100, 300, 800, 10000, 100000] as const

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

function Banner({ strategy }: { strategy: Strategy }) {  const m = useSyncExternalStore(subscribe, getSnapshot)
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
  const [count, setCount] = useState<number>(10000)
  const [strategy, setStrategy] = useState<Strategy>('portalunmount')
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

  // Gap-less offsets that match the imperatively-appended shells (no ROW_GAP),
  // used to position children inside the single shared portal layer and to
  // window the virtualized shells.
  const portalLayout = useMemo(() => {
    const offsets: number[] = []
    let acc = 0
    for (const m of messages) {
      offsets.push(acc)
      acc += m.height
    }
    return { offsets, total: acc }
  }, [messages])

  const [overlay, setOverlay] = useState<HTMLDivElement | null>(null)
  const [windowIds, setWindowIds] = useState<number[]>([])
  const shellMap = useRef<Map<number, HTMLElement>>(new Map())
  // Pool of React portal wrappers reused by Portal (unmount).
  const [pool, setPool] = useState<HTMLDivElement[]>([])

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
      // A SINGLE delegated listener on the container (the event bubbles),
      // instead of one per row element.
      const onChange = (e: Event) => {
        const el = e.target as HTMLElement | null
        if (!el || !el.hasAttribute?.('data-id')) return
        setVisible(
          Number(el.getAttribute('data-id')),
          !(e as unknown as { skipped: boolean }).skipped,
        )
      }
      root.addEventListener('contentvisibilityautostatechange', onChange)
      // Seed initial state in one pass (the event only fires on change).
      const rootRect = root.getBoundingClientRect()
      const margin = 150
      root.querySelectorAll<HTMLElement>('[data-id]').forEach((el) => {
        const r = el.getBoundingClientRect()
        setVisible(
          Number(el.getAttribute('data-id')),
          r.bottom > rootRect.top - margin && r.top < rootRect.bottom + margin,
        )
      })
      return () =>
        root.removeEventListener('contentvisibilityautostatechange', onChange)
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
    strategy === 'virtual'
      ? Math.max(0, range.end - range.start)
      : strategy === 'portalvirtual' || strategy === 'portallayer'
        ? windowIds.length
        : messages.length
  useEffect(() => {
    metrics.setDomRows(domRows)
  }, [domRows])
  // --- Portal strategy: imperatively append <chat-message> hosts to the DOM.
  // This models an outer, non-React owner of the list. React fills the hosts
  // in via <PortalLayer/>. (portallayer is virtualized separately below.)
  useLayoutEffect(() => {
    if (
      strategy !== 'portal' &&
      strategy !== 'portalunmount' &&
      strategy !== 'portalflat'
    )
      return
    defineChatMessageElement()
    const root = scrollRef.current
    if (!root) return
    resetHosts()
    const frag = document.createDocumentFragment()
    for (const m of messages) {
      const el = document.createElement('chat-message')
      el.setAttribute('data-id', String(m.id))
      el.setAttribute('data-height', String(m.height))
      if (strategy === 'portalflat') {
        // Empty spacer; ALL content (and all focusables) live in the single
        // shared overlay, so the shell stays non-focusable. That keeps the
        // overlay the one ordered set of tab stops (visual order). Explicit
        // height keeps the row size stable on and off screen.
        el.style.height = `${m.height}px`
      } else {
        // The content is portaled INTO the shell, so when on-screen the shell
        // would size to its (short) content. Floor it to the reserved height so
        // rows stay a consistent size on and off screen (no shrink/scroll-shift).
        el.style.minHeight = `${m.height}px`
      }
      frag.appendChild(el)
    }
    root.appendChild(frag)

    // The flat single-layer strategy renders all visible content into one
    // shared container that overlays the (non-virtualized) shells.
    let overlayEl: HTMLDivElement | null = null
    if (strategy === 'portalflat') {
      overlayEl = document.createElement('div')
      overlayEl.className = 'overlay'
      root.appendChild(overlayEl)
      setOverlay(overlayEl)
    }

    // Portal (unmount) uses a POOL of React portal wrappers, created once and
    // reparented into the visible shells (no per-host portal, listeners paid
    // once, no create/destroy churn on scroll).
    const poolWrappers: HTMLDivElement[] = []
    if (strategy === 'portalunmount') {
      const K = Math.ceil(root.clientHeight / 190) * 3 + 6
      for (let k = 0; k < K; k++) {
        const w = document.createElement('div')
        w.className = 'pool-wrap'
        poolWrappers.push(w)
      }
      setPool(poolWrappers)
    }

    // One delegated listener services every host (the event bubbles) and writes
    // to the visibility store; the portal layers read from it.
    const stopObserving = observeHostVisibility(root)
    return () => {
      stopObserving()
      root.querySelectorAll('chat-message').forEach((el) => el.remove())
      poolWrappers.forEach((w) => w.remove())
      if (poolWrappers.length) setPool([])
      if (overlayEl) {
        overlayEl.remove()
        setOverlay(null)
      }
      resetHosts()
    }
  }, [strategy, messages])

  // --- Portal (virtual) & Portal (1 layer): virtualize the shells themselves.
  // Only the visible window of <chat-message> hosts exists in the DOM at once,
  // so DOM node count stays bounded regardless of list size.
  //  - portalvirtual portals content INTO each windowed shell.
  //  - portallayer  keeps the windowed shells as EMPTY spacers/tab-order probes
  //    and portals ALL visible content into ONE shared overlay (a single React
  //    event-delegation set instead of one per host).
  useLayoutEffect(() => {
    if (strategy !== 'portalvirtual' && strategy !== 'portallayer') return
    defineChatMessageElement()
    const root = scrollRef.current
    if (!root) return
    const sizer = document.createElement('div')
    sizer.style.position = 'relative'
    sizer.style.height = `${portalLayout.total}px`
    root.appendChild(sizer)

    // The single-layer strategy renders all content into one shared container
    // that overlays the (bounded) windowed shells.
    let overlayEl: HTMLDivElement | null = null
    if (strategy === 'portallayer') {
      overlayEl = document.createElement('div')
      overlayEl.className = 'overlay'
      sizer.appendChild(overlayEl)
      setOverlay(overlayEl)
    }

    const map = shellMap.current
    map.clear()

    const overscan = 4
    let curStart = -1
    let curEnd = -1
    const update = () => {
      const top = root.scrollTop
      const bottom = top + root.clientHeight
      const start = Math.max(0, upperBound(portalLayout.offsets, top) - 1 - overscan)
      const end = Math.min(
        messages.length,
        upperBound(portalLayout.offsets, bottom) + overscan,
      )
      if (start === curStart && end === curEnd) return
      curStart = start
      curEnd = end
      // Create shells for the new window synchronously so portals have targets.
      for (let i = start; i < end; i++) {
        if (!map.has(i)) {
          const m = messages[i]
          const el = document.createElement('chat-message')
          el.setAttribute('data-id', String(i))
          el.style.position = 'absolute'
          el.style.left = '0'
          el.style.right = '0'
          el.style.top = '0'
          el.style.transform = `translateY(${portalLayout.offsets[i]}px)`
          if (strategy === 'portallayer') {
            // Empty spacer; its content lives in the shared overlay. Give it an
            // explicit height, plus a native focusable link so tab order (DOM
            // order) can be compared against the overlay content (offset order).
            el.style.height = `${m.height}px`
            el.setAttribute('data-wc-link', '')
          } else {
            el.style.minHeight = `${m.height}px`
          }
          sizer.appendChild(el)
          map.set(i, el)
        }
      }
      const ids: number[] = []
      for (let i = start; i < end; i++) ids.push(i)
      setWindowIds(ids)
    }
    update()
    root.addEventListener('scroll', update, { passive: true })
    return () => {
      root.removeEventListener('scroll', update)
      for (const [, el] of map) el.remove()
      map.clear()
      sizer.remove()
      if (overlayEl) {
        overlayEl.remove()
        setOverlay(null)
      }
      setWindowIds([])
    }
  }, [strategy, messages, portalLayout])

  // Remove shells that left the window AFTER React has unmounted their portals
  // (so we never detach a node React still renders into).
  useEffect(() => {
    if (strategy !== 'portalvirtual' && strategy !== 'portallayer') return
    const map = shellMap.current
    const keep = new Set(windowIds)
    for (const [id, el] of map) {
      if (!keep.has(id)) {
        el.remove()
        map.delete(id)
      }
    }
  }, [strategy, windowIds])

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
            {(['activity', 'activitycv', 'cv', 'selfvirtual', 'portal', 'portalunmount', 'portallayer', 'portalflat', 'portalvirtual', 'none', 'virtual'] as const).map(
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
          Seven strategies for a long chat log.{' '}
          <strong>Activity</strong>/<strong>Activity + CV</strong> keep rows in
          the DOM but hide off-screen ones (state kept, effects torn down).{' '}
          <strong>CV only</strong> skips off-screen rendering but keeps all
          effects live. <strong>Self-virt (CV)</strong> unmounts each row's own
          content when the browser skips it. <strong>Portal (WC)</strong>{' '}
          appends <code>&lt;chat-message&gt;</code> web components to the DOM
          imperatively and portals React content only into the on-screen ones.{' '}
          <strong>None</strong> mounts everything; <strong>Virtualized</strong>{' '}
          renders only a scroll window.
        </p>
      </div>

      <Profiler id="chat" onRender={onProfilerRender}>
        {strategy === 'portal' ||
        strategy === 'portalunmount' ||
        strategy === 'portallayer' ||
        strategy === 'portalflat' ||
        strategy === 'portalvirtual' ? (
          <div className="log" ref={scrollRef} key="portal" style={{ padding: 0 }} />
        ) : (
          <div className="log" ref={scrollRef} key="list">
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
        )}
        {strategy === 'portal' && <PortalLayer messages={messages} />}
        {strategy === 'portalunmount' && (
          <PortalUnmountLayer messages={messages} pool={pool} />
        )}
        {strategy === 'portallayer' && overlay && (
          <PortalSingleLayer
            messages={messages}
            offsets={portalLayout.offsets}
            windowIds={windowIds}
            container={overlay}
          />
        )}
        {strategy === 'portalflat' && overlay && (
          <PortalFlatLayer
            messages={messages}
            offsets={portalLayout.offsets}
            container={overlay}
          />
        )}
        {strategy === 'portalvirtual' && (
          <PortalVirtualLayer
            messages={messages}
            windowIds={windowIds}
            shellMap={shellMap}
          />
        )}
      </Profiler>
    </div>
  )
}

/**
 * Renders React content into <chat-message> hosts via portals. It portals into
 * every host that has been on-screen at least once (kept alive so state
 * survives), and re-renders only when that set grows — not on every scroll.
 */
function PortalLayer({ messages }: { messages: Message[] }) {
  const mountedIds = useSyncExternalStore(subscribeMounted, getMountedIds)
  return (
    <>
      {mountedIds.map((id) => {
        const host = getHost(id)
        const message = messages[id]
        if (!host || !message) return null
        return createPortal(
          <PortalMessage id={id} message={message} />,
          host,
          String(id),
        )
      })}
    </>
  )
}

/**
 * A portaled message. It reads *its own* host's visibility (owned by the web
 * component) and drives <Activity> — so off-screen messages keep their state
 * while their effects are torn down, and only this row re-renders when its
 * host's visibility flips.
 */
function PortalMessage({ id, message }: { id: number; message: Message }) {
  const subscribe = useMemo(
    () => (cb: () => void) => subscribeHostVisible(id, cb),
    [id],
  )
  const getSnapshot = useMemo(() => () => getHostVisible(id), [id])
  const visible = useSyncExternalStore(subscribe, getSnapshot)
  return (
    <Activity mode={visible ? 'visible' : 'hidden'}>
      <ChatMessage message={message} />
    </Activity>
  )
}

/**
 * Portal-based mount/unmount. React portals content into the hosts the web
 * component currently reports visible, and removes the portal (unmounting the
 * content, losing state) when they scroll off. Uses a plain useState + manual
 * subscription — deliberately NOT useSyncExternalStore.
 */
function PortalUnmountLayer({
  messages,
  pool,
}: {
  messages: Message[]
  pool: HTMLDivElement[]
}) {
  const [visibleIds, setVisibleIds] = useState<number[]>(getVisibleHostIds)
  useEffect(() => {
    setVisibleIds(getVisibleHostIds())
    return subscribeVisibleHosts(() => setVisibleIds(getVisibleHostIds()))
  }, [])
  // Reparent each pooled wrapper into its assigned visible shell (reuse, not
  // recreate) — wrappers keep their ~139 listeners across moves. Reparenting
  // detaches the subtree and would blur any focused control, so we capture the
  // active element first and restore focus after the moves (keyboard nav).
  useLayoutEffect(() => {
    const active = document.activeElement as HTMLElement | null
    const focusedInPool = !!active && pool.some((w) => w.contains(active))
    for (let k = 0; k < pool.length; k++) {
      const id = visibleIds[k]
      const host = id != null ? getHost(id) : null
      if (host) {
        if (pool[k].parentElement !== host) host.appendChild(pool[k])
      } else if (pool[k].parentElement) {
        pool[k].remove()
      }
    }
    if (
      focusedInPool &&
      active &&
      active.isConnected &&
      document.activeElement !== active
    ) {
      active.focus({ preventScroll: true })
    }
  }, [visibleIds, pool])
  return (
    <>
      {pool.map((wrapper, k) => {
        const id = visibleIds[k]
        const message = id != null ? messages[id] : null
        if (!message) return null
        return createPortal(<ChatMessage message={message} />, wrapper, String(k))
      })}
    </>
  )
}

/**
 * Single-layer portal: renders ALL visible content into one shared container,
 * with each item absolutely positioned to line up with its shell. Because it's
 * one container, React attaches only ONE event-delegation set (~139 listeners
 * total) instead of one per host. The visible set is the virtualized scroll
 * window (the shells themselves are windowed), so it also stays bounded.
 */
function PortalSingleLayer({
  messages,
  offsets,
  windowIds,
  container,
}: {
  messages: Message[]
  offsets: number[]
  windowIds: number[]
  container: HTMLElement
}) {
  return createPortal(
    <>
      {windowIds.map((id) => {
        const message = messages[id]
        if (!message) return null
        return (
          <div
            key={id}
            className="overlay-item"
            style={{ transform: `translateY(${offsets[id]}px)` }}
          >
            <ChatMessage message={message} />
          </div>
        )
      })}
    </>,
    container,
  )
}

/**
 * Flat single-layer portal: like PortalSingleLayer, but every <chat-message>
 * shell stays in the DOM and the visible set comes from the web component's own
 * content-visibility signal (getVisibleHostIds) rather than a virtualized scroll
 * window. Content is still portaled into ONE shared container, so there is a
 * single event-delegation set regardless of how many shells exist.
 *
 * Navigation: all focusables live in this one overlay and are rendered in
 * visual (id) order, so Tab order matches visual order for the rendered window.
 * Off-screen rows aren't rendered, so a keyboard bridge (below) pulls the
 * adjacent row into view when focus reaches the overlay's edge, keeping the
 * whole list reachable without a focusable element per shell.
 */
function PortalFlatLayer({
  messages,
  offsets,
  container,
}: {
  messages: Message[]
  offsets: number[]
  container: HTMLElement
}) {
  const [visibleIds, setVisibleIds] = useState<number[]>(getVisibleHostIds)
  useEffect(() => {
    setVisibleIds(getVisibleHostIds())
    return subscribeVisibleHosts(() => setVisibleIds(getVisibleHostIds()))
  }, [])

  // When Tab reaches the first/last focusable of the rendered window, scroll the
  // adjacent (unrendered) row into view so content-visibility realizes it, then
  // hand focus to it once React has committed the new overlay item.
  const pendingFocus = useRef<{ id: number; edge: 'first' | 'last' } | null>(
    null,
  )
  useEffect(() => {
    const root = container.parentElement
    if (!root) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return
      const active = document.activeElement as HTMLElement | null
      if (!active || !container.contains(active)) return
      const focusables = Array.from(
        container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      )
      if (focusables.length === 0) return
      const atEnd = active === focusables[focusables.length - 1]
      const atStart = active === focusables[0]
      if (!e.shiftKey && atEnd) {
        const nextId = visibleIds[visibleIds.length - 1] + 1
        if (nextId < messages.length) {
          e.preventDefault()
          pendingFocus.current = { id: nextId, edge: 'first' }
          getHost(nextId)?.scrollIntoView({ block: 'nearest' })
        }
      } else if (e.shiftKey && atStart) {
        const prevId = visibleIds[0] - 1
        if (prevId >= 0) {
          e.preventDefault()
          pendingFocus.current = { id: prevId, edge: 'last' }
          getHost(prevId)?.scrollIntoView({ block: 'nearest' })
        }
      }
    }
    root.addEventListener('keydown', onKeyDown)
    return () => root.removeEventListener('keydown', onKeyDown)
  }, [container, visibleIds, messages.length])

  // Once the target row has been realized in the overlay, move focus into it.
  useLayoutEffect(() => {
    const pending = pendingFocus.current
    if (!pending) return
    const item = container.querySelector<HTMLElement>(
      `[data-oid="${pending.id}"]`,
    )
    if (!item) return // not realized yet; a later commit will satisfy it
    const focusables = Array.from(
      item.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
    )
    if (focusables.length > 0) {
      const target =
        pending.edge === 'first'
          ? focusables[0]
          : focusables[focusables.length - 1]
      target.focus({ preventScroll: true })
    }
    pendingFocus.current = null
  }, [visibleIds, container])

  return createPortal(
    <>
      {visibleIds.map((id) => {
        const message = messages[id]
        if (!message) return null
        return (
          <div
            key={id}
            data-oid={id}
            className="overlay-item"
            style={{ transform: `translateY(${offsets[id]}px)` }}
          >
            <ChatMessage message={message} />
          </div>
        )
      })}
    </>,
    container,
  )
}

/**
 * Portal (virtual): portals content into the windowed shells (which are created
 * and destroyed imperatively on scroll). Only the visible window is ever in the
 * DOM, so node count stays bounded no matter how large the list is.
 */
function PortalVirtualLayer({
  messages,
  windowIds,
  shellMap,
}: {
  messages: Message[]
  windowIds: number[]
  shellMap: { current: Map<number, HTMLElement> }
}) {
  return (
    <>
      {windowIds.map((id) => {
        const host = shellMap.current.get(id)
        const message = messages[id]
        if (!host || !message) return null
        return createPortal(<ChatMessage message={message} />, host, String(id))
      })}
    </>
  )
}

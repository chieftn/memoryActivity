import {
  Activity,
  memo,
  Profiler,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { ChatMessage, type Message } from './ChatMessage'
import { getSnapshot, metrics, subscribe } from './metrics'
import './App.css'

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

/**
 * One list row. The observed wrapper always stays in the DOM (reserving its
 * height) so IntersectionObserver keeps working even when the inner content is
 * hidden by <Activity>. The visibility badge lives outside <Activity> so it is
 * always shown.
 */
const Row = memo(function Row({
  message,
  visible,
  useActivity,
}: {
  message: Message
  visible: boolean
  useActivity: boolean
}) {
  const effectsActive = !useActivity || visible

  return (
    <div className="row" data-id={message.id} style={{ height: message.height }}>
      <span
        className={`badge ${visible ? 'on' : 'off'}`}
        title={
          effectsActive
            ? 'In viewport / effects running'
            : 'Off-screen / hidden by <Activity>, effects torn down, state kept'
        }
      >
        {visible ? '● visible' : '○ off-screen'}
        <span className="badge-fx">{effectsActive ? 'fx on' : 'fx off'}</span>
      </span>
      {useActivity ? (
        <Activity mode={visible ? 'visible' : 'hidden'}>
          <ChatMessage message={message} />
        </Activity>
      ) : (
        <ChatMessage message={message} />
      )}
    </div>
  )
})

function Banner({ useActivity }: { useActivity: boolean }) {
  const m = useSyncExternalStore(subscribe, getSnapshot)
  const avg = m.commitCount ? m.totalCommitMs / m.commitCount : 0

  return (
    <div className={`banner ${useActivity ? 'mode-activity' : 'mode-plain'}`}>
      <div className="banner-mode">
        {useActivity ? 'Activity: ON' : 'Activity: OFF'}
      </div>
      <Stat label="FPS" value={m.fps} good={m.fps >= 50} bad={m.fps < 30} />
      <Stat
        label="Heap"
        value={m.heapMB ? `${m.heapMB}MB` : 'n/a'}
        hint="used JS heap size (Chromium only)"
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
      <Stat label="Mounts" value={m.totalMounts} />
      <Stat label="Unmounts" value={m.totalUnmounts} />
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
  const [useActivity, setUseActivity] = useState(true)
  const messages = useMemo(() => makeMessages(count), [count])

  const scrollRef = useRef<HTMLDivElement>(null)
  const [visibleIds, setVisibleIds] = useState<Set<number>>(() => new Set())

  // Observe every row wrapper. Wrappers are always mounted (they reserve
  // height), so this works identically whether or not <Activity> is used.
  useLayoutEffect(() => {
    const root = scrollRef.current
    if (!root) return
    const observer = new IntersectionObserver(
      (entries) => {
        setVisibleIds((prev) => {
          const next = new Set(prev)
          for (const entry of entries) {
            const id = Number(entry.target.getAttribute('data-id'))
            if (entry.isIntersecting) next.add(id)
            else next.delete(id)
          }
          return next
        })
      },
      { root, rootMargin: '150px 0px', threshold: 0 },
    )
    root.querySelectorAll('[data-id]').forEach((el) => observer.observe(el))
    return () => observer.disconnect()
  }, [messages])

  const onProfilerRender = (
    _id: string,
    _phase: unknown,
    actualDuration: number,
  ) => {
    metrics.committed(actualDuration)
  }

  return (
    <div className="app">
      <Banner useActivity={useActivity} />

      <div className="controls">
        <h1>
          Chat log &amp; <code>&lt;Activity&gt;</code> perf harness
        </h1>
        <div className="controls-row">
          <label className="toggle">
            <input
              type="checkbox"
              checked={useActivity}
              onChange={(e) => setUseActivity(e.target.checked)}
            />
            Wrap off-screen messages in{' '}
            <code>&lt;Activity mode="hidden"&gt;</code>
          </label>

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
          Scroll the log. The badge shows each message's viewport visibility and
          whether its effects are live. With Activity on, off-screen messages
          keep their state but their effects are torn down — watch{' '}
          <strong>active effects</strong>, <strong>ticks/sec</strong> and{' '}
          <strong>FPS</strong> change when you toggle it.
        </p>
      </div>

      <Profiler id="chat" onRender={onProfilerRender}>
        <div className="log" ref={scrollRef}>
          {messages.map((message) => (
            <Row
              key={message.id}
              message={message}
              visible={visibleIds.has(message.id)}
              useActivity={useActivity}
            />
          ))}
        </div>
      </Profiler>
    </div>
  )
}

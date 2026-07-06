/**
 * A tiny external metrics store. Messages mutate live counters imperatively;
 * a single requestAnimationFrame loop publishes an immutable snapshot (and
 * computes FPS / ticks-per-second) so the banner updates smoothly instead of
 * re-rendering on every counter bump.
 */
export type Metrics = {
  /** Messages whose effects are currently mounted (live subscriptions). */
  activeEffects: number
  /** Row elements currently present in the DOM. */
  domRows: number
  /** Cumulative effect mounts since last reset. */
  totalMounts: number
  /** Cumulative effect cleanups since last reset. */
  totalUnmounts: number
  /** Number of React commits observed by the <Profiler>. */
  commitCount: number
  /** Duration (ms) of the most recent commit. */
  lastCommitMs: number
  /** Sum of all commit durations (ms) — used to derive the average. */
  totalCommitMs: number
  /** Cumulative interval ticks fired by mounted messages. */
  intervalTicks: number
  /** Interval ticks fired per second (live work rate). */
  ticksPerSec: number
  /** Rendered frames per second. */
  fps: number
  /** Used JS heap in MB (Chromium only; 0 when unavailable). */
  heapMB: number
  /** Precise agent memory in MB via measureUserAgentSpecificMemory() (0 = n/a). */
  uaMemoryMB: number
  /** Count of long animation frames (>50ms) observed via the LoAF API. */
  longFrames: number
  /** Duration (ms) of the worst long animation frame seen. */
  worstFrameMs: number
  /** Total blocking time (ms) attributed to long animation frames. */
  blockingMs: number
}

function freshCounters(): Metrics {
  return {
    activeEffects: 0,
    domRows: 0,
    totalMounts: 0,
    totalUnmounts: 0,
    commitCount: 0,
    lastCommitMs: 0,
    totalCommitMs: 0,
    intervalTicks: 0,
    ticksPerSec: 0,
    fps: 0,
    heapMB: 0,
    uaMemoryMB: 0,
    longFrames: 0,
    worstFrameMs: 0,
    blockingMs: 0,
  }
}

let counters = freshCounters()
let snapshot: Metrics = { ...counters }

const listeners = new Set<() => void>()
let rafId = 0
let frames = 0
let windowStart = 0
let ticksAtWindowStart = 0

// --- Memory (Chromium-only, non-standard performance.memory) ---------------
type MemoryInfo = { usedJSHeapSize: number }
const perfMemory = (performance as Performance & { memory?: MemoryInfo }).memory

// --- Precise memory via measureUserAgentSpecificMemory() (needs COOP+COEP) --
// Sampled on a slow, self-rescheduling timer so it never blocks interaction.
type MeasureMemory = () => Promise<{ bytes: number }>
const measureMemory = (
  performance as Performance & { measureUserAgentSpecificMemory?: MeasureMemory }
).measureUserAgentSpecificMemory

if (typeof measureMemory === 'function' && crossOriginIsolated) {
  const sample = async () => {
    try {
      const { bytes } = await measureMemory.call(performance)
      counters.uaMemoryMB = Math.round(bytes / 1048576)
    } catch {
      // Measurement can reject (e.g. detached frame); ignore and retry later.
    }
  }
  const schedule = () => {
    setTimeout(async () => {
      await sample()
      schedule()
    }, 5000)
  }
  void sample()
  schedule()
}

// --- LoAF: Long Animation Frames API ---------------------------------------
type LoAFEntry = PerformanceEntry & { blockingDuration: number }
if (typeof PerformanceObserver !== 'undefined') {
  const supported =
    PerformanceObserver.supportedEntryTypes?.includes('long-animation-frame')
  if (supported) {
    try {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as LoAFEntry[]) {
          counters.longFrames++
          counters.blockingMs += entry.blockingDuration
          if (entry.duration > counters.worstFrameMs) {
            counters.worstFrameMs = entry.duration
          }
        }
      })
      observer.observe({ type: 'long-animation-frame', buffered: true })
    } catch {
      // LoAF not available in this browser; heap/FPS still work.
    }
  }
}

function loop(now: number) {
  frames++
  const dt = now - windowStart
  if (dt >= 500) {
    counters.fps = Math.round((frames * 1000) / dt)
    counters.ticksPerSec = Math.round(
      ((counters.intervalTicks - ticksAtWindowStart) * 1000) / dt,
    )
    if (perfMemory) {
      counters.heapMB = Math.round(perfMemory.usedJSHeapSize / 1048576)
    }
    frames = 0
    windowStart = now
    ticksAtWindowStart = counters.intervalTicks
  }
  // Publish a fresh immutable snapshot so useSyncExternalStore re-renders.
  snapshot = { ...counters }
  listeners.forEach((l) => l())
  rafId = requestAnimationFrame(loop)
}

export function subscribe(cb: () => void): () => void {
  listeners.add(cb)
  if (listeners.size === 1) {
    frames = 0
    windowStart = performance.now()
    ticksAtWindowStart = counters.intervalTicks
    rafId = requestAnimationFrame(loop)
  }
  return () => {
    listeners.delete(cb)
    if (listeners.size === 0) cancelAnimationFrame(rafId)
  }
}

export function getSnapshot(): Metrics {
  return snapshot
}

export const metrics = {
  effectMounted() {
    counters.activeEffects++
    counters.totalMounts++
  },
  effectUnmounted() {
    counters.activeEffects--
    counters.totalUnmounts++
  },
  committed(ms: number) {
    counters.commitCount++
    counters.lastCommitMs = ms
    counters.totalCommitMs += ms
  },
  ticked() {
    counters.intervalTicks++
  },
  setDomRows(n: number) {
    counters.domRows = n
  },
  /** Zero the cumulative counters but keep the live activeEffects gauge. */
  reset() {
    const active = counters.activeEffects
    const heap = counters.heapMB
    const dom = counters.domRows
    const uaMem = counters.uaMemoryMB
    counters = freshCounters()
    counters.activeEffects = active
    counters.heapMB = heap
    counters.domRows = dom
    counters.uaMemoryMB = uaMem
    ticksAtWindowStart = 0
    snapshot = { ...counters }
  },
}

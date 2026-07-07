import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import './App.css'

/**
 * Hybrid: DIRECT DOM shells (every turn present in the DOM — searchable,
 * addressable, with imperative prose) + a POOL of React `createPortal`
 * wrappers. The pool wrappers are created once (so their ~139 listeners each
 * are paid once) and are REPARENTED into the visible shells' .portal-slot as
 * you scroll. React portals the interactive extras into the pooled wrappers
 * keyed by slot, so the content reconciles in place.
 *
 * Net: all N turns in the DOM (direct-DOM flexibility) while the React content
 * uses only K reused portal targets (no per-turn portal, no listener churn).
 */

const COUNT = 2000
const MIN_HEIGHT = 300

type Msg = {
  id: number
  role: 'user' | 'assistant'
  text: string
  height: number
}

const SENTENCES = [
  'Sure — here is how you can set that up step by step.',
  'Could you share the full stack trace? It will help narrow it down.',
  'The key difference is how state is preserved across renders.',
  'I refactored the component to memoize the expensive computation.',
  'Let me know if you want me to add tests for the edge cases as well.',
  'The build passes locally now; the failure was a missing peer dependency.',
  'Here is a shorter version that avoids the extra allocation on every tick.',
  'That warning is safe to ignore in development but should be fixed first.',
]

function makeMessages(count: number): Msg[] {
  const out: Msg[] = []
  for (let i = 0; i < count; i++) {
    out.push({
      id: i,
      role: i % 2 === 0 ? 'assistant' : 'user',
      text: `${SENTENCES[i % SENTENCES.length]} ${SENTENCES[(i + 3) % SENTENCES.length]}`,
      height: 300 + ((i * 37) % 160),
    })
  }
  return out
}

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

/** The React-portaled interactive extras (fills a pooled wrapper). */
function MessageExtras({ message }: { message: Msg }) {
  if (message.role === 'user') {
    return (
      <div className="msg-actions">
        <a className="msg-link" href={`#message-${message.id}`}>
          permalink #{message.id}
        </a>
        <button className="msg-action" type="button">
          reply
        </button>
      </div>
    )
  }
  return (
    <>
      <p className="md-p">Here are the steps involved:</p>
      <ul className="md-list">
        <li>
          First, <code className="md-code">npm install</code> the missing peer
          dependency.
        </li>
        <li>
          Then wire up the <a href={`#cfg-${message.id}`}>configuration</a>{' '}
          block as shown below.
        </li>
        <li>
          Finally, run the build and confirm the{' '}
          <code className="md-code">output/</code> directory.
        </li>
      </ul>
      <pre className="md-pre">
        <code>
          <span className="tok-key">const</span>{' '}
          <span className="tok-var">result</span> ={' '}
          <span className="tok-fn">compute</span>(
          <span className="tok-num">{message.id}</span>){'\n'}
          <span className="tok-key">return</span>{' '}
          <span className="tok-var">result</span>.
          <span className="tok-fn">toString</span>()
        </code>
      </pre>
      <div className="msg-actions">
        <a className="msg-link" href={`#message-${message.id}`}>
          permalink #{message.id}
        </a>
        <button className="msg-action" type="button">
          reply
        </button>
      </div>
    </>
  )
}

/** Build a direct-DOM shell: imperative prose (searchable) + an empty slot. */
function buildShell(m: Msg): HTMLElement {
  const el = document.createElement('div')
  el.className = `msg ${m.role} shell`
  el.dataset.id = String(m.id)
  el.style.height = `${m.height}px`
  el.style.overflow = 'hidden'
  el.style.setProperty('content-visibility', 'auto')
  el.style.setProperty('contain-intrinsic-size', `auto ${m.height}px`)

  const avatar = document.createElement('div')
  avatar.className = 'msg-avatar'
  avatar.textContent = m.role === 'user' ? '🧑' : '🤖'

  const body = document.createElement('div')
  body.className = 'msg-body'

  const meta = document.createElement('div')
  meta.className = 'msg-meta'
  const role = document.createElement('span')
  role.className = 'msg-role'
  role.textContent = m.role
  const idSpan = document.createElement('span')
  idSpan.className = 'msg-id'
  idSpan.textContent = `#${m.id}`
  meta.append(role, idSpan)

  const prose = document.createElement('p')
  prose.className = 'md-p'
  prose.textContent = m.text

  const slot = document.createElement('div')
  slot.className = 'portal-slot'

  body.append(meta, prose, slot)
  el.append(avatar, body)
  return el
}

export default function AppAlternate() {
  const messages = useMemo(() => makeMessages(COUNT), [])
  const scrollRef = useRef<HTMLDivElement>(null)

  const offsets = useMemo(() => {
    const out: number[] = []
    let acc = 0
    for (const m of messages) {
      out.push(acc)
      acc += m.height
    }
    return out
  }, [messages])

  const [pool, setPool] = useState<HTMLDivElement[]>([])
  const [start, setStart] = useState(0)

  useLayoutEffect(() => {
    const root = scrollRef.current
    if (!root) return
    // Clear any stale shells (e.g. HMR re-run).
    root.querySelectorAll('.shell').forEach((el) => el.remove())

    // Direct DOM: every turn present as a shell with imperative prose.
    const shells: HTMLElement[] = []
    const frag = document.createDocumentFragment()
    for (const m of messages) {
      const el = buildShell(m)
      frag.appendChild(el)
      shells.push(el)
    }
    root.appendChild(frag)

    // Pool of React portal wrappers, created ONCE (listeners paid once).
    const K = Math.min(
      messages.length,
      Math.ceil(root.clientHeight / MIN_HEIGHT) + 6,
    )
    const wrappers: HTMLDivElement[] = []
    for (let k = 0; k < K; k++) {
      const w = document.createElement('div')
      w.className = 'pool-wrap'
      wrappers.push(w)
    }
    setPool(wrappers)

    const maxStart = Math.max(0, messages.length - K)
    let curStart = -1
    const update = () => {
      const top = root.scrollTop
      const s = Math.min(maxStart, Math.max(0, upperBound(offsets, top) - 1 - 3))
      if (s === curStart) return
      curStart = s
      // Reparent each pooled wrapper into the slot of its assigned shell.
      for (let k = 0; k < K; k++) {
        const shell = shells[s + k]
        if (!shell) continue
        const slot = shell.querySelector('.portal-slot')
        if (slot && wrappers[k].parentElement !== slot) slot.appendChild(wrappers[k])
      }
      setStart(s)
    }
    update()
    root.addEventListener('scroll', update, { passive: true })
    return () => {
      root.removeEventListener('scroll', update)
    }
  }, [messages, offsets])

  return (
    <div className="app">
      <div className="controls">
        <h1>Direct DOM + pooled portals @ {COUNT.toLocaleString()}</h1>
        <p className="hint">
          Every turn is a real DOM shell with imperative prose (searchable). A
          pool of {pool.length} React <code>createPortal</code> wrappers is
          created once and reparented into the visible shells' slots on scroll —
          so listeners are paid once and the React extras recycle.
        </p>
      </div>
      <div className="log" ref={scrollRef} style={{ padding: 0 }} />
      {pool.map((wrapper, k) => {
        const message = messages[start + k]
        if (!message) return null
        return createPortal(<MessageExtras message={message} />, wrapper, String(k))
      })}
    </div>
  )
}

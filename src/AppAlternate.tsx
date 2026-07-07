import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import {
  defineChatMessageElement,
  getHost,
  getVisibleHostIds,
  observeHostVisibility,
  resetHosts,
  subscribeVisibleHosts,
} from './chatMessageElement'
import './App.css'

/**
 * A stripped-down harness: ONLY the Portal (unmount) strategy at 100k, with no
 * observation tax — no metrics store, no requestAnimationFrame FPS loop, no
 * <Profiler>, no live-tick intervals, no banner. Just imperative
 * <chat-message> shells + content-visibility + React portals into the visible
 * ones. Use this to feel the strategy's true idle cost without the harness's
 * own instrumentation driving frames.
 */

const COUNT = 1000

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

/**
 * The React-portaled part: the interactive / rich extras that fill the slot
 * INSIDE each shell. The surrounding prose (meta + message text) is plain
 * imperative DOM, always present; only these extras are portaled, and only for
 * on-screen shells.
 */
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

/** Portals the interactive extras into the .portal-slot of each visible shell. */
function PortalLayer({ messages }: { messages: Msg[] }) {
  const [visibleIds, setVisibleIds] = useState<number[]>(getVisibleHostIds)
  useEffect(() => {
    setVisibleIds(getVisibleHostIds())
    return subscribeVisibleHosts(() => setVisibleIds(getVisibleHostIds()))
  }, [])
  return (
    <>
      {visibleIds.map((id) => {
        const slot = getHost(id)?.querySelector('.portal-slot')
        const message = messages[id]
        if (!slot || !message) return null
        return createPortal(<MessageExtras message={message} />, slot, String(id))
      })}
    </>
  )
}

/** Build the always-present imperative DOM for a shell (prose around the slot). */
function fillShell(el: HTMLElement, m: Msg): void {
  const body = document.createElement('div')
  body.className = `msg ${m.role}`

  const avatar = document.createElement('div')
  avatar.className = 'msg-avatar'
  avatar.textContent = m.role === 'user' ? '🧑' : '🤖'

  const inner = document.createElement('div')
  inner.className = 'msg-body'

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

  inner.append(meta, prose, slot)
  body.append(avatar, inner)
  el.appendChild(body)
}

export default function AppAlternate() {
  const messages = useMemo(() => makeMessages(COUNT), [])
  const scrollRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    defineChatMessageElement()
    const root = scrollRef.current
    if (!root) return
    resetHosts()
    const frag = document.createDocumentFragment()
    for (const m of messages) {
      const el = document.createElement('chat-message')
      el.setAttribute('data-id', String(m.id))
      el.setAttribute('data-height', String(m.height))
      el.style.minHeight = `${m.height}px`
      fillShell(el, m)
      frag.appendChild(el)
    }
    root.appendChild(frag)
    const stopObserving = observeHostVisibility(root)
    return () => {
      stopObserving()
      root.querySelectorAll('chat-message').forEach((el) => el.remove())
      resetHosts()
    }
  }, [messages])

  return (
    <div className="app">
      <div className="controls">
        <h1>
          Portal (unmount) @ {COUNT.toLocaleString()} — imperative prose +
          portaled extras
        </h1>
        <p className="hint">
          Every shell renders its meta + message text as plain imperative DOM
          (always present, searchable). React portals only the interactive{' '}
          <code>.portal-slot</code> extras into on-screen shells.
        </p>
      </div>
      <div className="log" ref={scrollRef} style={{ padding: 0 }} />
      <PortalLayer messages={messages} />
    </div>
  )
}

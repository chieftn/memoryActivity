import { memo, useEffect, useMemo, useState } from 'react'
import { metrics } from './metrics'

export type Message = {
  id: number
  role: 'user' | 'assistant'
  text: string
  /** Stable reserved row height so hidden rows keep their scroll footprint. */
  height: number
}

/**
 * Simulates the per-render cost of turning raw text into rich chat content
 * (markdown parsing, syntax highlighting, link detection, …). Deliberately
 * synthetic CPU work so commits are measurable.
 */
function expensiveFormat(text: string): string {
  let acc = 0
  const iterations = 4000 + text.length * 50
  for (let i = 0; i < iterations; i++) {
    acc += Math.sin(i) * Math.cos(i * 0.5)
  }
  // Return the text unchanged; acc only exists to prevent dead-code removal.
  return acc > Number.POSITIVE_INFINITY ? '' : text
}

/**
 * A single chat message. While its (optional) <Activity> parent is hidden,
 * React tears down this component's effects — so its "live subscription"
 * interval stops and it drops out of the active-effects gauge, while its
 * state is preserved.
 */
export const ChatMessage = memo(function ChatMessage({
  message,
}: {
  message: Message
}) {
  const formatted = useMemo(() => expensiveFormat(message.text), [message.text])
  const [ticks, setTicks] = useState(0)

  useEffect(() => {
    metrics.effectMounted()
    // A "live" subscription: refreshing timestamps / streaming updates / etc.
    const id = setInterval(() => {
      metrics.ticked()
      // A little work every tick to make many live messages actually cost.
      let acc = 0
      for (let i = 0; i < 2000; i++) acc += Math.sqrt(i)
      if (acc < 0) return
      setTicks((t) => t + 1)
    }, 1500)
    return () => {
      clearInterval(id)
      metrics.effectUnmounted()
    }
  }, [])

  return (
    <div className={`msg ${message.role}`}>
      <div className="msg-avatar">{message.role === 'user' ? '🧑' : '🤖'}</div>
      <div className="msg-body">
        <div className="msg-meta">
          <span className="msg-role">{message.role}</span>
          <span className="msg-id">#{message.id}</span>
          <span className="msg-ticks" title="live-update ticks">
            ⟳ {ticks}
          </span>
        </div>
        <div className="msg-text">{formatted}</div>
        <div className="msg-actions">
          <a className="msg-link" href={`#message-${message.id}`}>
            permalink #{message.id}
          </a>
          <button className="msg-action" type="button">
            reply
          </button>
        </div>
      </div>
    </div>
  )
})

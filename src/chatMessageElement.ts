/**
 * A `<chat-message>` custom element that acts as a portal host AND owns its own
 * visibility. An outer (imperative) owner appends these directly to the DOM;
 * the element uses content-visibility + the native contentvisibilityautostate-
 * change event to decide whether it is on-screen, and publishes that per-host.
 *
 * React portals content into hosts that have ever been on-screen (kept alive so
 * state survives), and each portaled component reads *its own* host's current
 * visibility to drive <Activity mode>. The web component is the authority; the
 * React component consumes the signal.
 */
type HostEntry = {
  el: HTMLElement
  visible: boolean
}

const hosts = new Map<number, HostEntry>()

// Ids that have been on-screen at least once. Portals stay mounted for these
// so component state survives scrolling away (Activity just hides them).
const mounted = new Set<number>()
let mountedIds: number[] = []
const mountedListeners = new Set<() => void>()

// Ids that are currently on-screen. Drives the portal-based unmount view.
const visible = new Set<number>()
let visibleIds: number[] = []
const visibleListenersGlobal = new Set<() => void>()

// Per-host visibility subscriptions (one component subscribes per host id).
const visibleListeners = new Map<number, Set<() => void>>()

function publishMounted(): void {
  mountedIds = Array.from(mounted).sort((a, b) => a - b)
  mountedListeners.forEach((l) => l())
}

function publishVisible(): void {
  visibleIds = Array.from(visible).sort((a, b) => a - b)
  visibleListenersGlobal.forEach((l) => l())
}

function notifyVisible(id: number): void {
  const set = visibleListeners.get(id)
  if (set) set.forEach((cb) => cb())
}

function setHostVisible(id: number, value: boolean): void {
  const entry = hosts.get(id)
  if (!entry || entry.visible === value) return
  entry.visible = value
  if (value) {
    visible.add(id)
    if (!mounted.has(id)) {
      mounted.add(id)
      publishMounted()
    }
  } else {
    visible.delete(id)
  }
  publishVisible()
  notifyVisible(id)
}

// --- Mounted-set store (drives which hosts get a portal) --------------------
export function subscribeMounted(cb: () => void): () => void {
  mountedListeners.add(cb)
  return () => {
    mountedListeners.delete(cb)
  }
}
export function getMountedIds(): number[] {
  return mountedIds
}

// --- Currently-visible store (drives the portal-based unmount view) ---------
export function subscribeVisibleHosts(cb: () => void): () => void {
  visibleListenersGlobal.add(cb)
  return () => {
    visibleListenersGlobal.delete(cb)
  }
}
export function getVisibleHostIds(): number[] {
  return visibleIds
}

// --- Per-host visibility store (drives each portaled component's Activity) --
export function subscribeHostVisible(id: number, cb: () => void): () => void {
  let set = visibleListeners.get(id)
  if (!set) {
    set = new Set()
    visibleListeners.set(id, set)
  }
  set.add(cb)
  return () => {
    set.delete(cb)
    if (set.size === 0) visibleListeners.delete(id)
  }
}
export function getHostVisible(id: number): boolean {
  return hosts.get(id)?.visible ?? false
}

export function getHost(id: number): HTMLElement | undefined {
  return hosts.get(id)?.el
}

/**
 * Attach a SINGLE delegated contentvisibilityautostatechange listener on the
 * scroll container instead of one per host (the event bubbles), plus one seed
 * pass. This keeps listener count O(1) no matter how many hosts exist.
 *
 * `onChange(id, visible)` defaults to updating the visibility store (used by
 * the Activity portal). The unmount variant passes its own callback that
 * imperatively mounts/unmounts a React island — so it takes no store/subscription.
 */
export function observeHostVisibility(
  root: HTMLElement,
  onChange: (id: number, visible: boolean) => void = setHostVisible,
): () => void {
  const listener = (e: Event) => {
    const el = e.target as HTMLElement | null
    if (!el || el.tagName !== 'CHAT-MESSAGE') return
    onChange(
      Number(el.dataset.id),
      !(e as unknown as { skipped: boolean }).skipped,
    )
  }
  root.addEventListener('contentvisibilityautostatechange', listener)

  // The event only fires on change, so seed initial visibility in one pass.
  const raf = requestAnimationFrame(() => {
    const vh = window.innerHeight
    root.querySelectorAll<HTMLElement>('chat-message').forEach((el) => {
      const r = el.getBoundingClientRect()
      onChange(Number(el.dataset.id), r.bottom > -150 && r.top < vh + 150)
    })
  })

  return () => {
    root.removeEventListener('contentvisibilityautostatechange', listener)
    cancelAnimationFrame(raf)
  }
}

export function resetHosts(): void {
  hosts.clear()
  mounted.clear()
  mountedIds = []
  visible.clear()
  visibleIds = []
  mountedListeners.forEach((l) => l())
  visibleListenersGlobal.forEach((l) => l())
}

class ChatMessageElement extends HTMLElement {
  connectedCallback() {
    const id = Number(this.dataset.id)
    const height = this.dataset.height ?? '120'
    this.style.display = 'block'
    this.style.setProperty('content-visibility', 'auto')
    this.style.setProperty('contain-intrinsic-size', `auto ${height}px`)
    // No per-element listener/rAF here — visibility is handled by a single
    // delegated listener installed via observeHostVisibility().
    // Optionally render a native, focusable link owned by the web component
    // itself (used to test tab order vs. the React/overlay content).
    if (this.hasAttribute('data-wc-link')) {
      const link = document.createElement('a')
      link.href = `#wc-${id}`
      link.textContent = `wc permalink #${id}`
      link.className = 'wc-link'
      this.appendChild(link)
    }
    hosts.set(id, { el: this, visible: false })
  }

  disconnectedCallback() {
    const id = Number(this.dataset.id)
    if (!hosts.delete(id)) return
    if (visible.delete(id)) publishVisible()
  }
}

export function defineChatMessageElement(): void {
  if (typeof customElements !== 'undefined' && !customElements.get('chat-message')) {
    customElements.define('chat-message', ChatMessageElement)
  }
}

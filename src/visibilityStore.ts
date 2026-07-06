/**
 * Per-row visibility store. Each row subscribes only to its own id, so a
 * scroll that changes a handful of rows notifies only those rows — the App
 * component never re-renders and there is no O(N) row reconciliation.
 */
const visibility = new Map<number, boolean>()
const listeners = new Map<number, Set<() => void>>()

export function getVisible(id: number): boolean {
  return visibility.get(id) ?? false
}

export function setVisible(id: number, value: boolean): void {
  const current = visibility.get(id) ?? false
  if (current === value) return
  visibility.set(id, value)
  const set = listeners.get(id)
  if (set) set.forEach((cb) => cb())
}

export function subscribeVisible(id: number, cb: () => void): () => void {
  let set = listeners.get(id)
  if (!set) {
    set = new Set()
    listeners.set(id, set)
  }
  set.add(cb)
  return () => {
    set.delete(cb)
    if (set.size === 0) listeners.delete(id)
  }
}

/** Clear all visibility and notify current subscribers so they reset to false. */
export function resetVisibility(): void {
  const ids = Array.from(visibility.keys())
  visibility.clear()
  for (const id of ids) {
    const set = listeners.get(id)
    if (set) set.forEach((cb) => cb())
  }
}

type Listener = () => void
const listeners = new Set<Listener>()

export function onLiveUpdate(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function emitLiveUpdate(): void {
  for (const listener of [...listeners]) {
    try {
      listener()
    } catch {
      // One failing subscriber must not block the others.
    }
  }
}

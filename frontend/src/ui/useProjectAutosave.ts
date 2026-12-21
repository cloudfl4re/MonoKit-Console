import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { hasBridge, ShowAPI } from '../bridge/mygo'
import type { ShowProject } from '../types/monokit'

type SaveState = 'saving' | 'saved' | 'failed'
type Gesture = { pointerId: number; pending?: ShowProject }

const AUTOSAVE_DEBOUNCE_MS = 600

export function useProjectAutosave(onToast: (message: string) => void) {
  const onToastRef = useRef(onToast)
  onToastRef.current = onToast
  const inFlight = useRef<Promise<void> | null>(null)
  const gesture = useRef<Gesture | null>(null)
  const [states, setStates] = useState<Record<string, SaveState>>({})
  const latest = useRef(new Map<string, ShowProject>())
  const ready = useRef(new Map<string, ShowProject>())
  const timers = useRef(new Map<string, number>())
  const cancelled = useRef(new Set<string>())

  const setSaveState = useCallback((id: string, state: SaveState) => {
    setStates((prev) => (prev[id] === state ? prev : { ...prev, [id]: state }))
  }, [])

  const clearTimer = useCallback((id: string) => {
    const t = timers.current.get(id)
    if (t !== undefined) {
      window.clearTimeout(t)
      timers.current.delete(id)
    }
  }, [])

  const drain = useCallback(() => {
    if (inFlight.current || !hasBridge()) return
    const run = async () => {
      try {
        while (ready.current.size > 0) {
          const next = ready.current.entries().next()
          if (next.done) break
          const [id, project] = next.value
          ready.current.delete(id)
          if (cancelled.current.has(id) || latest.current.get(id) !== project) continue
          let state: SaveState
          try {
            await ShowAPI.saveProject(project)
            state = 'saved'
          } catch (err) {
            if (cancelled.current.has(id)) continue
            state = 'failed'
            onToastRef.current(`保存失败：${err instanceof Error ? err.message : String(err)}`)
          }
          if (!cancelled.current.has(id) && latest.current.get(id) === project) {
            latest.current.delete(id)
            setSaveState(id, state)
          }
        }
      } finally {
        inFlight.current = null
        if (ready.current.size > 0) {
          drain()
        }
      }
    }
    inFlight.current = run()
  }, [setSaveState])

  const enqueueNow = useCallback(
    (project: ShowProject) => {
      if (!hasBridge()) return
      const id = project.id
      clearTimer(id)
      cancelled.current.delete(id)
      latest.current.set(id, project)
      ready.current.set(id, project)
      setSaveState(id, 'saving')
      drain()
    },
    [clearTimer, drain, setSaveState],
  )

  const schedule = useCallback(
    (project: ShowProject) => {
      if (!hasBridge()) return
      const id = project.id
      clearTimer(id)
      cancelled.current.delete(id)
      latest.current.set(id, project)
      setSaveState(id, 'saving')
      const timer = window.setTimeout(() => {
        timers.current.delete(id)
        if (cancelled.current.has(id) || latest.current.get(id) !== project) return
        ready.current.set(id, project)
        drain()
      }, AUTOSAVE_DEBOUNCE_MS)
      timers.current.set(id, timer)
    },
    [clearTimer, drain, setSaveState],
  )

  const flushTimers = useCallback(() => {
    if (timers.current.size === 0) return
    const ids = Array.from(timers.current.keys())
    for (const id of ids) {
      clearTimer(id)
      if (cancelled.current.has(id)) continue
      const proj = latest.current.get(id)
      if (proj) ready.current.set(id, proj)
    }
    drain()
  }, [clearTimer, drain])

  const cancel = useCallback(
    (id: string) => {
      cancelled.current.add(id)
      clearTimer(id)
      if (gesture.current?.pending?.id === id) {
        gesture.current.pending = undefined
      }
      latest.current.delete(id)
      ready.current.delete(id)
      setStates((prev) => {
        if (!(id in prev)) return prev
        const next = { ...prev }
        delete next[id]
        return next
      })
      return (inFlight.current ?? Promise.resolve()).catch(() => {})
    },
    [clearTimer],
  )

  const finishGesture = useCallback(
    (event?: PointerEvent) => {
      const current = gesture.current
      if (!current || (event && current.pointerId !== event.pointerId)) return
      gesture.current = null
      if (current.pending) enqueueNow(current.pending)
    },
    [enqueueNow],
  )

  useEffect(() => {
    const flush = () => {
      finishGesture()
      flushTimers()
    }
    window.addEventListener('pointerup', finishGesture, true)
    window.addEventListener('pointercancel', finishGesture, true)
    window.addEventListener('blur', flush)
    return () => {
      window.removeEventListener('pointerup', finishGesture, true)
      window.removeEventListener('pointercancel', finishGesture, true)
      window.removeEventListener('blur', flush)
      flush()
    }
  }, [finishGesture, flushTimers])

  const beginGesture = useCallback(
    (event: ReactPointerEvent) => {
      if (event.target instanceof Element && event.target.closest('input[type="range"], .mk-color-sv, .mk-color-hue')) {
        finishGesture()
        gesture.current = { pointerId: event.pointerId }
      }
    },
    [finishGesture],
  )

  const save = useCallback(
    (project: ShowProject, manual = false) => {
      const current = gesture.current
      if (current && !manual) {
        current.pending = project
        return
      }
      if (current) current.pending = undefined
      if (manual) {
        enqueueNow(project)
      } else {
        schedule(project)
      }
    },
    [enqueueNow, schedule],
  )

  return { save, cancel, beginGesture, states }
}

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { hasBridge, ShowAPI } from '../bridge/mygo'
import type { ShowProject } from '../types/monokit'

type SaveState = 'saving' | 'saved' | 'failed'
type Gesture = { pointerId: number; pending?: ShowProject }

export function useProjectAutosave(onToast: (message: string) => void) {
  const queue = useRef(Promise.resolve())
  const gesture = useRef<Gesture | null>(null)
  const [states, setStates] = useState<Record<string, SaveState>>({})
  const latest = useRef(new Map<string, ShowProject>())
  const cancelled = useRef(new Set<string>())

  const persist = (project: ShowProject) => {
    if (!hasBridge()) return
    const id = project.id
    cancelled.current.delete(id)
    latest.current.set(id, project)
    setStates((prev) => ({ ...prev, [id]: 'saving' }))
    queue.current = queue.current.then(async () => {
      if (cancelled.current.has(id) || latest.current.get(id) !== project) return
      let state: SaveState
      try {
        await ShowAPI.saveProject(project)
        state = 'saved'
      } catch (err) {
        if (cancelled.current.has(id)) return
        state = 'failed'
        onToast(`保存失败：${err instanceof Error ? err.message : String(err)}`)
      }
      if (!cancelled.current.has(id) && latest.current.get(id) === project) {
        latest.current.delete(id)
        setStates((prev) => ({ ...prev, [id]: state }))
      }
    })
  }

  const cancel = (id: string) => {
    cancelled.current.add(id)
    if (gesture.current?.pending?.id === id) {
      gesture.current.pending = undefined
    }
    latest.current.delete(id)
    setStates((prev) => {
      if (!(id in prev)) return prev
      const next = { ...prev }
      delete next[id]
      return next
    })
    return queue.current.catch(() => {})
  }

  const finishGesture = (event?: PointerEvent) => {
    const current = gesture.current
    if (!current || (event && current.pointerId !== event.pointerId)) return
    gesture.current = null
    if (current.pending) persist(current.pending)
  }

  useEffect(() => {
    const flush = () => finishGesture()
    window.addEventListener('pointerup', finishGesture, true)
    window.addEventListener('pointercancel', finishGesture, true)
    window.addEventListener('blur', flush)
    return () => {
      window.removeEventListener('pointerup', finishGesture, true)
      window.removeEventListener('pointercancel', finishGesture, true)
      window.removeEventListener('blur', flush)
      flush()
    }
  }, [])

  const beginGesture = (event: ReactPointerEvent) => {
    if (event.target instanceof Element && event.target.closest('input[type="range"], .mk-color-sv, .mk-color-hue')) {
      finishGesture()
      gesture.current = { pointerId: event.pointerId }
    }
  }

  const save = (project: ShowProject, manual = false) => {
    const current = gesture.current
    if (current && !manual) {
      current.pending = project
      return
    }
    if (current) current.pending = undefined
    persist(project)
  }

  return { save, cancel, beginGesture, states }
}

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Film, PlugZap, Sliders, Upload } from 'lucide-react'
import { COPY } from '../copy/strings'
import {
  AppEvents,
  ConsoleAPI,
  hasBridge,
  McpAPI,
  SceneAPI,
  ShowAPI,
  WindowAPI,
} from '../bridge/mygo'
import { liveFrameBus } from '../engine/liveFrameBus'
import type { CameraPreset, RenderMode } from '../engine/stageRenderer'
import type {
  ConnectionSettings,
  ConnectionStatus,
  ExportedSceneSummary,
  McpSettings,
  McpStatus,
  PlaybackState,
  SceneDocument,
  ShowProject,
  Snapshot,
} from '../types/monokit'
import { ConnectionView } from './ConnectionView'
import { ConsoleWorkspace } from './ConsoleWorkspace'
import { RingToggle } from './RingToggle'
import { ShowWorkspace } from './ShowWorkspace'
import { TopProgressBar, WorkspaceSkeleton, type ProgressBarState } from './TransitionLoader'
import { ViewportPanel } from './ViewportPanel'

type MainTab = 'console' | 'show' | 'connection'
type TabDirection = 'right' | 'left' | 'none'

const TAB_ORDER: MainTab[] = ['console', 'show', 'connection']
const playerNameCollator = new Intl.Collator('en', { sensitivity: 'base' })

function sameList(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function isTextEntryElement(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false
  if (el.isContentEditable || el.tagName === 'TEXTAREA') return true
  if (el.tagName === 'INPUT') {
    const type = ((el as HTMLInputElement).type || 'text').toLowerCase()
    return (
      type === 'text' ||
      type === 'search' ||
      type === 'url' ||
      type === 'email' ||
      type === 'password' ||
      type === 'tel'
    )
  }
  return false
}

function pickDroppedProjectPath(paths: string[]): string | null {
  let jsonFallback: string | null = null
  for (const raw of paths) {
    if (typeof raw !== 'string') continue
    const trimmed = raw.trim()
    if (!trimmed) continue
    const lower = trimmed.toLowerCase()
    if (lower.endsWith('.mkpack')) return trimmed
    if (!jsonFallback && lower.endsWith('.json')) {
      jsonFallback = trimmed
    }
  }
  return jsonFallback
}

export function App() {
  const isStandalonePreview = new URLSearchParams(window.location.search).get('mode') === 'preview'

  const [tab, setTab] = useState<MainTab>('console')
  const [tabDir, setTabDir] = useState<TabDirection>('none')
  const [mountedTabs, setMountedTabs] = useState<Record<MainTab, boolean>>({
    console: true,
    show: false,
    connection: false,
  })
  const [readyTabs, setReadyTabs] = useState<Record<MainTab, boolean>>({
    console: false,
    show: false,
    connection: false,
  })
  const [leavingSkeletonTab, setLeavingSkeletonTab] = useState<MainTab | null>(null)
  const [navProgress, setNavProgress] = useState<ProgressBarState>('idle')
  const [reduceMotion, setReduceMotion] = useState(false)
  const navRef = useRef<HTMLElement | null>(null)
  const tabBtnRefs = useRef<Record<MainTab, HTMLButtonElement | null>>({
    console: null,
    show: null,
    connection: null,
  })
  const [navIndicator, setNavIndicator] = useState({ x: 0, width: 0, ready: false })
  const [settings, setSettings] = useState<ConnectionSettings>({
    wsUrl: 'ws://127.0.0.1:25580/ws',
    token: '',
    udpHost: '',
    udpPort: 0,
    stageId: '',
    dimension: '',
    label: 'MonoKit-Desktop',
    autoConnect: false,
  })
  const [status, setStatus] = useState<ConnectionStatus | null>(null)
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [scenes, setScenes] = useState<ExportedSceneSummary[]>([])
  const [activeSceneName, setActiveSceneName] = useState('')
  const [sceneDoc, setSceneDoc] = useState<SceneDocument | null>(null)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [previewPyroIds, setPreviewPyroIds] = useState<string[]>([])
  const [stageId, setStageId] = useState('')
  const [renderMode, setRenderMode] = useState<RenderMode>('vanilla')
  const [playback, setPlayback] = useState<PlaybackState | null>(null)
  const [cameraSignal, setCameraSignal] = useState<{ preset: CameraPreset; seq: number } | undefined>(
    undefined,
  )
  const [toast, setToast] = useState<{ id: number; msg: string; leaving: boolean } | null>(null)
  const [fileDragOver, setFileDragOver] = useState(false)
  const [importedProjectSignal, setImportedProjectSignal] = useState<{
    project: ShowProject
    seq: number
  } | null>(null)
  const [externalShowSignal, setExternalShowSignal] = useState<{
    project: ShowProject
    activate: boolean
    seq: number
  } | null>(null)
  const [deletedShowSignal, setDeletedShowSignal] = useState<{
    id: string
    seq: number
  } | null>(null)
  const [mcpSettings, setMcpSettings] = useState<McpSettings>({
    enabled: true,
    host: '127.0.0.1',
    port: 25581,
    token: '',
    autoStart: true,
  })
  const [mcpStatus, setMcpStatus] = useState<McpStatus | null>(null)
  const toastTimersRef = useRef<{ fade?: number; clear?: number; seq: number }>({ seq: 0 })
  const progressTimerRef = useRef<number | undefined>(undefined)
  const skelLeaveTimerRef = useRef<number | undefined>(undefined)
  const readyTabsRef = useRef(readyTabs)
  readyTabsRef.current = readyTabs
  const tabRef = useRef<MainTab>(tab)
  tabRef.current = tab
  const fileDragDepthRef = useRef(0)
  const inPageDragRef = useRef(false)
  const importingDropRef = useRef(false)
  const handleDroppedFilesRef = useRef<(paths: string[]) => void>(() => {})

  const startProgress = useCallback(() => {
    if (progressTimerRef.current) {
      window.clearTimeout(progressTimerRef.current)
      progressTimerRef.current = undefined
    }
    setNavProgress('loading')
  }, [])

  const finishProgress = useCallback(() => {
    if (progressTimerRef.current) {
      window.clearTimeout(progressTimerRef.current)
    }
    setNavProgress((cur) => (cur === 'idle' ? 'idle' : 'finishing'))
    progressTimerRef.current = window.setTimeout(() => {
      setNavProgress('idle')
      progressTimerRef.current = undefined
    }, 450)
  }, [])

  const markTabReady = useCallback(
    (target: MainTab) => {
      if (readyTabsRef.current[target]) return
      setReadyTabs((prev) => (prev[target] ? prev : { ...prev, [target]: true }))
      setLeavingSkeletonTab(target)
      if (skelLeaveTimerRef.current) window.clearTimeout(skelLeaveTimerRef.current)
      skelLeaveTimerRef.current = window.setTimeout(() => {
        setLeavingSkeletonTab((cur) => (cur === target ? null : cur))
        skelLeaveTimerRef.current = undefined
      }, 240)
      finishProgress()
    },
    [finishProgress],
  )

  const switchTab = useCallback(
    (next: MainTab) => {
      setTab((cur) => {
        if (cur === next) return cur
        const curIdx = TAB_ORDER.indexOf(cur)
        const nextIdx = TAB_ORDER.indexOf(next)
        setTabDir(nextIdx > curIdx ? 'right' : 'left')
        return next
      })
      setLeavingSkeletonTab(null)
      if (!mountedTabs[next]) {
        startProgress()
      }
    },
    [mountedTabs, startProgress],
  )

  useEffect(() => {
    if (mountedTabs[tab]) return
    let raf1 = 0
    let raf2 = 0
    raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        setMountedTabs((prev) => (prev[tab] ? prev : { ...prev, [tab]: true }))
      })
    })
    return () => {
      cancelAnimationFrame(raf1)
      cancelAnimationFrame(raf2)
    }
  }, [tab, mountedTabs])

  useEffect(() => {
    if (!mountedTabs[tab] || readyTabs[tab]) return
    if (tab === 'connection') {
      const raf = requestAnimationFrame(() => markTabReady('connection'))
      return () => cancelAnimationFrame(raf)
    }
    const fallback = window.setTimeout(() => markTabReady(tab), 1800)
    return () => window.clearTimeout(fallback)
  }, [tab, mountedTabs, readyTabs, markTabReady])

  useEffect(() => {
    return () => {
      if (progressTimerRef.current) window.clearTimeout(progressTimerRef.current)
      if (skelLeaveTimerRef.current) window.clearTimeout(skelLeaveTimerRef.current)
    }
  }, [])

  const dismissToast = useCallback(() => {
    const timers = toastTimersRef.current
    if (timers.fade) window.clearTimeout(timers.fade)
    if (timers.clear) window.clearTimeout(timers.clear)
    setToast((cur) => (cur ? { ...cur, leaving: true } : null))
    timers.clear = window.setTimeout(() => setToast(null), 180)
  }, [])

  const pushToast = useCallback((msg: string) => {
    const timers = toastTimersRef.current
    if (timers.fade) window.clearTimeout(timers.fade)
    if (timers.clear) window.clearTimeout(timers.clear)
    const id = ++timers.seq
    setToast({ id, msg, leaving: false })
    timers.fade = window.setTimeout(() => {
      setToast((cur) => (cur && cur.id === id ? { ...cur, leaving: true } : cur))
    }, 3020)
    timers.clear = window.setTimeout(() => {
      setToast((cur) => (cur && cur.id === id ? null : cur))
    }, 3200)
  }, [])

  useEffect(() => {
    return () => {
      const timers = toastTimersRef.current
      if (timers.fade) window.clearTimeout(timers.fade)
      if (timers.clear) window.clearTimeout(timers.clear)
    }
  }, [])

  const syncNavIndicator = useCallback(() => {
    const btn = tabBtnRefs.current[tab]
    if (!btn) return
    setNavIndicator({ x: btn.offsetLeft, width: btn.offsetWidth, ready: true })
  }, [tab])

  useLayoutEffect(() => {
    if (isStandalonePreview) return
    syncNavIndicator()
  }, [isStandalonePreview, syncNavIndicator])

  useEffect(() => {
    const nav = navRef.current
    if (isStandalonePreview || !nav || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => syncNavIndicator())
    ro.observe(nav)
    return () => ro.disconnect()
  }, [isStandalonePreview, syncNavIndicator])

  const loadSceneByName = useCallback(
    async (name: string) => {
      setActiveSceneName(name)
      if (!name) {
        setSceneDoc(null)
        return
      }
      startProgress()
      try {
        const doc = await SceneAPI.loadScene(name)
        setSceneDoc(doc)
        if (doc.dimension) {
          void ConsoleAPI.updateUdpScope(stageId, doc.dimension)
        }
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '载入场馆失败')
      } finally {
        finishProgress()
      }
    },
    [stageId, pushToast, startProgress, finishProgress],
  )

  const refreshScenes = useCallback(async () => {
    try {
      const list = await SceneAPI.listScenes()
      setScenes(list ?? [])
      if (list && list.length > 0 && !activeSceneName) {
        void loadSceneByName(list[0].name)
      }
    } catch {
      // Ignore offline mode
    }
  }, [activeSceneName, loadSceneByName])

  handleDroppedFilesRef.current = (paths: string[]) => {
    if (isStandalonePreview || importingDropRef.current || !Array.isArray(paths) || paths.length === 0) {
      return
    }
    const targetPath = pickDroppedProjectPath(paths)
    if (!targetPath) {
      pushToast('仅支持 .mkpack 或 .json 文件')
      return
    }
    if (!hasBridge()) {
      pushToast('当前环境不支持导入')
      return
    }
    importingDropRef.current = true
    void ShowAPI.importProjectFile(targetPath)
      .then((imported) => {
        if (!imported) return
        setImportedProjectSignal((prev) => ({ project: imported, seq: (prev?.seq ?? 0) + 1 }))
        switchTab('show')
        pushToast(`已导入演出：${imported.name}`)
      })
      .catch((err) => {
        pushToast(err instanceof Error ? err.message : '导入演出失败')
      })
      .finally(() => {
        importingDropRef.current = false
      })
  }

  useEffect(() => {
    if (isStandalonePreview) return
    const isExternalFileDrag = (e: DragEvent) =>
      !inPageDragRef.current &&
      !!e.dataTransfer &&
      Array.from(e.dataTransfer.types).includes('Files')

    const onDragStart = () => {
      inPageDragRef.current = true
    }
    const onDragEnd = () => {
      inPageDragRef.current = false
      fileDragDepthRef.current = 0
      setFileDragOver(false)
    }
    const onDragEnter = (e: DragEvent) => {
      if (!isExternalFileDrag(e)) return
      fileDragDepthRef.current += 1
      setFileDragOver(true)
    }
    const onDragOver = (e: DragEvent) => {
      if (!isExternalFileDrag(e)) return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
      setFileDragOver(true)
    }
    const onDragLeave = (e: DragEvent) => {
      if (!isExternalFileDrag(e)) return
      fileDragDepthRef.current = Math.max(0, fileDragDepthRef.current - 1)
      if (fileDragDepthRef.current === 0) {
        setFileDragOver(false)
      }
    }
    const onDrop = (e: DragEvent) => {
      fileDragDepthRef.current = 0
      setFileDragOver(false)
      inPageDragRef.current = false
      if (isExternalFileDrag(e)) {
        e.preventDefault()
      }
    }
    const onBlur = () => {
      fileDragDepthRef.current = 0
      setFileDragOver(false)
      inPageDragRef.current = false
    }

    window.addEventListener('dragstart', onDragStart, true)
    window.addEventListener('dragend', onDragEnd, true)
    window.addEventListener('dragenter', onDragEnter)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', onDrop)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('dragstart', onDragStart, true)
      window.removeEventListener('dragend', onDragEnd, true)
      window.removeEventListener('dragenter', onDragEnter)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', onDrop)
      window.removeEventListener('blur', onBlur)
    }
  }, [isStandalonePreview])

  useEffect(() => {
    if (isStandalonePreview) return
    const blockSpaceOutsideShow = (e: KeyboardEvent) => {
      if (tabRef.current === 'show') return
      if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return
      if (e.code !== 'Space' && e.key !== ' ') return
      if (isTextEntryElement(e.target) || isTextEntryElement(document.activeElement)) return
      e.preventDefault()
      e.stopPropagation()
      e.stopImmediatePropagation()
      if (e.type === 'keydown' && document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
        document.activeElement.blur()
      }
    }
    window.addEventListener('keydown', blockSpaceOutsideShow, { capture: true })
    window.addEventListener('keyup', blockSpaceOutsideShow, { capture: true })
    return () => {
      window.removeEventListener('keydown', blockSpaceOutsideShow, { capture: true })
      window.removeEventListener('keyup', blockSpaceOutsideShow, { capture: true })
    }
  }, [isStandalonePreview])

  // Initial load + Event subscriptions
  useEffect(() => {
    if (!hasBridge()) return

    const receiveSnapshot = (snap: Snapshot) => {
      if (!snap?.players?.length) {
        setSnapshot(snap)
        return
      }
      setSnapshot({
        ...snap,
        players: [...snap.players].sort((a, b) => playerNameCollator.compare(a.id, b.id)),
      })
    }

    void ConsoleAPI.getSettings().then(setSettings).catch(() => {})
    void ConsoleAPI.getStatus().then(setStatus).catch(() => {})
    void ConsoleAPI.getSnapshot()
      .then((snap) => {
        if (snap) receiveSnapshot(snap)
      })
      .catch(() => {})
    void ShowAPI.getPlayback().then(setPlayback).catch(() => {})
    void McpAPI.getSettings().then(setMcpSettings).catch(() => {})
    void McpAPI.getStatus().then(setMcpStatus).catch(() => {})
    void refreshScenes()

    if (isStandalonePreview) {
      void WindowAPI.getPreviewSync()
        .then((sync) => {
          if (sync.activeScene) void loadSceneByName(sync.activeScene)
          if (sync.selectedIds) setSelectedIds(sync.selectedIds)
          if (sync.stageId) setStageId(sync.stageId)
          if (sync.renderMode) setRenderMode(sync.renderMode)
        })
        .catch(() => {})
    }

    const offs = [
      AppEvents.onStatus(setStatus),
      AppEvents.onSnapshot(receiveSnapshot),
      AppEvents.onUdpFrame((f) => liveFrameBus.publishUdpFrame(f)),
      AppEvents.onScenesUpdated((list) => setScenes(list ?? [])),
      AppEvents.onSceneNotice((newest) => {
        pushToast(`已自动载入新场馆：${newest}`)
        void loadSceneByName(newest)
      }),
      AppEvents.onShowPlayback((next) => {
        liveFrameBus.publishShowTime(next.timeMs, next.playing)
        setPlayback((prev) =>
          prev &&
          prev.playing === next.playing &&
          prev.liveSync === next.liveSync &&
          prev.compiled === next.compiled &&
          prev.projectId === next.projectId &&
          prev.durationMs === next.durationMs
            ? prev
            : next,
        )
      }),
      AppEvents.onShowFrame((ev) => liveFrameBus.publishShowFrame(ev)),
      AppEvents.onShowError((msg) => {
        if (msg) pushToast(`实机同步错误：${msg}`)
      }),
      AppEvents.onShowProjectUpdated((ev) => {
        if (!ev?.project) return
        setExternalShowSignal((prev) => ({
          project: ev.project,
          activate: Boolean(ev.activate),
          seq: (prev?.seq ?? 0) + 1,
        }))
      }),
      AppEvents.onShowProjectDeleted((id) => {
        if (!id) return
        setDeletedShowSignal((prev) => ({
          id,
          seq: (prev?.seq ?? 0) + 1,
        }))
      }),
      AppEvents.onMcpStatus(setMcpStatus),
      AppEvents.onPreviewSync((sync) => {
        if (isStandalonePreview) {
          if (sync.source === 'preview') return
          if (sync.activeScene) {
            setActiveSceneName((cur) => {
              if (cur !== sync.activeScene) void loadSceneByName(sync.activeScene)
              return sync.activeScene
            })
          }
          if (sync.renderMode) setRenderMode(sync.renderMode)
          if (sync.cameraPreset) {
            setCameraSignal((prev) => ({
              preset: sync.cameraPreset as CameraPreset,
              seq: (prev?.seq ?? 0) + 1,
            }))
          }
        } else {
          if (sync.source !== 'preview') return
        }
        const incoming = sync.selectedIds ?? []
        setSelectedIds((prev) => (sameList(prev, incoming) ? prev : incoming))
        if (sync.stageId !== undefined) setStageId((prev) => (prev === sync.stageId ? prev : sync.stageId))
      }),
      ...(!isStandalonePreview
        ? [
            AppEvents.onFileDrop((ev) => {
              fileDragDepthRef.current = 0
              setFileDragOver(false)
              handleDroppedFilesRef.current(ev?.paths ?? [])
            }),
          ]
        : []),
    ]
    return () => offs.forEach((off) => off())
  }, [isStandalonePreview])

  // Broadcast preview state from main window to detached 3D monitor window
  useEffect(() => {
    if (isStandalonePreview || !hasBridge()) return
    void WindowAPI.syncPreview({
      source: 'main',
      activeScene: activeSceneName,
      selectedIds,
      stageId,
      renderMode,
    })
  }, [isStandalonePreview, activeSceneName, selectedIds, stageId, renderMode])

  useEffect(() => {
    document.documentElement.setAttribute('data-reduce-motion', reduceMotion ? 'true' : 'false')
  }, [reduceMotion])

  useEffect(() => {
    const isMenuPreventKey = (e: KeyboardEvent) =>
      e.key === 'Alt' ||
      e.code === 'AltLeft' ||
      e.code === 'AltRight' ||
      e.key === 'ContextMenu' ||
      (e.key === 'F10' && !e.ctrlKey && !e.metaKey) ||
      (e.altKey && (e.code === 'Space' || e.key === ' '))

    const blockWheelZoom = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) {
        e.preventDefault()
      }
    }
    const blockKeyZoom = (e: KeyboardEvent) => {
      if (isMenuPreventKey(e)) {
        e.preventDefault()
        return
      }
      if (!(e.ctrlKey || e.metaKey)) return
      if (
        e.key === '+' ||
        e.key === '=' ||
        e.key === '-' ||
        e.key === '_' ||
        e.key === '0' ||
        e.code === 'Equal' ||
        e.code === 'Minus' ||
        e.code === 'Digit0' ||
        e.code === 'NumpadAdd' ||
        e.code === 'NumpadSubtract' ||
        e.code === 'Numpad0'
      ) {
        e.preventDefault()
      }
    }
    const blockMenuKeyUp = (e: KeyboardEvent) => {
      if (isMenuPreventKey(e)) {
        e.preventDefault()
      }
    }
    const blockContextMenu = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null
      if (
        t &&
        (isTextEntryElement(t) ||
          (t.tagName === 'INPUT' && ((t as HTMLInputElement).type || '').toLowerCase() === 'number'))
      ) {
        return
      }
      e.preventDefault()
    }
    const blockGesture = (e: Event) => e.preventDefault()
    window.addEventListener('wheel', blockWheelZoom, { passive: false })
    window.addEventListener('keydown', blockKeyZoom, { capture: true })
    window.addEventListener('keyup', blockMenuKeyUp, { capture: true })
    window.addEventListener('contextmenu', blockContextMenu)
    window.addEventListener('gesturestart', blockGesture, { passive: false })
    window.addEventListener('gesturechange', blockGesture, { passive: false })
    return () => {
      window.removeEventListener('wheel', blockWheelZoom)
      window.removeEventListener('keydown', blockKeyZoom, { capture: true })
      window.removeEventListener('keyup', blockMenuKeyUp, { capture: true })
      window.removeEventListener('contextmenu', blockContextMenu)
      window.removeEventListener('gesturestart', blockGesture)
      window.removeEventListener('gesturechange', blockGesture)
    }
  }, [])

  const handleSelectFixtureFrom3D = useCallback(
    (id: string, additive: boolean) => {
      setSelectedIds((prev) => {
        const next = !id
          ? additive
            ? prev
            : []
          : !additive
            ? [id]
            : prev.includes(id)
              ? prev.filter((x) => x !== id)
              : [...prev, id]
        if (isStandalonePreview && hasBridge()) {
          void WindowAPI.syncPreview({
            source: 'preview',
            activeScene: activeSceneName,
            selectedIds: next,
            stageId,
            renderMode,
          })
        }
        return next
      })
    },
    [isStandalonePreview, activeSceneName, stageId, renderMode],
  )

  const handleSelectFixturesFrom3D = useCallback(
    (ids: string[], additive: boolean) => {
      setSelectedIds((prev) => {
        const unique = Array.from(new Set(ids.filter(Boolean)))
        let next: string[]
        if (!additive) {
          next = unique
        } else if (unique.length === 0) {
          next = prev
        } else {
          const prevSet = new Set(prev)
          const allSelected = unique.every((id) => prevSet.has(id))
          if (allSelected) {
            const drop = new Set(unique)
            next = prev.filter((id) => !drop.has(id))
          } else {
            const merged = [...prev]
            for (const id of unique) {
              if (!prevSet.has(id)) {
                prevSet.add(id)
                merged.push(id)
              }
            }
            next = merged
          }
        }
        if (isStandalonePreview && hasBridge()) {
          void WindowAPI.syncPreview({
            source: 'preview',
            activeScene: activeSceneName,
            selectedIds: next,
            stageId,
            renderMode,
          })
        }
        return next
      })
    },
    [isStandalonePreview, activeSceneName, stageId, renderMode],
  )

  if (isStandalonePreview) {
    return (
      <div className="mk-shell">
        <ViewportPanel
          standalone
          useShowBus={!!playback?.playing}
          sceneDoc={sceneDoc}
          scenes={scenes}
          activeSceneName={activeSceneName}
          onSelectScene={loadSceneByName}
          snapshot={snapshot}
          pyroStageId={stageId}
          selectedPyroIds={previewPyroIds}
          onSelectPyro={(id, additive) => setPreviewPyroIds((prev) =>
            !additive ? [id] : prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id])}
          selectedIds={selectedIds}
          onSelectFixture={handleSelectFixtureFrom3D}
          onSelectFixtures={handleSelectFixturesFrom3D}
          renderMode={renderMode}
          onRenderModeChange={setRenderMode}
          status={status}
          cameraPresetSignal={cameraSignal}
        />
      </div>
    )
  }

  const detachPreview = hasBridge() ? () => void WindowAPI.openPreviewWindow() : undefined
  const syncCameraPreset = (cameraPreset: CameraPreset) => {
    if (!hasBridge()) return
    void WindowAPI.syncPreview({
      source: 'main',
      activeScene: activeSceneName,
      selectedIds,
      stageId,
      renderMode,
      cameraPreset,
    })
  }
  const changeStage = (nextStage: string) => {
    setStageId(nextStage)
    if (hasBridge()) void ConsoleAPI.updateUdpScope(nextStage, sceneDoc?.dimension ?? '')
  }

  const wsBadgeClass =
    status?.wsState === 'connected'
      ? 'ok'
      : status?.wsState === 'connecting'
        ? 'warn'
        : status?.wsState === 'error'
          ? 'err'
          : ''
  const wsBadgeText =
    status?.wsState === 'connected'
      ? status.udpState === 'active'
        ? `${COPY.status.udpActive} · ${status.udpRttMs} ms`
        : COPY.status.wsConnected
      : status?.wsState === 'connecting'
        ? COPY.status.wsConnecting
        : status?.wsState === 'error'
          ? COPY.status.wsError
          : COPY.status.wsDisconnected

  const viewAnimClass =
    tabDir === 'right'
      ? 'mk-view-from-right'
      : tabDir === 'left'
        ? 'mk-view-from-left'
        : 'mk-view-enter'

  return (
    <div className="mk-shell">
      <header className="mk-topbar">
        <div className="mk-brand">
          <img src="/monoprism.png" alt="MonoPrism" className="mk-brand-logo" />
          <span>{COPY.appTitle}</span>
        </div>

        <nav ref={navRef} className="mk-nav-tabs">
          {navIndicator.ready && (
            <div
              className="mk-nav-indicator"
              style={{
                width: navIndicator.width,
                transform: `translateX(${navIndicator.x}px)`,
              }}
            />
          )}
          <button
            ref={(el) => {
              tabBtnRefs.current.console = el
            }}
            type="button"
            className={`mk-tab-btn ${tab === 'console' ? 'active' : ''}`}
            aria-current={tab === 'console' ? 'page' : undefined}
            onClick={() => switchTab('console')}
          >
            <Sliders size={15} strokeWidth={1.5} />
            {COPY.nav.console}
          </button>
          <button
            ref={(el) => {
              tabBtnRefs.current.show = el
            }}
            type="button"
            className={`mk-tab-btn ${tab === 'show' ? 'active' : ''}`}
            aria-current={tab === 'show' ? 'page' : undefined}
            onClick={() => switchTab('show')}
          >
            <Film size={15} strokeWidth={1.5} />
            {COPY.nav.show}
          </button>
          <button
            ref={(el) => {
              tabBtnRefs.current.connection = el
            }}
            type="button"
            className={`mk-tab-btn ${tab === 'connection' ? 'active' : ''}`}
            aria-current={tab === 'connection' ? 'page' : undefined}
            onClick={() => switchTab('connection')}
          >
            <PlugZap size={15} strokeWidth={1.5} />
            {COPY.nav.connection}
          </button>
        </nav>

        <div className="mk-topbar-right">
          <RingToggle checked={reduceMotion} onChange={setReduceMotion} label={COPY.nav.reduceMotion} />
          <button
            type="button"
            className={`mk-pill tabular ${wsBadgeClass}`}
            title={status?.wsError || undefined}
            aria-current={tab === 'connection' ? 'page' : undefined}
            onClick={() => switchTab('connection')}
          >
            <span className="mk-dot" />
            {wsBadgeText}
          </button>
        </div>
        <TopProgressBar state={navProgress} />
      </header>

      <main className="mk-main">
        {mountedTabs.console && (
          <div
            className={`mk-tab-pane ${
              tab === 'console'
                ? readyTabs.console
                  ? `is-active ${viewAnimClass}`
                  : 'is-preparing'
                : 'is-hidden'
            }`}
          >
            <ConsoleWorkspace
              active={tab === 'console'}
              onViewportReady={() => markTabReady('console')}
              snapshot={snapshot}
              status={status}
              scenes={scenes}
              sceneDoc={sceneDoc}
              activeSceneName={activeSceneName}
              onSelectScene={loadSceneByName}
              selectedIds={selectedIds}
              onSelectedIdsChange={setSelectedIds}
              onSelectFixtureFrom3D={handleSelectFixtureFrom3D}
              onSelectFixturesFrom3D={handleSelectFixturesFrom3D}
              stageId={stageId}
              onStageIdChange={changeStage}
              renderMode={renderMode}
              onRenderModeChange={setRenderMode}
              onDetachPreview={detachPreview}
              cameraPresetSignal={cameraSignal}
              onCameraPreset={syncCameraPreset}
              onToast={pushToast}
            />
          </div>
        )}

        {mountedTabs.show && (
          <div
            className={`mk-tab-pane ${
              tab === 'show'
                ? readyTabs.show
                  ? `is-active ${viewAnimClass}`
                  : 'is-preparing'
                : 'is-hidden'
            }`}
          >
            <ShowWorkspace
              active={tab === 'show'}
              onViewportReady={() => markTabReady('show')}
              snapshot={snapshot}
              status={status}
              scenes={scenes}
              sceneDoc={sceneDoc}
              activeSceneName={activeSceneName}
              onSelectScene={loadSceneByName}
              selectedIds={selectedIds}
              onSelectedIdsChange={setSelectedIds}
              onSelectFixtureFrom3D={handleSelectFixtureFrom3D}
              onSelectFixturesFrom3D={handleSelectFixturesFrom3D}
              stageId={stageId}
              renderMode={renderMode}
              onRenderModeChange={setRenderMode}
              playback={playback}
              importedProjectSignal={importedProjectSignal}
              externalShowSignal={externalShowSignal}
              deletedShowSignal={deletedShowSignal}
              onDetachPreview={detachPreview}
              cameraPresetSignal={cameraSignal}
              onCameraPreset={syncCameraPreset}
              onToast={pushToast}
            />
          </div>
        )}

        {mountedTabs.connection && (
          <div
            className={`mk-tab-pane ${
              tab === 'connection'
                ? readyTabs.connection
                  ? `is-active ${viewAnimClass}`
                  : 'is-preparing'
                : 'is-hidden'
            }`}
          >
            <ConnectionView
              settings={settings}
              status={status}
              snapshot={snapshot}
              stageId={stageId}
              onStageIdChange={changeStage}
              scenes={scenes}
              activeSceneName={activeSceneName}
              mcpSettings={mcpSettings}
              mcpStatus={mcpStatus}
              onMcpSettingsChange={setMcpSettings}
              onLoadScene={(name) => {
                void loadSceneByName(name)
                switchTab('console')
              }}
              onRefreshScenes={() => void refreshScenes()}
              onToast={pushToast}
            />
          </div>
        )}

        {(!readyTabs[tab] || leavingSkeletonTab === tab) && (
          <WorkspaceSkeleton kind={tab} leaving={leavingSkeletonTab === tab} />
        )}
      </main>

      {fileDragOver && (
        <div className="mk-file-drop-overlay" aria-hidden="true">
          <div className="mk-file-drop-label">
            <Upload size={26} strokeWidth={1.6} />
            <div className="mk-file-drop-title">导入演出</div>
            <div className="mk-file-drop-sub">.mkpack / .json</div>
          </div>
        </div>
      )}

      {toast && (
        <div
          key={toast.id}
          role="status"
          aria-live="polite"
          className={`mk-toast ${toast.leaving ? 'mk-toast-leave' : 'mk-toast-enter'}`}
          onClick={dismissToast}
        >
          <span className="mk-toast-dot" />
          <span style={{ flex: 1 }}>{toast.msg}</span>
          <div key={`bar-${toast.id}`} className="mk-toast-bar" />
        </div>
      )}
    </div>
  )
}

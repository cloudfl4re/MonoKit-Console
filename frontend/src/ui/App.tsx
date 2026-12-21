import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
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
import { sceneMatchesStage } from '../engine/projectStage'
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
  const [scenesLoaded, setScenesLoaded] = useState(() => !hasBridge())
  const [activeSceneName, setActiveSceneName] = useState('')
  const activeSceneNameRef = useRef(activeSceneName)
  activeSceneNameRef.current = activeSceneName
  const [sceneDoc, setSceneDoc] = useState<SceneDocument | null>(null)
  const lastSceneByStageRef = useRef<Map<string, string>>(new Map())
  const sceneLoadSeqRef = useRef(0)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const selectedIdsRef = useRef(selectedIds)
  selectedIdsRef.current = selectedIds
  const [previewPyroIds, setPreviewPyroIds] = useState<string[]>([])
  const [stageId, setStageId] = useState('')
  const [settingsLoaded, setSettingsLoaded] = useState(() => !hasBridge())
  const stageIdRef = useRef(stageId)
  stageIdRef.current = stageId
  const sceneDocRef = useRef(sceneDoc)
  sceneDocRef.current = sceneDoc
  const statusRef = useRef(status)
  statusRef.current = status
  const snapshotRef = useRef(snapshot)
  snapshotRef.current = snapshot
  const autoBoundSessionRef = useRef('')
  const wsSessionRef = useRef('')
  const [renderMode, setRenderMode] = useState<RenderMode>('vanilla')
  const renderModeRef = useRef(renderMode)
  renderModeRef.current = renderMode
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
  const mountedTabsRef = useRef(mountedTabs)
  mountedTabsRef.current = mountedTabs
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

  const applyStatus = useCallback((next: ConnectionStatus) => {
    setStatus((prev) =>
      prev &&
      prev.wsState === next.wsState &&
      prev.wsError === next.wsError &&
      prev.sessionId === next.sessionId &&
      prev.udpState === next.udpState &&
      prev.udpEndpoint === next.udpEndpoint &&
      prev.udpExtended === next.udpExtended &&
      prev.udpRttMs === next.udpRttMs
        ? prev
        : next,
    )
  }, [])

  useEffect(() => {
    if (status?.wsState !== 'connected') {
      liveFrameBus.clearUdp()
      wsSessionRef.current = ''
      return
    }
    const nextSession = status.sessionId || ''
    if (nextSession && wsSessionRef.current && wsSessionRef.current !== nextSession) {
      liveFrameBus.clearUdp()
    }
    wsSessionRef.current = nextSession
  }, [status?.wsState, status?.sessionId])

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
      if (!mountedTabsRef.current[next]) {
        startProgress()
      }
    },
    [startProgress],
  )

  const handleConsoleViewportReady = useCallback(() => markTabReady('console'), [markTabReady])
  const handleShowViewportReady = useCallback(() => markTabReady('show'), [markTabReady])
  const handleOpenConnection = useCallback(() => switchTab('connection'), [switchTab])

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
      const seq = ++sceneLoadSeqRef.current
      setActiveSceneName(name)
      if (!name) {
        setSceneDoc(null)
        return
      }
      startProgress()
      try {
        const doc = await SceneAPI.loadScene(name)
        if (seq !== sceneLoadSeqRef.current) return
        setSceneDoc(doc)
        if (doc.dimension) {
          void ConsoleAPI.updateUdpScope(stageIdRef.current, doc.dimension)
        }
      } catch (err) {
        if (seq !== sceneLoadSeqRef.current) return
        pushToast(err instanceof Error ? err.message : '载入场馆失败')
      } finally {
        finishProgress()
      }
    },
    [pushToast, startProgress, finishProgress],
  )

  const handleSelectScene = useCallback(
    (name: string) => {
      const curStage = stageIdRef.current
      const connectedNow = statusRef.current?.wsState === 'connected'
      if (connectedNow && curStage && name) {
        lastSceneByStageRef.current.set(curStage, name)
      }
      void loadSceneByName(name)
    },
    [loadSceneByName],
  )

  const refreshScenes = useCallback(async () => {
    try {
      const list = (await SceneAPI.listScenes()) ?? []
      setScenes(list)
      setScenesLoaded(true)
      const curStage = stageIdRef.current
      const connectedNow = statusRef.current?.wsState === 'connected'
      const hasBoundStage = Boolean(
        connectedNow && curStage && snapshotRef.current?.stages?.some((s) => s.id === curStage),
      )
      if (hasBoundStage) return
      const curScene = activeSceneNameRef.current
      if (curScene && !list.some((s) => s.name === curScene)) {
        void loadSceneByName(list[0]?.name ?? '')
      } else if (!curScene && list.length > 0) {
        void loadSceneByName(list[0].name)
      }
    } catch {
      setScenesLoaded(true)
    }
  }, [loadSceneByName])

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

    void ConsoleAPI.getSettings()
      .then((loaded) => {
        setSettings(loaded)
        if (!isStandalonePreview && loaded?.stageId) {
          setStageId((cur) => (cur ? cur : loaded.stageId))
        }
        setSettingsLoaded(true)
      })
      .catch(() => {
        setSettingsLoaded(true)
      })
    void ConsoleAPI.getStatus().then(applyStatus).catch(() => {})
    void ConsoleAPI.getSnapshot()
      .then((snap) => {
        if (snap) receiveSnapshot(snap)
      })
      .catch(() => {})
    void ConsoleAPI.getUdpSnapshot()
      .then((udpSnap) => {
        if (udpSnap && udpSnap.updates && Object.keys(udpSnap.updates).length > 0) {
          liveFrameBus.publishUdpFrame(udpSnap)
        }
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
      AppEvents.onStatus(applyStatus),
      AppEvents.onSnapshot(receiveSnapshot),
      AppEvents.onUdpFrame((f) => liveFrameBus.publishUdpFrame(f)),
      AppEvents.onScenesUpdated((list) => {
        setScenes(list ?? [])
        setScenesLoaded(true)
      }),
      AppEvents.onSceneNotice((newest) => {
        void SceneAPI.listScenes()
          .then((list) => {
            const nextList = list ?? []
            setScenes(nextList)
            setScenesLoaded(true)
            const curStage = stageIdRef.current
            const connectedNow = statusRef.current?.wsState === 'connected'
            const hasBoundStage = Boolean(
              connectedNow && curStage && snapshotRef.current?.stages?.some((s) => s.id === curStage),
            )
            const found = nextList.find((s) => s.name === newest)
            if (hasBoundStage && found && !sceneMatchesStage(found, curStage)) {
              pushToast(`检测到其他舞台的新场馆：${newest}（切换到对应舞台后将自动载入）`)
              return
            }
            if (hasBoundStage) {
              lastSceneByStageRef.current.set(curStage, newest)
            }
            pushToast(`已自动载入新场馆：${newest}`)
            void loadSceneByName(newest)
          })
          .catch(() => {
            pushToast(`已自动载入新场馆：${newest}`)
            void loadSceneByName(newest)
          })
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
          if (sync.activeScene !== undefined) {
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

  const changeStage = useCallback((nextStage: string, userInitiated = true) => {
    if (userInitiated && statusRef.current?.sessionId) {
      autoBoundSessionRef.current = statusRef.current.sessionId
    }
    setStageId(nextStage)
    setSettings((prev) => (prev.stageId === nextStage ? prev : { ...prev, stageId: nextStage }))
    if (hasBridge()) void ConsoleAPI.updateUdpScope(nextStage, sceneDocRef.current?.dimension ?? '')
  }, [])

  const wsConnected = status?.wsState === 'connected'
  const wsSessionId = status?.sessionId || ''
  const activeBoundStageId =
    wsConnected && snapshot && stageId && snapshot.stages.some((s) => s.id === stageId) ? stageId : ''

  useEffect(() => {
    if (isStandalonePreview || !settingsLoaded || !wsConnected || !snapshot) return
    const stages = snapshot.stages ?? []
    const validStage = stageId !== '' && stages.some((s) => s.id === stageId)
    if (validStage) {
      if (wsSessionId) autoBoundSessionRef.current = wsSessionId
      return
    }
    if (stageId !== '') {
      const fallback = stages.length === 1 ? stages[0].id : ''
      if (wsSessionId && stages.length > 0) autoBoundSessionRef.current = wsSessionId
      changeStage(fallback, false)
      return
    }
    if (stages.length === 0) return
    if (wsSessionId && autoBoundSessionRef.current === wsSessionId) return
    if (wsSessionId) autoBoundSessionRef.current = wsSessionId
    if (stages.length === 1) {
      changeStage(stages[0].id, false)
    }
  }, [isStandalonePreview, settingsLoaded, wsConnected, wsSessionId, snapshot, stageId, changeStage])

  useEffect(() => {
    if (isStandalonePreview || !activeBoundStageId || !scenesLoaded) return
    const matching = scenes.filter((sc) => sceneMatchesStage(sc, activeBoundStageId))
    if (matching.length === 0) {
      if (activeSceneName !== '' || sceneDocRef.current !== null) {
        void loadSceneByName('')
      }
      return
    }
    if (activeSceneName && matching.some((sc) => sc.name === activeSceneName)) {
      lastSceneByStageRef.current.set(activeBoundStageId, activeSceneName)
      return
    }
    const remembered = lastSceneByStageRef.current.get(activeBoundStageId)
    const nextName =
      remembered && matching.some((sc) => sc.name === remembered)
        ? remembered
        : matching[0].name
    void loadSceneByName(nextName)
  }, [isStandalonePreview, activeBoundStageId, scenes, scenesLoaded, activeSceneName, loadSceneByName])

  const handleLoadSceneFromConnection = useCallback(
    (name: string) => {
      const targetScene = scenes.find((sc) => sc.name === name)
      if (wsConnected && snapshot) {
        const matchedStageId = targetScene?.stageIds?.find((sid) =>
          snapshot.stages.some((st) => st.id === sid),
        )
        if (matchedStageId) {
          lastSceneByStageRef.current.set(matchedStageId, name)
          if (matchedStageId !== stageId) {
            changeStage(matchedStageId)
            const stName = snapshot.stages.find((st) => st.id === matchedStageId)?.name
            pushToast(`已载入场馆并切换到舞台「${stName || matchedStageId}」`)
          } else {
            void loadSceneByName(name)
          }
          switchTab('console')
          return
        }
        if (activeBoundStageId) {
          pushToast('该场馆属于其他服务器或旧舞台，解绑舞台或离线时可载入预览')
          return
        }
      }
      void loadSceneByName(name)
      switchTab('console')
    },
    [scenes, wsConnected, snapshot, stageId, activeBoundStageId, changeStage, loadSceneByName, pushToast, switchTab],
  )

  if (isStandalonePreview) {
    return (
      <div className="mk-shell">
        <ViewportPanel
          standalone
          useShowBus={!!playback?.playing}
          sceneDoc={sceneDoc}
          scenes={scenes}
          boundStageId={activeBoundStageId}
          activeSceneName={activeSceneName}
          onSelectScene={handleSelectScene}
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

  const detachPreview = useMemo(
    () => (hasBridge() ? () => { void WindowAPI.openPreviewWindow() } : undefined),
    [],
  )
  const syncCameraPreset = useCallback((cameraPreset: CameraPreset) => {
    if (!hasBridge()) return
    void WindowAPI.syncPreview({
      source: 'main',
      activeScene: activeSceneNameRef.current,
      selectedIds: selectedIdsRef.current,
      stageId: stageIdRef.current,
      renderMode: renderModeRef.current,
      cameraPreset,
    })
  }, [])
  const handleRefreshScenes = useCallback(() => {
    void refreshScenes()
  }, [refreshScenes])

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
              onViewportReady={handleConsoleViewportReady}
              snapshot={snapshot}
              status={status}
              scenes={scenes}
              sceneDoc={sceneDoc}
              activeSceneName={activeSceneName}
              onSelectScene={handleSelectScene}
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
              onViewportReady={handleShowViewportReady}
              snapshot={snapshot}
              status={status}
              scenes={scenes}
              sceneDoc={sceneDoc}
              activeSceneName={activeSceneName}
              onSelectScene={handleSelectScene}
              selectedIds={selectedIds}
              onSelectedIdsChange={setSelectedIds}
              onSelectFixtureFrom3D={handleSelectFixtureFrom3D}
              onSelectFixturesFrom3D={handleSelectFixturesFrom3D}
              stageId={stageId}
              onStageIdChange={changeStage}
              onOpenConnection={handleOpenConnection}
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
              onLoadScene={handleLoadSceneFromConnection}
              onRefreshScenes={handleRefreshScenes}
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

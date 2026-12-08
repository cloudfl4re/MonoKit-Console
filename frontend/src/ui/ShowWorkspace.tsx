import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Diamond,
  Download,
  FileAudio,
  Flag,
  Link2,
  Lock,
  Magnet,
  MousePointerClick,
  Pause,
  Pencil,
  Play,
  Plus,
  Radio,
  Redo2,
  Save,
  Scissors,
  Square,
  Trash2,
  Undo2,
  Upload,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react'
import { COPY } from '../copy/strings'
import { hasBridge, schemeUrl, ShowAPI } from '../bridge/mygo'
import {
  BEAT_STATUS_LABELS,
  detectAudioBeats,
  resampleBeatsByGear,
  type BeatAnalysisStatus,
} from '../engine/beatDetector'
import { liveFrameBus } from '../engine/liveFrameBus'
import {
  cloneCuePatch,
  collectAnimatedPatchKeys,
  createDefaultDraftPatch,
  cuePatchFromLightingState,
  evaluateClipPatchAt,
  evaluateShowProjectAt,
  evaluateStagingDraft,
  isAutoSummaryLabel,
  KEYFRAME_HIT_TOLERANCE_MS,
  makeBlackoutBaseState,
  mergeKeyframesAtSameFrame,
  mergePatchFields,
  omitPatchKeys,
  patchHasAnyKey,
  patchHasKeys,
  pickPatchKeys,
  sortKeyframes,
  summarizeKeyframeElements,
  summarizePatchLabel,
  type CuePatchKey,
  type ShowFixtureItem,
} from '../engine/showEvaluator'
import type { CameraPreset, RenderMode } from '../engine/stageRenderer'
import type {
  AudioTrackMeta,
  BeatGear,
  ClipKeyframe,
  ConnectionStatus,
  CuePatch,
  ExportedSceneSummary,
  KeyframeEasing,
  PlaybackState,
  SceneDocument,
  ShowProject,
  Snapshot,
  TimelineClip,
  TimelineMarker,
  TimelineTrack,
} from '../types/monokit'
import { ShowStagingPanel, type ElementKeyframeControls } from './ShowStagingPanel'
import { ViewportPanel } from './ViewportPanel'

interface ShowWorkspaceProps {
  active?: boolean
  onViewportReady?: () => void
  snapshot: Snapshot | null
  status: ConnectionStatus | null
  scenes: ExportedSceneSummary[]
  sceneDoc: SceneDocument | null
  activeSceneName: string
  onSelectScene: (name: string) => void
  selectedIds: string[]
  onSelectedIdsChange: (ids: string[]) => void
  onSelectFixtureFrom3D: (id: string, additive: boolean) => void
  stageId: string
  renderMode: RenderMode
  onRenderModeChange: (m: RenderMode) => void
  playback: PlaybackState | null
  importedProjectSignal?: { project: ShowProject; seq: number } | null
  onDetachPreview: () => void
  cameraPresetSignal?: { preset: CameraPreset; seq: number }
  onCameraPreset?: (p: CameraPreset) => void
  onToast: (msg: string) => void
}

interface CachedLaneGeometry {
  id: string
  kind: string
  top: number
  bottom: number
}

interface StagingDragMeta {
  label: string
  durationMs: number
}

type GhostTrackPos = 'none' | 'top' | 'bottom'

interface StagingDragState {
  x: number
  y: number
  targetIds: string[]
  patch: CuePatch
  durationMs: number
  staggerTicks: number
  label: string
  colorTag: string
  hoverTrackId: string | null
  hoverTrackTop: number
  hoverTrackHeight: number
  hoverStartMs: number
  ghostTrack: GhostTrackPos
  appliedGhostTrack: GhostTrackPos
  rafPending: boolean
  snapTargets: number[]
  scrollerRect: DOMRect | null
  bodyOriginY: number
  lanes: CachedLaneGeometry[]
}

interface ProjectHistoryEntry {
  tracks: TimelineTrack[]
  clips: TimelineClip[]
  durationMs: number
  bpm: number
  audio?: AudioTrackMeta
  markers?: TimelineMarker[]
}

interface ClipboardData {
  baseStartMs: number
  items: { trackIndex: number; offsetMs: number; clip: TimelineClip }[]
}

interface ContextMenuState {
  x: number
  y: number
  kind: 'clip' | 'lane' | 'track' | 'waveform' | 'ruler'
  trackId: string
  clipId?: string
  clickMs: number
}

function cloneClip(c: TimelineClip): TimelineClip {
  return {
    ...c,
    targetIds: c.targetIds ? [...c.targetIds] : undefined,
    startPatch: c.startPatch ? cloneCuePatch(c.startPatch) : undefined,
    endPatch: c.endPatch ? cloneCuePatch(c.endPatch) : undefined,
    keyframes: c.keyframes
      ? c.keyframes.map((k) => ({
          ...k,
          patch: k.patch ? cloneCuePatch(k.patch) : undefined,
        }))
      : undefined,
  }
}

function cloneTimeline(p: ShowProject): ProjectHistoryEntry {
  return {
    tracks: p.tracks.map((t) => ({
      ...t,
      targetIds: t.targetIds ? [...t.targetIds] : undefined,
    })),
    clips: p.clips.map(cloneClip),
    durationMs: p.durationMs,
    bpm: p.bpm,
    audio: p.audio
      ? {
          ...p.audio,
          beats: p.audio.beats ? [...p.audio.beats] : undefined,
          rawBeats: p.audio.rawBeats ? [...p.audio.rawBeats] : undefined,
          manualBeats: p.audio.manualBeats ? [...p.audio.manualBeats] : undefined,
        }
      : undefined,
    markers: p.markers ? p.markers.map((m) => ({ ...m })) : undefined,
  }
}

function makeDefaultProject(stageId: string, sceneName: string): ShowProject {
  return {
    format: 'monokit-show-project',
    version: 1,
    id: `show-${Date.now()}`,
    name: `未命名演出 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`,
    stageId,
    sceneName,
    durationMs: 30000,
    bpm: 120,
    stepMs: 50,
    updatedAt: Date.now(),
    baseStates: {},
    tracks: [
      { id: 'trk-fix-1', name: '灯具轨 1', kind: 'fixture', muted: false, targetIds: [] },
      { id: 'trk-scene', name: '舞台快照轨', kind: 'scene', muted: false },
    ],
    clips: [],
  }
}

function formatMs(ms: number): string {
  const safe = Math.max(0, Math.floor(ms))
  const m = Math.floor(safe / 60000)
  const s = Math.floor((safe % 60000) / 1000)
  const frac = Math.floor((safe % 1000) / 10)
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(frac).padStart(2, '0')}`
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

export const ShowWorkspace = memo(function ShowWorkspace({
  active = true,
  onViewportReady,
  snapshot,
  status,
  scenes,
  sceneDoc,
  activeSceneName,
  onSelectScene,
  selectedIds,
  onSelectedIdsChange,
  onSelectFixtureFrom3D,
  stageId,
  renderMode,
  onRenderModeChange,
  playback,
  importedProjectSignal,
  onDetachPreview,
  cameraPresetSignal,
  onCameraPreset,
  onToast,
}: ShowWorkspaceProps) {
  const effectiveStageId = stageId || snapshot?.stages?.[0]?.id || ''

  const [projects, setProjects] = useState<ShowProject[]>([])
  const [project, setProject] = useState<ShowProject>(() =>
    makeDefaultProject(effectiveStageId, activeSceneName),
  )
  const [selectedClipIds, setSelectedClipIds] = useState<string[]>([])
  const [kfEditClipId, setKfEditClipId] = useState<string>('')
  const [activeTrackId, setActiveTrackId] = useState<string>('trk-fix-1')
  const [playheadMs, setPlayheadMs] = useState<number>(() => playback?.timeMs ?? 0)
  const [peaks, setPeaks] = useState<number[]>([])
  const [pxPerSec, setPxPerSec] = useState(48)
  const [snapEnabled, setSnapEnabled] = useState(true)
  const [upperPct, setUpperPct] = useState(54)
  const [leftPct, setLeftPct] = useState(48)
  const [resizingCol, setResizingCol] = useState(false)
  const [resizingRow, setResizingRow] = useState(false)

  const [previewMode, setPreviewMode] = useState<'timeline' | 'staging'>('timeline')
  const [playBusy, setPlayBusy] = useState(false)
  const playBusyRef = useRef(false)
  const [draft, setDraft] = useState<CuePatch>(() => createDefaultDraftPatch())
  const draftRef = useRef<CuePatch>(draft)
  draftRef.current = draft
  const projectRef = useRef<ShowProject>(project)
  projectRef.current = project
  const selectedClipIdsRef = useRef<string[]>(selectedClipIds)
  selectedClipIdsRef.current = selectedClipIds
  const playheadRef = useRef<number>(playheadMs)
  playheadRef.current = playheadMs
  const pxPerSecRef = useRef(pxPerSec)
  pxPerSecRef.current = pxPerSec
  const previewModeRef = useRef(previewMode)
  previewModeRef.current = previewMode
  const playingRef = useRef(!!playback?.playing)
  playingRef.current = !!playback?.playing
  const selectedIdsRef = useRef(selectedIds)
  selectedIdsRef.current = selectedIds

  const [draftDurationMs, setDraftDurationMs] = useState(3000)
  const [draftStaggerTicks, setDraftStaggerTicks] = useState(0)
  const [draftLabel, setDraftLabel] = useState('')
  const draftLabelRef = useRef(draftLabel)
  draftLabelRef.current = draftLabel
  const loadedClipIdRef = useRef<string>('')
  const kfEditClipIdRef = useRef(kfEditClipId)
  kfEditClipIdRef.current = kfEditClipId
  const lastAutoSaveHistoryRef = useRef<{ clipId: string; at: number }>({ clipId: '', at: 0 })
  const autoSyncTimerRef = useRef<number | null>(null)
  const autoSaveTimerRef = useRef<number | null>(null)
  const pendingAutoSaveProjRef = useRef<ShowProject | null>(null)
  const handleSaveRef = useRef<() => void>(() => {})
  const [beatStatus, setBeatStatus] = useState<BeatAnalysisStatus>('idle')
  const [beatPercent, setBeatPercent] = useState(0)
  const [partialBeats, setPartialBeats] = useState<number[] | null>(null)
  const beatAbortRef = useRef<AbortController | null>(null)
  const decodedAudioRef = useRef<{ mediaKey: string; buffer: AudioBuffer } | null>(null)
  const handleBeatAddShortcutRef = useRef<() => void>(() => {})
  const handleMarkerShortcutRef = useRef<(color: 'default' | 'alt') => void>(() => {})
  const handleJumpShortcutRef = useRef<(dir: -1 | 1) => void>(() => {})
  const appliedImportSeqRef = useRef<number>(0)
  const hasExplicitProjectRef = useRef<boolean>(Boolean(importedProjectSignal))
  const toggleElementKeyframeRef = useRef<(clipId: string, keys: readonly CuePatchKey[]) => void>(() => {})
  const [audioMuted, setAudioMuted] = useState(false)
  const audioVolume = project.audio?.volume ?? 1
  const [stagingDragMeta, setStagingDragMeta] = useState<StagingDragMeta | null>(null)
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null)
  const [renamingProject, setRenamingProject] = useState(false)
  const [projectNameDraft, setProjectNameDraft] = useState('')
  const [renamingTrackId, setRenamingTrackId] = useState('')
  const [trackNameDraft, setTrackNameDraft] = useState('')
  const cancelTrackRenameRef = useRef(false)
  const [viewRange, setViewRange] = useState({ startPx: 0, endPx: 2600 })
  const viewRangeRef = useRef(viewRange)
  viewRangeRef.current = viewRange

  const undoStackRef = useRef<ProjectHistoryEntry[]>([])
  const redoStackRef = useRef<ProjectHistoryEntry[]>([])
  const [historyMeta, setHistoryMeta] = useState({ undo: 0, redo: 0 })
  const clipboardRef = useRef<ClipboardData | null>(null)

  const rootRef = useRef<HTMLDivElement | null>(null)
  const upperRef = useRef<HTMLDivElement | null>(null)
  const lowerRef = useRef<HTMLDivElement | null>(null)
  const tracksScrollRef = useRef<HTMLDivElement | null>(null)
  const tracksBodyRef = useRef<HTMLDivElement | null>(null)
  const rulerPlayheadRef = useRef<HTMLDivElement | null>(null)
  const tracksPlayheadRef = useRef<HTMLDivElement | null>(null)
  const wavePlayheadRef = useRef<HTMLDivElement | null>(null)
  const marqueeBoxRef = useRef<HTMLDivElement | null>(null)
  const snapGuideRef = useRef<HTMLDivElement | null>(null)
  const dropPreviewRef = useRef<HTMLDivElement | null>(null)
  const dropPreviewLabelRef = useRef<HTMLSpanElement | null>(null)
  const ghostTrackTopRef = useRef<HTMLDivElement | null>(null)
  const ghostTrackTopLabelRef = useRef<HTMLSpanElement | null>(null)
  const ghostTrackBottomRef = useRef<HTMLDivElement | null>(null)
  const ghostTrackBottomLabelRef = useRef<HTMLSpanElement | null>(null)
  const dragGhostRef = useRef<HTMLDivElement | null>(null)
  const timecodeRef = useRef<HTMLSpanElement | null>(null)
  const scrubberRef = useRef<HTMLInputElement | null>(null)
  const waveCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const durationMsRef = useRef(project.durationMs)
  durationMsRef.current = project.durationMs
  const audioOffsetMsRef = useRef(project.audio?.offsetMs || 0)
  audioOffsetMsRef.current = project.audio?.offsetMs || 0
  const scrubbingRef = useRef<{ mode: 'waveform' | 'timeline'; el: HTMLElement } | null>(null)
  const lastScrubMsRef = useRef(0)
  const snapEnabledRef = useRef(snapEnabled)
  snapEnabledRef.current = snapEnabled
  const handleTogglePlayRef = useRef<() => void>(() => {})
  const stagingDragRef = useRef<StagingDragState | null>(null)
  const activeScrubRafRef = useRef<number | null>(null)
  const lastPointerRef = useRef({ x: 0, y: 0 })
  const autoScrollRafRef = useRef<number | null>(null)
  const autoScrollLastTsRef = useRef(0)
  const pendingZoomScrollRef = useRef<number | null>(null)
  const lastTimecodeTextRef = useRef('')
  const lastTimecodeUpdatePerfRef = useRef(0)
  const lastScrubberValRef = useRef(-1)
  const playClockRef = useRef({ baseMs: 0, syncPerf: 0, playing: false })
  const scrollerWidthRef = useRef(1200)
  const scrollLeftRef = useRef(0)
  const zoomRafRef = useRef<number | null>(null)
  const pendingWheelRef = useRef<{ deltaY: number; clientX: number } | null>(null)

  const dragClipRef = useRef<{
    primaryId: string
    kind: 'scene' | 'patch'
    mode: 'move' | 'resize' | 'resize-left'
    originX: number
    originY: number
    originScrollLeft: number
    originTrackId: string
    items: { id: string; trackId: string; startMs: number; durationMs: number; el: HTMLElement | null }[]
    lastDtMs: number
    lastTargetTrackId: string
    lastStartMs: number
    lastDurationMs: number
    rafPending: boolean
    snapTargets: number[]
    originRowEl: HTMLElement | null
    scrollerRect: DOMRect | null
    bodyOriginY: number
    originLaneTop: number
    lanes: CachedLaneGeometry[]
    canSwitchTrack: boolean
    ghostTrack: GhostTrackPos
    appliedGhostTrack: GhostTrackPos
  } | null>(null)

  const dragKeyframeRef = useRef<{
    clipId: string
    kfId: string
    el: HTMLElement | null
    originX: number
    originScrollLeft: number
    originOffsetMs: number
    durationMs: number
    clipStartMs: number
    lastOffsetMs: number
    moved: boolean
    rafPending: boolean
    snapTargets: number[]
  } | null>(null)

  const marqueeRef = useRef<{
    startClientX: number
    startClientY: number
    startContentX: number
    startContentY: number
    curClientX: number
    curClientY: number
    laneEl: HTMLElement
    additive: boolean
    active: boolean
    rafPending: boolean
    scrollerRect: DOMRect | null
    bodyOriginY: number
    trackRows: Map<string, { top: number; bottom: number }>
    hoveredIds: Set<string>
  } | null>(null)

  const availableFixtures = useMemo<ShowFixtureItem[]>(() => {
    if (snapshot?.fixtures && snapshot.fixtures.length > 0) {
      const list = effectiveStageId
        ? snapshot.fixtures.filter((f) => f.stageId === effectiveStageId)
        : snapshot.fixtures
      return list.map((f) => ({
        id: f.id,
        name: f.name,
        kind: f.kind,
        group: f.group || '',
        stageId: f.stageId || '',
        seq: f.seq,
        x: f.x,
        y: f.y,
        z: f.z,
        state: f.state,
      }))
    }
    if (sceneDoc?.fixtures && sceneDoc.fixtures.length > 0) {
      const seqCounts = new Map<string, number>()
      return sceneDoc.fixtures.map((f) => {
        const key = `${f.stageId || ''}\0${f.kind}`
        const seq = seqCounts.get(key) ?? 0
        seqCounts.set(key, seq + 1)
        return {
          id: f.id,
          name: f.name,
          kind: f.kind,
          group: f.group || '',
          stageId: f.stageId || '',
          seq,
          x: f.worldX,
          y: f.worldY,
          z: f.worldZ,
          state: f.initialState ?? makeBlackoutBaseState(),
        }
      })
    }
    return []
  }, [snapshot?.fixtures, effectiveStageId, sceneDoc?.fixtures])

  const availableFixturesRef = useRef(availableFixtures)
  availableFixturesRef.current = availableFixtures

  const buildSyncProject = (proj: ShowProject): ShowProject => {
    const fixtureKinds: Record<string, string> = {}
    for (const f of availableFixturesRef.current) {
      fixtureKinds[f.id] = f.kind
    }
    return {
      ...proj,
      stageId: effectiveStageId || proj.stageId,
      fixtureKinds,
      baseStates: {},
    }
  }

  const syncProjectLive = (proj: ShowProject) => {
    if (!hasBridge()) return
    void ShowAPI.syncProject(buildSyncProject(proj)).catch(() => {})
  }

  const scheduleAutoSaveProject = (proj: ShowProject) => {
    if (!hasBridge()) return
    if (autoSyncTimerRef.current !== null) {
      window.clearTimeout(autoSyncTimerRef.current)
    }
    autoSyncTimerRef.current = window.setTimeout(() => {
      autoSyncTimerRef.current = null
      void ShowAPI.syncProject(buildSyncProject(proj)).catch(() => {})
    }, 60)
    pendingAutoSaveProjRef.current = proj
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current)
    }
    autoSaveTimerRef.current = window.setTimeout(() => {
      autoSaveTimerRef.current = null
      const latest = pendingAutoSaveProjRef.current
      pendingAutoSaveProjRef.current = null
      if (latest) {
        void ShowAPI.saveProject(buildSyncProject(latest)).catch(() => {})
      }
    }, 350)
  }

  useEffect(() => {
    return () => {
      beatAbortRef.current?.abort()
      beatAbortRef.current = null
      if (autoSyncTimerRef.current !== null) {
        window.clearTimeout(autoSyncTimerRef.current)
        autoSyncTimerRef.current = null
      }
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current)
        autoSaveTimerRef.current = null
      }
      if (pendingAutoSaveProjRef.current && hasBridge()) {
        const pending = pendingAutoSaveProjRef.current
        pendingAutoSaveProjRef.current = null
        void ShowAPI.saveProject(buildSyncProject(pending)).catch(() => {})
      }
    }
  }, [])

  const loadClipIntoStaging = (clip: TimelineClip, sourceProj?: ShowProject) => {
    if (clip.kind !== 'patch') return
    let loadedPatch: CuePatch
    if (clip.keyframes && clip.keyframes.length > 0) {
      const localMs = Math.max(
        0,
        Math.min(clip.durationMs, Math.round((playheadRef.current - clip.startMs) / 10) * 10),
      )
      loadedPatch = evaluateClipPatchAt(clip, localMs)
    } else if (clip.startPatch) {
      loadedPatch = cloneCuePatch(clip.startPatch)
    } else {
      loadedPatch = createDefaultDraftPatch()
    }
    const proj = sourceProj ?? projectRef.current
    const ids =
      clip.targetIds && clip.targetIds.length > 0
        ? clip.targetIds
        : proj.tracks.find((t) => t.id === clip.trackId)?.targetIds ?? []
    draftRef.current = loadedPatch
    setDraft(loadedPatch)
    setDraftDurationMs(Math.max(10, clip.durationMs))
    setDraftStaggerTicks(clip.staggerTicks ?? 0)
    const autoLabel = summarizePatchLabel(loadedPatch, ids.length, targetsHaveMotion(ids))
    const nextDraftLabel =
      clip.label && clip.label !== autoLabel && !isAutoSummaryLabel(clip.label) ? clip.label : ''
    draftLabelRef.current = nextDraftLabel
    setDraftLabel(nextDraftLabel)
    onSelectedIdsChange([...ids])
    loadedClipIdRef.current = clip.id
  }

  const pushHistory = () => {
    undoStackRef.current.push(cloneTimeline(projectRef.current))
    if (undoStackRef.current.length > 60) {
      undoStackRef.current.shift()
    }
    redoStackRef.current.length = 0
    setHistoryMeta({ undo: undoStackRef.current.length, redo: 0 })
  }

  const undo = () => {
    const prevEntry = undoStackRef.current.pop()
    if (!prevEntry) return
    redoStackRef.current.push(cloneTimeline(projectRef.current))
    setHistoryMeta({ undo: undoStackRef.current.length, redo: redoStackRef.current.length })
    const nextProj = {
      ...projectRef.current,
      tracks: prevEntry.tracks,
      clips: prevEntry.clips,
      durationMs: prevEntry.durationMs,
      bpm: prevEntry.bpm,
      audio: prevEntry.audio,
      markers: prevEntry.markers,
    }
    setProject(nextProj)
    setKfEditClipId('')
    const validIds = new Set(nextProj.clips.map((c) => c.id))
    const nextSel = selectedClipIdsRef.current.filter((id) => validIds.has(id))
    if (nextSel.length !== selectedClipIdsRef.current.length) {
      setSelectedClipIds(nextSel)
    }
    if (nextSel.length === 1) {
      const restored = nextProj.clips.find((c) => c.id === nextSel[0])
      if (restored && restored.kind === 'patch') {
        loadClipIntoStaging(restored, nextProj)
      } else {
        loadedClipIdRef.current = ''
      }
    } else {
      loadedClipIdRef.current = ''
    }
    syncProjectLive(nextProj)
    onToast('已撤销')
  }

  const redo = () => {
    const nextEntry = redoStackRef.current.pop()
    if (!nextEntry) return
    undoStackRef.current.push(cloneTimeline(projectRef.current))
    setHistoryMeta({ undo: undoStackRef.current.length, redo: redoStackRef.current.length })
    const nextProj = {
      ...projectRef.current,
      tracks: nextEntry.tracks,
      clips: nextEntry.clips,
      durationMs: nextEntry.durationMs,
      bpm: nextEntry.bpm,
      audio: nextEntry.audio,
      markers: nextEntry.markers,
    }
    setProject(nextProj)
    setKfEditClipId('')
    const validIds = new Set(nextProj.clips.map((c) => c.id))
    const nextSel = selectedClipIdsRef.current.filter((id) => validIds.has(id))
    if (nextSel.length !== selectedClipIdsRef.current.length) {
      setSelectedClipIds(nextSel)
    }
    if (nextSel.length === 1) {
      const restored = nextProj.clips.find((c) => c.id === nextSel[0])
      if (restored && restored.kind === 'patch') {
        loadClipIntoStaging(restored, nextProj)
      } else {
        loadedClipIdRef.current = ''
      }
    } else {
      loadedClipIdRef.current = ''
    }
    syncProjectLive(nextProj)
    onToast('已恢复')
  }

  const refreshProjects = async (autoSelectFirst = false) => {
    try {
      const list = await ShowAPI.listProjects()
      setProjects(list ?? [])
      if (
        autoSelectFirst &&
        !hasExplicitProjectRef.current &&
        list &&
        list.length > 0 &&
        projectRef.current.clips.length === 0
      ) {
        setProject(list[0])
        syncProjectLive(list[0])
      }
    } catch {
      // Ignore offline preview
    }
  }

  useEffect(() => {
    void refreshProjects(!importedProjectSignal)
  }, [])

  // Decode waveform whenever audio mediaKey changes
  useEffect(() => {
    beatAbortRef.current?.abort()
    beatAbortRef.current = null
    setBeatStatus('idle')
    setBeatPercent(0)
    setPartialBeats(null)
    const key = project.audio?.mediaKey
    if (!key) {
      decodedAudioRef.current = null
      setPeaks([])
      return
    }
    const url = hasBridge() ? schemeUrl('showmedia', key) : ''
    if (!url) return

    let cancelled = false
    fetch(url)
      .then((r) => r.arrayBuffer())
      .then((buf) => {
        const ctx = new AudioContext()
        return ctx.decodeAudioData(buf).finally(() => ctx.close())
      })
      .then((audioBuf) => {
        if (cancelled) return
        decodedAudioRef.current = { mediaKey: key, buffer: audioBuf }
        const ch = audioBuf.getChannelData(0)
        const buckets = 260
        const step = Math.max(1, Math.floor(ch.length / buckets))
        const arr: number[] = []
        for (let i = 0; i < buckets; i++) {
          let peak = 0
          const start = i * step
          for (let j = 0; j < step && start + j < ch.length; j += 8) {
            const v = Math.abs(ch[start + j])
            if (v > peak) peak = v
          }
          arr.push(peak)
        }
        setPeaks(arr)
        const durMs = Math.round(audioBuf.duration * 1000)
        setProject((prev) => ({
          ...prev,
          durationMs: Math.max(prev.durationMs, durMs),
          audio: prev.audio ? { ...prev.audio, durationMs: durMs } : prev.audio,
        }))
      })
      .catch(() => setPeaks([]))
    return () => {
      cancelled = true
    }
  }, [project.audio?.mediaKey])

  const beatOffsetMs = project.audio?.offsetMs ?? 0
  const activeBeats = useMemo(() => {
    const src = partialBeats ?? project.audio?.beats ?? []
    if (src.length === 0) return []
    return src.map((t) => Math.max(0, t + beatOffsetMs))
  }, [partialBeats, project.audio?.beats, beatOffsetMs])

  const manualBeatSet = useMemo(() => {
    const set = new Set<number>()
    for (const t of project.audio?.manualBeats ?? []) {
      set.add(Math.max(0, Math.round((t + beatOffsetMs) / 10) * 10))
    }
    return set
  }, [project.audio?.manualBeats, beatOffsetMs])

  const timelineMarkers = project.markers ?? []
  const activeBeatsRef = useRef(activeBeats)
  activeBeatsRef.current = activeBeats
  const timelineMarkersRef = useRef(timelineMarkers)
  timelineMarkersRef.current = timelineMarkers

  // Render waveform canvas
  useEffect(() => {
    const cvs = waveCanvasRef.current
    if (!cvs) return
    const ctx = cvs.getContext('2d')
    if (!ctx) return
    const w = cvs.width
    const h = cvs.height
    ctx.clearRect(0, 0, w, h)
    ctx.fillStyle = '#12141a'
    ctx.fillRect(0, 0, w, h)
    if (peaks.length > 0) {
      const barW = w / peaks.length
      ctx.fillStyle = 'rgba(229, 154, 60, 0.55)'
      for (let i = 0; i < peaks.length; i++) {
        const amp = Math.max(2, peaks[i] * (h - 10))
        ctx.fillRect(i * barW, (h - amp) / 2, Math.max(1, barW - 1), amp)
      }
    }
    const durMs = project.durationMs
    if (durMs > 0) {
      for (const b of activeBeats) {
        const x = (b / durMs) * w
        ctx.fillStyle = manualBeatSet.has(b) ? 'rgba(82, 196, 255, 0.92)' : 'rgba(229, 154, 60, 0.92)'
        ctx.fillRect(x, h - 8, 1.5, 8)
      }
      for (const mk of timelineMarkers) {
        const x = (mk.timeMs / durMs) * w
        ctx.fillStyle = mk.color === 'alt' ? '#d67bff' : '#4cc38a'
        ctx.fillRect(x - 1, 0, 2, 7)
      }
    }
  }, [peaks, project.durationMs, activeBeats, manualBeatSet, timelineMarkers])

  useEffect(() => {
    if (!scrubbingRef.current && playback?.timeMs !== undefined) {
      setPlayheadMs(playback.timeMs)
    }
  }, [playback?.timeMs])

  const syncViewRange = (nextScrollLeft: number, nextClientW?: number, force = false) => {
    scrollLeftRef.current = nextScrollLeft
    if (nextClientW !== undefined && nextClientW > 0) {
      scrollerWidthRef.current = nextClientW
    }
    const laneVisW = Math.max(320, scrollerWidthRef.current - 216)
    const overscan = Math.max(800, Math.round(laneVisW * 1.1))
    const threshold = Math.max(250, Math.round(laneVisW * 0.35))
    const cur = viewRangeRef.current
    const visStart = Math.max(0, nextScrollLeft)
    const visEnd = nextScrollLeft + laneVisW
    if (
      force ||
      (visStart < cur.startPx + threshold && cur.startPx > 0) ||
      visEnd > cur.endPx - threshold
    ) {
      const startPx = Math.max(0, Math.floor((visStart - overscan) / 100) * 100)
      const endPx = Math.ceil((visEnd + overscan) / 100) * 100
      if (startPx !== cur.startPx || endPx !== cur.endPx) {
        const next = { startPx, endPx }
        viewRangeRef.current = next
        setViewRange(next)
      }
    }
  }

  const applyPlayheadDOM = (ms: number, nowPerf?: number, forceMeta = false) => {
    const maxMs = Math.max(10, durationMsRef.current)
    const clamped = Math.max(0, Math.min(maxMs, ms))
    playheadRef.current = clamped
    lastScrubMsRef.current = clamped
    const px = (clamped / 1000) * pxPerSecRef.current
    const pct = maxMs > 0 ? Math.max(0, Math.min(100, (clamped / maxMs) * 100)) : 0
    if (rulerPlayheadRef.current) {
      rulerPlayheadRef.current.style.transform = `translate3d(${px}px, 0, 0)`
    }
    if (tracksPlayheadRef.current) {
      tracksPlayheadRef.current.style.transform = `translate3d(${216 + px}px, 0, 0)`
    }
    if (wavePlayheadRef.current) {
      wavePlayheadRef.current.style.transform = `translate3d(${pct}%, 0, 0)`
    }
    if (forceMeta || nowPerf === undefined || nowPerf - lastTimecodeUpdatePerfRef.current >= 45) {
      lastTimecodeUpdatePerfRef.current = nowPerf ?? performance.now()
      if (timecodeRef.current) {
        const txt = `${formatMs(clamped)} / ${formatMs(maxMs)}`
        if (txt !== lastTimecodeTextRef.current) {
          lastTimecodeTextRef.current = txt
          timecodeRef.current.textContent = txt
        }
      }
      if (scrubberRef.current) {
        const rounded = Math.round(clamped)
        if (rounded !== lastScrubberValRef.current) {
          lastScrubberValRef.current = rounded
          scrubberRef.current.value = String(rounded)
        }
      }
    }
  }

  const scrollPlayheadIntoView = (ms: number, mode: 'center' | 'follow') => {
    const scroller = tracksScrollRef.current
    if (!scroller) return
    const clientW = scrollerWidthRef.current > 0 ? scrollerWidthRef.current : scroller.clientWidth
    const visibleW = Math.max(80, clientW - 216)
    const px = (ms / 1000) * pxPerSecRef.current
    if (mode === 'center') {
      const nextLeft = Math.max(0, px - visibleW * 0.4)
      scroller.scrollLeft = nextLeft
      syncViewRange(nextLeft)
      return
    }
    const curLeft = scrollLeftRef.current
    const rightMargin = Math.min(80, visibleW * 0.15)
    const leftMargin = Math.min(48, visibleW * 0.1)
    if (px > curLeft + visibleW - rightMargin) {
      const nextLeft = Math.max(0, px - visibleW * 0.25)
      scroller.scrollLeft = nextLeft
      syncViewRange(nextLeft)
    } else if (px < curLeft + leftMargin) {
      const nextLeft = Math.max(0, px - leftMargin)
      scroller.scrollLeft = nextLeft
      syncViewRange(nextLeft)
    }
  }

  const zoomTimeline = (nextPxRaw: number, anchorClientX?: number) => {
    const oldPx = pxPerSecRef.current
    const nextPx = Math.max(20, Math.min(400, Math.round(nextPxRaw)))
    if (nextPx === oldPx) return
    const scroller = tracksScrollRef.current
    if (scroller) {
      const sRect = scroller.getBoundingClientRect()
      const laneLeft = sRect.left + 216
      const visibleW = Math.max(80, scroller.clientWidth - 216)
      let nextScroll: number
      if (anchorClientX !== undefined && anchorClientX >= laneLeft && anchorClientX <= sRect.right) {
        const viewX = anchorClientX - laneLeft
        const anchorSec = (scroller.scrollLeft + viewX) / oldPx
        nextScroll = Math.max(0, anchorSec * nextPx - viewX)
      } else {
        const playSec = playheadRef.current / 1000
        const oldPlayViewX = playSec * oldPx - scroller.scrollLeft
        const targetViewX =
          oldPlayViewX >= 0 && oldPlayViewX <= visibleW ? oldPlayViewX : visibleW * 0.4
        nextScroll = Math.max(0, playSec * nextPx - targetViewX)
      }
      pendingZoomScrollRef.current = nextScroll
    }
    pxPerSecRef.current = nextPx
    setPxPerSec(nextPx)
  }

  useLayoutEffect(() => {
    const scroller = tracksScrollRef.current
    if (pendingZoomScrollRef.current !== null && scroller) {
      scroller.scrollLeft = pendingZoomScrollRef.current
      pendingZoomScrollRef.current = null
    }
    if (scroller) {
      syncViewRange(scroller.scrollLeft, scroller.clientWidth, true)
    }
  }, [pxPerSec])

  useLayoutEffect(() => {
    const sd = stagingDragRef.current
    const ghost = dragGhostRef.current
    if (sd && ghost) {
      ghost.style.transform = `translate3d(${sd.x + 12}px, ${sd.y + 12}px, 0)`
    }
  }, [stagingDragMeta])

  useEffect(() => {
    if (!active) return
    const scroller = tracksScrollRef.current
    if (!scroller) return
    const onScroll = () => {
      syncViewRange(scroller.scrollLeft, scroller.clientWidth)
    }
    scroller.addEventListener('scroll', onScroll, { passive: true })
    const ro = new ResizeObserver(() => {
      syncViewRange(scroller.scrollLeft, scroller.clientWidth)
    })
    ro.observe(scroller)
    syncViewRange(scroller.scrollLeft, scroller.clientWidth, true)
    return () => {
      scroller.removeEventListener('scroll', onScroll)
      ro.disconnect()
    }
  }, [active])

  useEffect(() => {
    if (!active) return
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        if (e.deltaY === 0) return
        e.preventDefault()
        const prev = pendingWheelRef.current
        pendingWheelRef.current = {
          deltaY: (prev ? prev.deltaY : 0) + e.deltaY,
          clientX: e.clientX,
        }
        if (zoomRafRef.current === null) {
          zoomRafRef.current = requestAnimationFrame(() => {
            zoomRafRef.current = null
            const pending = pendingWheelRef.current
            pendingWheelRef.current = null
            if (!pending || pending.deltaY === 0) return
            const oldPx = pxPerSecRef.current
            const factor = Math.exp(-pending.deltaY * 0.0016)
            let nextPx = Math.round(oldPx * factor)
            if (nextPx === oldPx) {
              nextPx = oldPx + (pending.deltaY < 0 ? 2 : -2)
            }
            zoomTimeline(nextPx, pending.clientX)
          })
        }
        return
      }
      if (e.altKey) {
        const target = e.target as Element | null
        if (target?.closest('.mk-viewport')) return
        const scroller = tracksScrollRef.current
        if (!scroller) return
        const rawDelta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX
        if (rawDelta === 0) return
        e.preventDefault()
        let deltaPx = rawDelta
        if (e.deltaMode === 1) {
          deltaPx = rawDelta * 32
        } else if (e.deltaMode === 2) {
          deltaPx = rawDelta * scroller.clientWidth * 0.8
        }
        const maxScroll = Math.max(0, scroller.scrollWidth - scroller.clientWidth)
        const nextLeft = Math.max(0, Math.min(maxScroll, scroller.scrollLeft + deltaPx))
        scroller.scrollLeft = nextLeft
        scrollLeftRef.current = scroller.scrollLeft
      }
    }
    window.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      window.removeEventListener('wheel', onWheel)
      if (zoomRafRef.current !== null) {
        cancelAnimationFrame(zoomRafRef.current)
        zoomRafRef.current = null
      }
      pendingWheelRef.current = null
    }
  }, [active])

  const captureLaneGeometry = () => {
    const scroller = tracksScrollRef.current
    const body = tracksBodyRef.current
    if (!scroller) {
      return {
        scrollerRect: null as DOMRect | null,
        bodyOriginY: 24,
        lanes: [] as CachedLaneGeometry[],
      }
    }
    const scrollerRect = scroller.getBoundingClientRect()
    scrollerWidthRef.current = scroller.clientWidth
    scrollLeftRef.current = scroller.scrollLeft
    const bodyOriginY = body
      ? body.getBoundingClientRect().top - scrollerRect.top + scroller.scrollTop
      : 24
    const lanes: CachedLaneGeometry[] = []
    if (body) {
      const laneEls = body.querySelectorAll<HTMLElement>('[data-track-lane-id]')
      for (const lane of laneEls) {
        const row = lane.parentElement
        if (!row) continue
        lanes.push({
          id: lane.dataset.trackLaneId ?? '',
          kind: lane.dataset.trackKind ?? '',
          top: row.offsetTop,
          bottom: row.offsetTop + row.offsetHeight,
        })
      }
    }
    return { scrollerRect, bodyOriginY, lanes }
  }

  const showSnapGuide = (ms: number | null) => {
    const el = snapGuideRef.current
    if (!el) return
    if (ms === null) {
      el.style.display = 'none'
      return
    }
    el.style.display = 'block'
    el.style.transform = `translate3d(${216 + (ms / 1000) * pxPerSecRef.current}px, 0, 0)`
  }

  const collectSnapTargets = (excludeClipIds?: Set<string>, excludeKfKey?: string): number[] => {
    const out: number[] = [playheadRef.current, 0]
    for (const c of projectRef.current.clips) {
      if (!excludeClipIds?.has(c.id)) {
        out.push(c.startMs, c.startMs + Math.max(10, c.durationMs))
      }
      if (c.keyframes) {
        for (const kf of c.keyframes) {
          if (`${c.id}:${kf.id}` !== excludeKfKey) {
            out.push(c.startMs + kf.offsetMs)
          }
        }
      }
    }
    for (const b of activeBeatsRef.current) {
      out.push(b)
    }
    for (const mk of timelineMarkersRef.current) {
      out.push(mk.timeMs)
    }
    return out
  }

  const findSnap = (candidateMs: number, targets: number[]): number | null => {
    if (!snapEnabledRef.current || targets.length === 0) return null
    const tolMs = (8 / Math.max(1, pxPerSecRef.current)) * 1000
    let best: number | null = null
    let bestDiff = tolMs + 1
    for (const t of targets) {
      const diff = Math.abs(t - candidateMs)
      if (diff <= tolMs && diff < bestDiff) {
        best = t
        bestDiff = diff
      }
    }
    return best
  }

  useEffect(() => {
    applyPlayheadDOM(playheadMs, undefined, true)
  }, [playheadMs])

  useLayoutEffect(() => {
    applyPlayheadDOM(playheadRef.current, undefined, true)
  }, [pxPerSec, project.durationMs])

  useEffect(() => {
    if (!active) return
    return liveFrameBus.subscribeShowTime((tMs, isPlaying) => {
      const now = performance.now()
      if (!isPlaying) {
        playClockRef.current = { baseMs: tMs, syncPerf: now, playing: false }
        if (!scrubbingRef.current && !dragKeyframeRef.current) {
          applyPlayheadDOM(tMs, now, true)
        }
        return
      }
      const cur = playClockRef.current
      const predicted = cur.playing ? cur.baseMs + (now - cur.syncPerf) : tMs
      if (!cur.playing || Math.abs(tMs - predicted) > 80) {
        playClockRef.current = { baseMs: tMs, syncPerf: now, playing: true }
        if (!scrubbingRef.current && !dragKeyframeRef.current) {
          applyPlayheadDOM(tMs, now, true)
        }
      } else {
        playClockRef.current = {
          baseMs: predicted + (tMs - predicted) * 0.15,
          syncPerf: now,
          playing: true,
        }
      }
    })
  }, [active])

  useEffect(() => {
    if (!active || !playback?.playing) {
      playClockRef.current.playing = false
      return
    }
    const initMs = Math.max(0, liveFrameBus.getShowSnapshot().timeMs)
    playClockRef.current = {
      baseMs: initMs,
      syncPerf: performance.now(),
      playing: true,
    }
    let rafId = 0
    const step = () => {
      if (!playClockRef.current.playing) return
      const now = performance.now()
      const maxMs = Math.max(10, durationMsRef.current)
      const rawMs = playClockRef.current.baseMs + (now - playClockRef.current.syncPerf)
      const clamped = Math.max(0, Math.min(maxMs, rawMs))
      if (!scrubbingRef.current && !dragKeyframeRef.current) {
        const tMs =
          Math.abs(clamped - playheadRef.current) < 80
            ? Math.max(playheadRef.current, clamped)
            : clamped
        applyPlayheadDOM(tMs, now)
        if (!dragClipRef.current && !marqueeRef.current && !stagingDragRef.current) {
          scrollPlayheadIntoView(tMs, 'follow')
        }
      }
      rafId = requestAnimationFrame(step)
    }
    rafId = requestAnimationFrame(step)
    return () => {
      cancelAnimationFrame(rafId)
    }
  }, [active, playback?.playing])

  useEffect(() => {
    if (!playback?.playing) {
      setPlayheadMs(liveFrameBus.getShowSnapshot().timeMs)
    }
  }, [playback?.playing])

  const seekToMs = (ms: number, immediate = false, scrollMode?: 'center' | 'follow') => {
    const maxMs = Math.max(10, durationMsRef.current)
    const clamped = Math.max(0, Math.min(maxMs, Math.round(ms / 10) * 10))
    if (immediate) {
      playClockRef.current = {
        baseMs: clamped,
        syncPerf: performance.now(),
        playing: playingRef.current,
      }
    }
    applyPlayheadDOM(clamped, undefined, immediate)
    if (scrollMode) {
      scrollPlayheadIntoView(clamped, scrollMode)
    }
    if (immediate) {
      setPlayheadMs(clamped)
      setPreviewMode('timeline')
      const audio = audioRef.current
      if (audio) {
        audio.currentTime = Math.max(0, clamped - audioOffsetMsRef.current) / 1000
      }
      void ShowAPI.seek(clamped)
    } else if (!playingRef.current && previewModeRef.current === 'timeline') {
      const states = evaluateShowProjectAt(projectRef.current, clamped, availableFixturesRef.current)
      liveFrameBus.publishLocalShowPreview(states, clamped, false)
    }
  }

  useEffect(() => {
    const audio = audioRef.current
    if (!audio) return
    audio.volume = audioMuted ? 0 : Math.max(0, Math.min(1, project.audio?.volume ?? 1))
  }, [audioMuted, project.audio?.volume, project.audio?.mediaKey])

  // Keep <audio> element synchronized on play/pause transitions
  useEffect(() => {
    const audio = audioRef.current
    if (!audio || !project.audio?.mediaKey) return
    const targetSec = Math.max(0, playheadRef.current - (project.audio.offsetMs || 0)) / 1000
    if (playback?.playing) {
      if (Math.abs(audio.currentTime - targetSec) > 0.14) {
        audio.currentTime = targetSec
      }
      if (audio.paused) {
        void audio.play().catch(() => {})
      }
    } else {
      if (!audio.paused) {
        audio.pause()
      }
      if (Math.abs(audio.currentTime - targetSec) > 0.08) {
        audio.currentTime = targetSec
      }
    }
  }, [playback?.playing, project.audio?.mediaKey, project.audio?.offsetMs])

  // Global mouse listeners for 60-144 FPS DOM-ref dragging, marquee box select, scrubbing, and split resizers
  useEffect(() => {
    if (!active) return
    const clearHoverStates = () => {
      const root = tracksScrollRef.current
      if (!root) return
      root.querySelectorAll('.multi-hover').forEach((el) => el.classList.remove('multi-hover'))
    }

    const computeMarqueeHits = (
      cur: NonNullable<typeof marqueeRef.current>,
      left: number,
      top: number,
      right: number,
      bottom: number,
    ): Set<string> => {
      const hits = new Set<string>()
      const pps = pxPerSecRef.current
      for (const c of projectRef.current.clips) {
        const row = cur.trackRows.get(c.trackId)
        if (!row) continue
        const clipL = 216 + (c.startMs / 1000) * pps
        const clipR = clipL + Math.max(3, (c.durationMs / 1000) * pps)
        if (!(clipR < left || clipL > right || row.bottom < top || row.top > bottom)) {
          hits.add(c.id)
        }
      }
      return hits
    }

    const hasScrollableDrag = () =>
      Boolean(
        dragClipRef.current ||
          dragKeyframeRef.current ||
          stagingDragRef.current ||
          scrubbingRef.current?.mode === 'timeline' ||
          marqueeRef.current?.active,
      )

    const computeAutoScrollVel = (clientX: number, clientY: number) => {
      const scroller = tracksScrollRef.current
      if (!scroller) return { vx: 0, vy: 0 }
      const sRect = scroller.getBoundingClientRect()
      const laneLeft = sRect.left + 216
      const laneRight = sRect.right
      const laneTop = sRect.top + 24
      const laneBottom = sRect.bottom
      const EDGE_X = 64
      const EDGE_Y = 32
      let vx = 0
      let vy = 0
      if (clientX > laneRight - EDGE_X) {
        const depth = Math.min(1.8, (clientX - (laneRight - EDGE_X)) / EDGE_X)
        vx = 4 + 22 * depth * depth
      } else if (clientX < laneLeft + EDGE_X) {
        const depth = Math.min(1.8, (laneLeft + EDGE_X - clientX) / EDGE_X)
        vx = -(4 + 22 * depth * depth)
      }
      const allowVert = Boolean(
        (dragClipRef.current && dragClipRef.current.mode === 'move') ||
          stagingDragRef.current ||
          marqueeRef.current?.active,
      )
      if (allowVert) {
        if (clientY > laneBottom - EDGE_Y) {
          const depth = Math.min(1.5, (clientY - (laneBottom - EDGE_Y)) / EDGE_Y)
          vy = 3 + 10 * depth
        } else if (clientY < laneTop + EDGE_Y) {
          const depth = Math.min(1.5, (laneTop + EDGE_Y - clientY) / EDGE_Y)
          vy = -(3 + 10 * depth)
        }
      }
      return { vx, vy }
    }

    const stopAutoScroll = () => {
      if (autoScrollRafRef.current !== null) {
        cancelAnimationFrame(autoScrollRafRef.current)
        autoScrollRafRef.current = null
      }
      autoScrollLastTsRef.current = 0
    }

    const setGhostTrackDOM = (pos: GhostTrackPos, kind: 'fixture' | 'scene', prevPos: GhostTrackPos) => {
      const topEl = ghostTrackTopRef.current
      const botEl = ghostTrackBottomRef.current
      if (topEl) {
        topEl.style.display = pos === 'top' ? 'grid' : 'none'
        if (pos === 'top' && ghostTrackTopLabelRef.current) {
          ghostTrackTopLabelRef.current.textContent =
            kind === 'scene' ? '松手新建快照轨（上方）' : '松手新建灯具轨（上方）'
        }
      }
      if (botEl) {
        botEl.style.display = pos === 'bottom' ? 'grid' : 'none'
        if (pos === 'bottom' && ghostTrackBottomLabelRef.current) {
          ghostTrackBottomLabelRef.current.textContent =
            kind === 'scene' ? '松手新建快照轨（下方）' : '松手新建灯具轨（下方）'
        }
      }
      const scroller = tracksScrollRef.current
      if (scroller) {
        if (pos === 'bottom' && prevPos !== 'bottom') {
          const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
          if (scroller.scrollTop < maxTop) {
            scroller.scrollTop = maxTop
          }
        } else if (pos === 'top' && prevPos !== 'top') {
          scroller.scrollTop = 0
        }
      }
    }

    const updatePointer = (clientX: number, clientY: number) => {
      if (resizingRow && rootRef.current) {
        const rect = rootRef.current.getBoundingClientRect()
        const pct = ((clientY - rect.top - 42) / Math.max(200, rect.height - 42)) * 100
        setUpperPct(Math.max(30, Math.min(72, pct)))
      }
      if (resizingCol && upperRef.current) {
        const rect = upperRef.current.getBoundingClientRect()
        const pct = ((clientX - rect.left) / Math.max(320, rect.width)) * 100
        setLeftPct(Math.max(32, Math.min(68, pct)))
      }

      const scrub = scrubbingRef.current
      if (scrub) {
        const rect = scrub.el.getBoundingClientRect()
        let nextMs = 0
        if (scrub.mode === 'waveform') {
          const ratio = rect.width > 0 ? Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) : 0
          nextMs = ratio * durationMsRef.current
        } else {
          nextMs = ((clientX - rect.left) / pxPerSecRef.current) * 1000
        }
        const maxMs = Math.max(10, durationMsRef.current)
        const clamped = Math.max(0, Math.min(maxMs, Math.round(nextMs / 10) * 10))
        applyPlayheadDOM(clamped)
        if (scrub.mode === 'waveform') {
          scrollPlayheadIntoView(clamped, 'center')
        }
        if (activeScrubRafRef.current === null) {
          activeScrubRafRef.current = requestAnimationFrame(() => {
            activeScrubRafRef.current = null
            if (!playingRef.current) {
              const states = evaluateShowProjectAt(
                projectRef.current,
                lastScrubMsRef.current,
                availableFixturesRef.current,
              )
              liveFrameBus.publishLocalShowPreview(states, lastScrubMsRef.current, false)
            }
          })
        }
      }

      const m = marqueeRef.current
      if (m) {
        m.curClientX = clientX
        m.curClientY = clientY
        if (!m.active && Math.hypot(m.curClientX - m.startClientX, m.curClientY - m.startClientY) > 4) {
          m.active = true
        }
        if (m.active && !m.rafPending) {
          m.rafPending = true
          requestAnimationFrame(() => {
            m.rafPending = false
            const cur = marqueeRef.current
            const box = marqueeBoxRef.current
            const scroller = tracksScrollRef.current
            if (!cur || !box || !scroller) return
            const sRect = cur.scrollerRect ?? scroller.getBoundingClientRect()
            const curContentX = cur.curClientX - sRect.left + scroller.scrollLeft
            const curContentY = cur.curClientY - sRect.top + scroller.scrollTop
            const left = Math.min(cur.startContentX, curContentX)
            const top = Math.min(cur.startContentY, curContentY)
            const right = Math.max(cur.startContentX, curContentX)
            const bottom = Math.max(cur.startContentY, curContentY)
            box.style.display = 'block'
            box.style.transform = `translate3d(${left}px, ${top}px, 0)`
            box.style.width = `${Math.max(2, right - left)}px`
            box.style.height = `${Math.max(2, bottom - top)}px`
            const nextHovered = computeMarqueeHits(cur, left, top, right, bottom)
            for (const prevId of cur.hoveredIds) {
              if (!nextHovered.has(prevId)) {
                scroller.querySelector<HTMLElement>(`[data-clip-id="${prevId}"]`)?.classList.remove('multi-hover')
              }
            }
            for (const nextId of nextHovered) {
              if (!cur.hoveredIds.has(nextId)) {
                scroller.querySelector<HTMLElement>(`[data-clip-id="${nextId}"]`)?.classList.add('multi-hover')
              }
            }
            cur.hoveredIds = nextHovered
          })
        }
      }

      const sd = stagingDragRef.current
      if (sd) {
        sd.x = clientX
        sd.y = clientY
        const scroller = tracksScrollRef.current
        const sRect = sd.scrollerRect ?? scroller?.getBoundingClientRect() ?? null
        const sLeft = scroller ? scroller.scrollLeft : 0
        const sTop = scroller ? scroller.scrollTop : 0
        let hoverTrackId: string | null = null
        let hoverTrackTop = 0
        let hoverTrackHeight = 50
        let hoverStartMs = sd.hoverStartMs
        let nextGhost: GhostTrackPos = 'none'
        let guideMs: number | null = null

        if (
          sRect &&
          clientX >= sRect.left + 216 &&
          clientX <= sRect.right &&
          clientY >= sRect.top &&
          clientY <= sRect.bottom + 40
        ) {
          const laneOffsetX = clientX - (sRect.left + 216) + sLeft
          const rawStart = Math.max(0, Math.round(((laneOffsetX / pxPerSecRef.current) * 1000) / 10) * 10)
          const snapS = findSnap(rawStart, sd.snapTargets)
          const snapE = findSnap(rawStart + sd.durationMs, sd.snapTargets)
          let snappedStart = rawStart
          let candGuide: number | null = null
          if (
            snapS !== null &&
            (snapE === null || Math.abs(snapS - rawStart) <= Math.abs(snapE - (rawStart + sd.durationMs)))
          ) {
            snappedStart = snapS
            candGuide = snapS
          } else if (snapE !== null) {
            snappedStart = Math.max(0, snapE - sd.durationMs)
            candGuide = snapE
          }

          const bodyY = clientY - sRect.top + sTop - sd.bodyOriginY
          const firstTop = sd.lanes.length > 0 ? sd.lanes[0].top : 0
          const lastBottom = sd.lanes.length > 0 ? sd.lanes[sd.lanes.length - 1].bottom : 0
          const ghostH = ghostTrackTopRef.current?.offsetHeight || 52

          if (sd.lanes.length === 0) {
            nextGhost = 'bottom'
            hoverStartMs = snappedStart
            guideMs = candGuide
          } else {
            if (sd.ghostTrack === 'top') {
              if (bodyY < firstTop + ghostH - 4) {
                nextGhost = 'top'
              }
            } else if (sd.ghostTrack === 'bottom') {
              if (bodyY >= lastBottom - 4) {
                nextGhost = 'bottom'
              }
            } else {
              if (bodyY < firstTop - 4) {
                nextGhost = 'top'
              } else if (bodyY > lastBottom + 4) {
                nextGhost = 'bottom'
              }
            }

            if (nextGhost !== 'none') {
              hoverStartMs = snappedStart
              guideMs = candGuide
            } else {
              const lookupY = sd.ghostTrack === 'top' ? bodyY - ghostH : bodyY
              for (const lane of sd.lanes) {
                if (lookupY >= lane.top && lookupY <= lane.bottom) {
                  if (lane.kind !== 'scene') {
                    hoverTrackId = lane.id
                    hoverTrackTop = lane.top
                    hoverTrackHeight = lane.bottom - lane.top
                    hoverStartMs = snappedStart
                    guideMs = candGuide
                  }
                  break
                }
              }
            }
          }
        }
        sd.hoverTrackId = hoverTrackId
        sd.hoverTrackTop = hoverTrackTop
        sd.hoverTrackHeight = hoverTrackHeight
        sd.hoverStartMs = hoverStartMs
        sd.ghostTrack = nextGhost
        showSnapGuide(guideMs)
        if (!sd.rafPending) {
          sd.rafPending = true
          requestAnimationFrame(() => {
            const cur = stagingDragRef.current
            if (!cur) return
            cur.rafPending = false
            if (cur.ghostTrack !== cur.appliedGhostTrack) {
              setGhostTrackDOM(cur.ghostTrack, 'fixture', cur.appliedGhostTrack)
              cur.appliedGhostTrack = cur.ghostTrack
            }
            if (dragGhostRef.current) {
              dragGhostRef.current.style.transform = `translate3d(${cur.x + 12}px, ${cur.y + 12}px, 0)`
            }
            const preview = dropPreviewRef.current
            if (preview) {
              if (cur.hoverTrackId || cur.ghostTrack !== 'none') {
                const px = 216 + (cur.hoverStartMs / 1000) * pxPerSecRef.current
                let py = cur.hoverTrackTop + 6
                let h = Math.max(18, cur.hoverTrackHeight - 12)
                if (cur.ghostTrack === 'top') {
                  const gh = ghostTrackTopRef.current?.offsetHeight || 52
                  py = 6
                  h = Math.max(18, gh - 12)
                } else if (cur.ghostTrack === 'bottom') {
                  const gh = ghostTrackBottomRef.current?.offsetHeight || 52
                  const lb = cur.lanes.length > 0 ? cur.lanes[cur.lanes.length - 1].bottom : 0
                  py = lb + 6
                  h = Math.max(18, gh - 12)
                }
                const w = Math.max(3, (cur.durationMs / 1000) * pxPerSecRef.current)
                preview.style.display = 'flex'
                preview.style.transform = `translate3d(${px}px, ${py}px, 0)`
                preview.style.width = `${w}px`
                preview.style.height = `${h}px`
                if (dropPreviewLabelRef.current && dropPreviewLabelRef.current.textContent !== cur.label) {
                  dropPreviewLabelRef.current.textContent = cur.label
                }
              } else {
                preview.style.display = 'none'
              }
            }
          })
        }
      }

      const d = dragClipRef.current
      if (d) {
        const scrollDeltaX = (tracksScrollRef.current?.scrollLeft ?? 0) - d.originScrollLeft
        const dx = clientX - d.originX + scrollDeltaX
        const rawDtMs = Math.round(((dx / pxPerSecRef.current) * 1000) / 10) * 10
        if (d.mode === 'move') {
          const minStart = Math.min(...d.items.map((it) => it.startMs))
          let clampedDt = Math.max(-minStart, rawDtMs)
          const p0 = d.items[0]
          const candStart = p0.startMs + clampedDt
          const candEnd = candStart + p0.durationMs
          const snapS = findSnap(candStart, d.snapTargets)
          const snapE = findSnap(candEnd, d.snapTargets)
          let snappedGuide: number | null = null
          if (
            snapS !== null &&
            (snapE === null || Math.abs(snapS - candStart) <= Math.abs(snapE - candEnd))
          ) {
            const dtS = snapS - p0.startMs
            if (dtS >= -minStart) {
              clampedDt = dtS
              snappedGuide = snapS
            }
          } else if (snapE !== null) {
            const dtE = snapE - (p0.startMs + p0.durationMs)
            if (dtE >= -minStart) {
              clampedDt = dtE
              snappedGuide = snapE
            }
          }
          showSnapGuide(snappedGuide)
          d.lastDtMs = clampedDt
          let targetTrackId = d.originTrackId
          let nextGhost: GhostTrackPos = 'none'
          if (d.canSwitchTrack && d.scrollerRect) {
            const sTop = tracksScrollRef.current?.scrollTop ?? 0
            const bodyY = clientY - d.scrollerRect.top + sTop - d.bodyOriginY
            const firstTop = d.lanes.length > 0 ? d.lanes[0].top : 0
            const lastBottom = d.lanes.length > 0 ? d.lanes[d.lanes.length - 1].bottom : 0
            const ghostH = ghostTrackTopRef.current?.offsetHeight || 52

            if (d.ghostTrack === 'top') {
              if (bodyY < firstTop + ghostH - 4) {
                nextGhost = 'top'
              }
            } else if (d.ghostTrack === 'bottom') {
              if (bodyY >= lastBottom - 4) {
                nextGhost = 'bottom'
              }
            } else {
              if (bodyY < firstTop - 4) {
                nextGhost = 'top'
              } else if (bodyY > lastBottom + 4) {
                nextGhost = 'bottom'
              }
            }

            if (nextGhost === 'none') {
              const lookupY = d.ghostTrack === 'top' ? bodyY - ghostH : bodyY
              for (const lane of d.lanes) {
                if (lookupY >= lane.top && lookupY <= lane.bottom) {
                  if (
                    (d.kind === 'scene' && lane.kind === 'scene') ||
                    (d.kind === 'patch' && lane.kind === 'fixture')
                  ) {
                    targetTrackId = lane.id || d.originTrackId
                  }
                  break
                }
              }
            }
          }
          d.lastTargetTrackId = targetTrackId
          d.ghostTrack = nextGhost
          if (!d.rafPending) {
            d.rafPending = true
            requestAnimationFrame(() => {
              const cur = dragClipRef.current
              if (!cur) return
              cur.rafPending = false
              if (cur.ghostTrack !== cur.appliedGhostTrack) {
                setGhostTrackDOM(
                  cur.ghostTrack,
                  cur.kind === 'scene' ? 'scene' : 'fixture',
                  cur.appliedGhostTrack,
                )
                cur.appliedGhostTrack = cur.ghostTrack
              }
              const tx = (cur.lastDtMs / 1000) * pxPerSecRef.current
              let dy = 0
              if (cur.canSwitchTrack) {
                if (cur.ghostTrack === 'top') {
                  const gh = ghostTrackTopRef.current?.offsetHeight || 52
                  dy = -(cur.originLaneTop + gh)
                } else if (cur.ghostTrack === 'bottom') {
                  const lb = cur.lanes.length > 0 ? cur.lanes[cur.lanes.length - 1].bottom : 0
                  dy = lb - cur.originLaneTop
                } else if (cur.lastTargetTrackId !== cur.originTrackId) {
                  const tgtLane = cur.lanes.find((l) => l.id === cur.lastTargetTrackId)
                  if (tgtLane) {
                    dy = tgtLane.top - cur.originLaneTop
                  }
                }
              }
              for (const it of cur.items) {
                if (it.el) {
                  it.el.classList.add('is-dragging')
                  it.el.style.transform = `translate3d(${tx}px, ${dy}px, 0)`
                }
              }
            })
          }
        } else if (d.mode === 'resize') {
          const rawEnd = d.items[0].startMs + Math.max(10, d.items[0].durationMs + rawDtMs)
          const snapE = findSnap(rawEnd, d.snapTargets)
          const snappedEnd = snapE !== null && snapE >= d.items[0].startMs + 10 ? snapE : rawEnd
          showSnapGuide(snapE !== null && snapE >= d.items[0].startMs + 10 ? snapE : null)
          const nextDur = Math.max(10, snappedEnd - d.items[0].startMs)
          d.lastDurationMs = nextDur
          if (!d.rafPending) {
            d.rafPending = true
            requestAnimationFrame(() => {
              const cur = dragClipRef.current
              if (!cur) return
              cur.rafPending = false
              const el = cur.items[0]?.el
              if (el) {
                const w = Math.max(3, (cur.lastDurationMs / 1000) * pxPerSecRef.current)
                el.style.width = `${w}px`
                el.classList.toggle('compact', w < 28)
                el.classList.toggle('micro', w < 12)
              }
            })
          }
        } else {
          const origStart = d.items[0].startMs
          const origEnd = origStart + d.items[0].durationMs
          const maxStart = Math.max(0, origEnd - 10)
          const rawStart = Math.max(0, Math.min(maxStart, origStart + rawDtMs))
          const snapS = findSnap(rawStart, d.snapTargets)
          const validSnapS = snapS !== null && snapS >= 0 && snapS <= maxStart ? snapS : null
          const snappedStart = validSnapS !== null ? validSnapS : rawStart
          showSnapGuide(validSnapS)
          d.lastStartMs = snappedStart
          d.lastDurationMs = Math.max(10, origEnd - snappedStart)
          if (!d.rafPending) {
            d.rafPending = true
            requestAnimationFrame(() => {
              const cur = dragClipRef.current
              if (!cur) return
              cur.rafPending = false
              const el = cur.items[0]?.el
              if (el) {
                const l = (cur.lastStartMs / 1000) * pxPerSecRef.current
                const w = Math.max(3, (cur.lastDurationMs / 1000) * pxPerSecRef.current)
                el.style.left = `${l}px`
                el.style.width = `${w}px`
                el.classList.toggle('compact', w < 28)
                el.classList.toggle('micro', w < 12)
              }
            })
          }
        }
      }

      const dkf = dragKeyframeRef.current
      if (dkf) {
        const scrollDeltaX = (tracksScrollRef.current?.scrollLeft ?? 0) - dkf.originScrollLeft
        const dx = clientX - dkf.originX + scrollDeltaX
        if (Math.abs(dx) > 3) dkf.moved = true
        if (dkf.moved) {
          const dtMs = Math.round(((dx / pxPerSecRef.current) * 1000) / 10) * 10
          const rawOffset = Math.max(0, Math.min(dkf.durationMs, dkf.originOffsetMs + dtMs))
          const rawAbs = dkf.clipStartMs + rawOffset
          const snappedAbs = findSnap(rawAbs, dkf.snapTargets)
          let nextOffset = rawOffset
          if (
            snappedAbs !== null &&
            snappedAbs >= dkf.clipStartMs &&
            snappedAbs <= dkf.clipStartMs + dkf.durationMs
          ) {
            nextOffset = snappedAbs - dkf.clipStartMs
            showSnapGuide(snappedAbs)
          } else {
            showSnapGuide(null)
          }
          dkf.lastOffsetMs = nextOffset
          if (!dkf.rafPending) {
            dkf.rafPending = true
            requestAnimationFrame(() => {
              const cur = dragKeyframeRef.current
              if (!cur) return
              cur.rafPending = false
              const pct = cur.durationMs > 0 ? Math.max(0, Math.min(100, (cur.lastOffsetMs / cur.durationMs) * 100)) : 0
              if (cur.el) {
                cur.el.style.left = `${pct}%`
              }
              applyPlayheadDOM(cur.clipStartMs + cur.lastOffsetMs)
              if (!playingRef.current) {
                const updatedProj: ShowProject = {
                  ...projectRef.current,
                  clips: projectRef.current.clips.map((c) =>
                    c.id === cur.clipId && c.keyframes
                      ? {
                          ...c,
                          keyframes: sortKeyframes(
                            c.keyframes.map((k) =>
                              k.id === cur.kfId ? { ...k, offsetMs: cur.lastOffsetMs } : k,
                            ),
                          ),
                        }
                      : c,
                  ),
                }
                const states = evaluateShowProjectAt(
                  updatedProj,
                  cur.clipStartMs + cur.lastOffsetMs,
                  availableFixturesRef.current,
                )
                liveFrameBus.publishLocalShowPreview(states, cur.clipStartMs + cur.lastOffsetMs, false)
              }
            })
          }
        }
      }
    }

    const stepAutoScroll = (ts: number) => {
      const scroller = tracksScrollRef.current
      if (!hasScrollableDrag() || !scroller) {
        stopAutoScroll()
        return
      }
      const dtScale = autoScrollLastTsRef.current
        ? Math.min(3, Math.max(0.25, (ts - autoScrollLastTsRef.current) / 16.67))
        : 1
      autoScrollLastTsRef.current = ts
      const { vx, vy } = computeAutoScrollVel(lastPointerRef.current.x, lastPointerRef.current.y)
      if (vx === 0 && vy === 0) {
        stopAutoScroll()
        return
      }
      const prevLeft = scroller.scrollLeft
      const prevTop = scroller.scrollTop
      if (vx !== 0) scroller.scrollLeft += vx * dtScale
      if (vy !== 0) scroller.scrollTop += vy * dtScale
      if (scroller.scrollLeft !== prevLeft || scroller.scrollTop !== prevTop) {
        updatePointer(lastPointerRef.current.x, lastPointerRef.current.y)
      }
      autoScrollRafRef.current = requestAnimationFrame(stepAutoScroll)
    }

    const ensureAutoScroll = () => {
      if (autoScrollRafRef.current !== null || !hasScrollableDrag()) return
      const { vx, vy } = computeAutoScrollVel(lastPointerRef.current.x, lastPointerRef.current.y)
      if (vx === 0 && vy === 0) return
      autoScrollLastTsRef.current = 0
      autoScrollRafRef.current = requestAnimationFrame(stepAutoScroll)
    }

    const onMove = (e: MouseEvent) => {
      lastPointerRef.current = { x: e.clientX, y: e.clientY }
      updatePointer(e.clientX, e.clientY)
      ensureAutoScroll()
    }

    const onUp = (e: MouseEvent) => {
      stopAutoScroll()
      setResizingCol(false)
      setResizingRow(false)
      showSnapGuide(null)

      const d = dragClipRef.current
      if (d) {
        dragClipRef.current = null
        setGhostTrackDOM('none', 'fixture', d.appliedGhostTrack)
        d.originRowEl?.classList.remove('has-dragging-clip')
        for (const it of d.items) {
          if (it.el) {
            it.el.classList.remove('is-dragging')
            it.el.style.transform = ''
            if (d.mode === 'resize' || d.mode === 'resize-left') {
              if (d.mode === 'resize-left') {
                it.el.style.left = `${(d.lastStartMs / 1000) * pxPerSecRef.current}px`
              }
              const finalW = Math.max(3, (d.lastDurationMs / 1000) * pxPerSecRef.current)
              it.el.style.width = `${finalW}px`
              it.el.classList.toggle('compact', finalW < 28)
              it.el.classList.toggle('micro', finalW < 12)
            }
          }
        }
        if (d.mode === 'move') {
          if (d.canSwitchTrack && d.ghostTrack !== 'none') {
            pushHistory()
            const moveSet = new Set(d.items.map((x) => x.id))
            const trId = `trk-${Date.now()}`
            const targetSet = new Set<string>()
            for (const c of projectRef.current.clips) {
              if (!moveSet.has(c.id)) continue
              for (const fid of c.targetIds ?? []) targetSet.add(fid)
            }
            const boundTargets = Array.from(targetSet)
            const newTrack: TimelineTrack =
              d.kind === 'scene'
                ? { id: trId, name: '快照轨', kind: 'scene', muted: false }
                : {
                    id: trId,
                    name:
                      boundTargets.length > 0
                        ? `灯具轨 (${boundTargets.length} 盏)`
                        : `灯具轨 ${projectRef.current.tracks.length + 1}`,
                    kind: 'fixture',
                    muted: false,
                    targetIds: boundTargets,
                  }
            const nextTracks =
              d.ghostTrack === 'top'
                ? [newTrack, ...projectRef.current.tracks]
                : [...projectRef.current.tracks, newTrack]
            const nextClips = projectRef.current.clips.map((c) => {
              if (!moveSet.has(c.id)) return c
              return {
                ...c,
                trackId: trId,
                startMs: Math.max(0, c.startMs + d.lastDtMs),
              }
            })
            const maxClipEnd = nextClips.reduce(
              (acc, c) => Math.max(acc, c.startMs + c.durationMs),
              projectRef.current.durationMs,
            )
            const nextProj: ShowProject = {
              ...projectRef.current,
              durationMs: maxClipEnd,
              tracks: nextTracks,
              clips: nextClips,
            }
            projectRef.current = nextProj
            setProject(nextProj)
            setActiveTrackId(trId)
            syncProjectLive(nextProj)
            onToast('已自动新建轨道并放置切片')
          } else if (d.lastDtMs !== 0 || (d.canSwitchTrack && d.lastTargetTrackId !== d.originTrackId)) {
            pushHistory()
            const moveSet = new Set(d.items.map((x) => x.id))
            const nextClips = projectRef.current.clips.map((c) => {
              if (!moveSet.has(c.id)) return c
              return {
                ...c,
                trackId: d.canSwitchTrack ? d.lastTargetTrackId : c.trackId,
                startMs: Math.max(0, c.startMs + d.lastDtMs),
              }
            })
            const maxClipEnd = nextClips.reduce(
              (acc, c) => Math.max(acc, c.startMs + c.durationMs),
              projectRef.current.durationMs,
            )
            const nextProj: ShowProject = {
              ...projectRef.current,
              durationMs: maxClipEnd,
              clips: nextClips,
            }
            projectRef.current = nextProj
            setProject(nextProj)
            if (d.canSwitchTrack) setActiveTrackId(d.lastTargetTrackId)
            syncProjectLive(nextProj)
          }
        } else if (d.mode === 'resize-left') {
          if (d.lastStartMs !== d.items[0].startMs || d.lastDurationMs !== d.items[0].durationMs) {
            pushHistory()
            const nextStart = d.lastStartMs
            const nextDur = d.lastDurationMs
            const deltaStart = nextStart - d.items[0].startMs
            const nextClips = projectRef.current.clips.map((c) =>
              c.id !== d.primaryId
                ? c
                : {
                    ...c,
                    startMs: nextStart,
                    durationMs: nextDur,
                    keyframes: c.keyframes
                      ? mergeKeyframesAtSameFrame(
                          c.keyframes.map((k) => ({
                            ...k,
                            offsetMs: Math.max(0, Math.min(nextDur, k.offsetMs - deltaStart)),
                          })),
                          0,
                        )
                      : undefined,
                  },
            )
            const maxClipEnd = nextClips.reduce(
              (acc, c) => Math.max(acc, c.startMs + c.durationMs),
              projectRef.current.durationMs,
            )
            const nextProj: ShowProject = {
              ...projectRef.current,
              durationMs: maxClipEnd,
              clips: nextClips,
            }
            projectRef.current = nextProj
            setProject(nextProj)
            syncProjectLive(nextProj)
            if (selectedClipIdsRef.current.length === 1 && selectedClipIdsRef.current[0] === d.primaryId) {
              setDraftDurationMs(nextDur)
            }
          }
        } else if (d.lastDurationMs !== d.items[0].durationMs) {
          pushHistory()
          const nextDur = d.lastDurationMs
          const nextClips = projectRef.current.clips.map((c) =>
            c.id !== d.primaryId
              ? c
              : {
                  ...c,
                  durationMs: nextDur,
                  keyframes: c.keyframes
                    ? mergeKeyframesAtSameFrame(
                        c.keyframes.map((k) => ({
                          ...k,
                          offsetMs: Math.min(nextDur, k.offsetMs),
                        })),
                        0,
                      )
                    : undefined,
                },
          )
          const maxClipEnd = nextClips.reduce(
            (acc, c) => Math.max(acc, c.startMs + c.durationMs),
            projectRef.current.durationMs,
          )
          const nextProj: ShowProject = {
            ...projectRef.current,
            durationMs: maxClipEnd,
            clips: nextClips,
          }
          projectRef.current = nextProj
          setProject(nextProj)
          syncProjectLive(nextProj)
          if (selectedClipIdsRef.current.length === 1 && selectedClipIdsRef.current[0] === d.primaryId) {
            setDraftDurationMs(nextDur)
          }
        }
      }

      const dkf = dragKeyframeRef.current
      if (dkf) {
        dragKeyframeRef.current = null
        dkf.el?.classList.remove('is-dragging')
        if (!dkf.moved) {
          setSelectedClipIds([dkf.clipId])
          setPreviewMode('timeline')
          seekToMs(dkf.clipStartMs + dkf.originOffsetMs, true)
        } else {
          if (dkf.el) {
            const finalPct =
              dkf.durationMs > 0
                ? Math.max(0, Math.min(100, (dkf.lastOffsetMs / dkf.durationMs) * 100))
                : 0
            dkf.el.style.left = `${finalPct}%`
          }
          if (dkf.lastOffsetMs !== dkf.originOffsetMs) {
            pushHistory()
            let updatedClip: TimelineClip | null = null
            const nextProj: ShowProject = {
              ...projectRef.current,
              clips: projectRef.current.clips.map((c) => {
                if (c.id !== dkf.clipId || !c.keyframes) return c
                const merged = mergeKeyframesAtSameFrame(
                  c.keyframes.map((k) =>
                    k.id === dkf.kfId ? { ...k, offsetMs: dkf.lastOffsetMs } : k,
                  ),
                  KEYFRAME_HIT_TOLERANCE_MS,
                  dkf.kfId,
                )
                updatedClip = {
                  ...c,
                  keyframes: merged.length > 0 ? merged : undefined,
                }
                return updatedClip
              }),
            }
            projectRef.current = nextProj
            setProject(nextProj)
            syncProjectLive(nextProj)
            if (updatedClip) {
              const evaluated = evaluateClipPatchAt(updatedClip, dkf.lastOffsetMs)
              draftRef.current = evaluated
              setDraft(evaluated)
            }
          }
          seekToMs(dkf.clipStartMs + dkf.lastOffsetMs, true)
        }
      }

      const m = marqueeRef.current
      if (m) {
        marqueeRef.current = null
        if (marqueeBoxRef.current) {
          marqueeBoxRef.current.style.display = 'none'
        }
        clearHoverStates()
        if (m.active) {
          const hits: string[] = []
          const scroller = tracksScrollRef.current
          if (scroller) {
            const sRect = m.scrollerRect ?? scroller.getBoundingClientRect()
            const curContentX = m.curClientX - sRect.left + scroller.scrollLeft
            const curContentY = m.curClientY - sRect.top + scroller.scrollTop
            const left = Math.min(m.startContentX, curContentX)
            const right = Math.max(m.startContentX, curContentX)
            const top = Math.min(m.startContentY, curContentY)
            const bottom = Math.max(m.startContentY, curContentY)
            for (const id of computeMarqueeHits(m, left, top, right, bottom)) {
              hits.push(id)
            }
          }
          setSelectedClipIds((prev) => {
            if (!m.additive) return hits
            const set = new Set(prev)
            for (const h of hits) set.add(h)
            return Array.from(set)
          })
        } else {
          if (!m.additive) setSelectedClipIds([])
          const rect = m.laneEl.getBoundingClientRect()
          seekToMs(((e.clientX - rect.left) / pxPerSecRef.current) * 1000, true)
        }
      }

      if (scrubbingRef.current) {
        scrubbingRef.current = null
        seekToMs(lastScrubMsRef.current, true)
      }

      const sd = stagingDragRef.current
      if (sd) {
        stagingDragRef.current = null
        setGhostTrackDOM('none', 'fixture', sd.appliedGhostTrack)
        setStagingDragMeta(null)
        if (dropPreviewRef.current) {
          dropPreviewRef.current.style.display = 'none'
        }
        if (sd.hoverTrackId) {
          commitLockedClip(
            sd.hoverTrackId,
            sd.hoverStartMs,
            sd.durationMs,
            sd.staggerTicks,
            sd.label,
            sd.targetIds,
            sd.patch,
            sd.colorTag,
          )
        } else if (sd.ghostTrack !== 'none') {
          createTrackAndCommitClip(
            sd.targetIds,
            sd.patch,
            sd.durationMs,
            sd.staggerTicks,
            sd.label,
            sd.colorTag,
            sd.hoverStartMs,
            sd.ghostTrack,
          )
        }
      }
    }

    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      if (ghostTrackTopRef.current) ghostTrackTopRef.current.style.display = 'none'
      if (ghostTrackBottomRef.current) ghostTrackBottomRef.current.style.display = 'none'
      stopAutoScroll()
      if (activeScrubRafRef.current !== null) {
        cancelAnimationFrame(activeScrubRafRef.current)
        activeScrubRafRef.current = null
      }
    }
  }, [active, resizingCol, resizingRow])

  useEffect(() => {
    if (!ctxMenu) return
    const close = (e: Event) => {
      if (e.type === 'mousedown') {
        const el = e.target as HTMLElement | null
        if (el?.closest('.mk-ctx-menu')) return
      }
      setCtxMenu(null)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCtxMenu(null)
    }
    window.addEventListener('mousedown', close)
    window.addEventListener('scroll', close, true)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [ctxMenu])

  const selectedClip = useMemo(() => {
    if (selectedClipIds.length !== 1) return null
    return project.clips.find((c) => c.id === selectedClipIds[0]) ?? null
  }, [project.clips, selectedClipIds])

  useEffect(() => {
    if (!selectedClip || selectedClip.kind !== 'patch') {
      if (loadedClipIdRef.current !== '') {
        loadedClipIdRef.current = ''
        draftLabelRef.current = ''
        setDraftLabel('')
      }
      return
    }
    if (loadedClipIdRef.current === selectedClip.id) return
    loadClipIntoStaging(selectedClip)
  }, [selectedClip])

  const kfEditClip = useMemo(
    () => project.clips.find((c) => c.id === kfEditClipId && c.kind === 'patch') ?? null,
    [project.clips, kfEditClipId],
  )

  useEffect(() => {
    if (kfEditClipId && (!selectedClip || selectedClip.id !== kfEditClipId || selectedClip.kind !== 'patch')) {
      setKfEditClipId('')
    }
  }, [kfEditClipId, selectedClip])

  useEffect(() => {
    const targetClip =
      (kfEditClipId
        ? projectRef.current.clips.find((c) => c.id === kfEditClipId && c.kind === 'patch')
        : null) ??
      (selectedClip && selectedClip.kind === 'patch' && (selectedClip.keyframes?.length ?? 0) > 0
        ? selectedClip
        : null)
    if (!targetClip) return
    const localMs = Math.max(
      0,
      Math.min(targetClip.durationMs, Math.round((playheadMs - targetClip.startMs) / 10) * 10),
    )
    const evaluated = evaluateClipPatchAt(targetClip, localMs)
    draftRef.current = evaluated
    setDraft(evaluated)
  }, [kfEditClipId, selectedClip?.id, playheadMs])

  const timelineWidth = Math.max(760, Math.ceil((project.durationMs / 1000) * pxPerSec) + 240)

  const rulerTicks = useMemo(() => {
    const stepSec = pxPerSec >= 72 ? 1 : pxPerSec >= 34 ? 2 : 5
    const totalSec = Math.ceil(project.durationMs / 1000)
    const minSec = Math.max(0, Math.floor(viewRange.startPx / pxPerSec / stepSec) * stepSec)
    const maxSec = Math.min(totalSec, Math.ceil(viewRange.endPx / pxPerSec))
    const ticks: { sec: number; x: number; label: string }[] = []
    for (let s = minSec; s <= maxSec; s += stepSec) {
      const m = Math.floor(s / 60)
      const rem = s % 60
      ticks.push({
        sec: s,
        x: s * pxPerSec,
        label: `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`,
      })
    }
    return ticks
  }, [project.durationMs, pxPerSec, viewRange])

  const clipsByTrack = useMemo(() => {
    const map = new Map<string, { clip: TimelineClip; sortedKfs: ClipKeyframe[] }[]>()
    for (const c of project.clips) {
      let arr = map.get(c.trackId)
      if (!arr) {
        arr = []
        map.set(c.trackId, arr)
      }
      arr.push({ clip: c, sortedKfs: sortKeyframes(c.keyframes) })
    }
    return map
  }, [project.clips])

  const selectedClipSet = useMemo(() => new Set(selectedClipIds), [selectedClipIds])

  const timelineActionsRef = useRef({
    seekToMs: (_ms: number, _immediate?: boolean, _scrollMode?: 'center' | 'follow') => {},
    bindSelectedToTrack: (_trackId: string) => {},
    addSceneClipToTrack: (_trackId: string, _atMs?: number) => {},
    deleteTrack: (_trackId: string) => {},
    onSelectedIdsChange: (_ids: string[]) => {},
    onToast: (_msg: string) => {},
    toggleTrackMute: (_trackId: string) => {},
    captureLaneGeometry: () => ({
      scrollerRect: null as DOMRect | null,
      bodyOriginY: 24,
      lanes: [] as CachedLaneGeometry[],
    }),
    collectSnapTargets: (_excludeClipIds?: Set<string>, _excludeKfKey?: string): number[] => [],
    startRenameTrack: (_trackId: string, _curName: string) => {},
    commitTrackRename: (_trackId: string, _rawName: string) => {},
    cancelTrackRename: () => {},
  })

  // Drive ViewportPanel 3D stage directly via liveFrameBus when not playing
  useEffect(() => {
    if (!active || playback?.playing) return
    if (previewMode === 'staging') {
      const states = evaluateStagingDraft(draft, selectedIds, availableFixtures, draftStaggerTicks)
      liveFrameBus.publishLocalShowPreview(states, playheadMs, false)
    } else {
      const states = evaluateShowProjectAt(project, playheadMs, availableFixtures)
      liveFrameBus.publishLocalShowPreview(states, playheadMs, false)
    }
  }, [active, playback?.playing, previewMode, draft, draftStaggerTicks, selectedIds, availableFixtures, project, playheadMs])

  const copyClips = (ids: string[]) => {
    const set = new Set(ids)
    const list = projectRef.current.clips.filter((c) => set.has(c.id))
    if (list.length === 0) return
    const minStart = Math.min(...list.map((c) => c.startMs))
    clipboardRef.current = {
      baseStartMs: minStart,
      items: list.map((c) => ({
        trackIndex: Math.max(0, projectRef.current.tracks.findIndex((t) => t.id === c.trackId)),
        offsetMs: c.startMs - minStart,
        clip: cloneClip(c),
      })),
    }
    onToast(`已复制 ${list.length} 个切片`)
  }

  const pasteClipsAt = (targetMs: number, preferTrackId?: string) => {
    const cb = clipboardRef.current
    if (!cb || cb.items.length === 0) return
    const p = projectRef.current
    if (p.tracks.length === 0) return
    pushHistory()
    const snappedBase = Math.max(0, Math.round(targetMs / 10) * 10)
    const nowSeq = Date.now()
    const added = cb.items.map((item, idx) => {
      const cloned = cloneClip(item.clip)
      let targetTrack = p.tracks.find((t) => t.id === cloned.trackId)
      if (preferTrackId && cb.items.length === 1) {
        const pt = p.tracks.find((t) => t.id === preferTrackId)
        if (pt && ((pt.kind === 'scene') === (cloned.kind === 'scene'))) {
          targetTrack = pt
        }
      }
      if (!targetTrack) {
        const fallback = p.tracks[item.trackIndex]
        targetTrack =
          fallback && (fallback.kind === 'scene') === (cloned.kind === 'scene')
            ? fallback
            : p.tracks.find((t) => (t.kind === 'scene') === (cloned.kind === 'scene')) ?? p.tracks[0]
      }
      cloned.id = `clip-${nowSeq}-${idx}-${Math.floor(Math.random() * 1000)}`
      cloned.trackId = targetTrack.id
      cloned.startMs = snappedBase + item.offsetMs
      if (cloned.keyframes) {
        cloned.keyframes = cloned.keyframes.map((k, ki) => ({
          ...k,
          id: `kf-${nowSeq}-${idx}-${ki}`,
        }))
      }
      return cloned
    })
    const nextProj: ShowProject = {
      ...p,
      clips: [...p.clips, ...added],
    }
    projectRef.current = nextProj
    setProject(nextProj)
    setSelectedClipIds(added.map((c) => c.id))
    syncProjectLive(nextProj)
    onToast(`已粘贴 ${added.length} 个切片`)
  }

  const deleteClipsByIds = (ids: string[]) => {
    if (ids.length === 0) return
    const p = projectRef.current
    const drop = new Set(ids)
    const trackTargetsMap = new Map<string, string[]>()
    for (const tr of p.tracks) {
      if (tr.targetIds) trackTargetsMap.set(tr.id, tr.targetIds)
    }
    const blackoutSet = new Set<string>()
    for (const c of p.clips) {
      if (!drop.has(c.id) || c.kind !== 'patch') continue
      const targets = c.targetIds && c.targetIds.length > 0 ? c.targetIds : trackTargetsMap.get(c.trackId) ?? []
      for (const id of targets) blackoutSet.add(id)
    }
    pushHistory()
    const nextProj: ShowProject = {
      ...p,
      clips: p.clips.filter((c) => !drop.has(c.id)),
    }
    projectRef.current = nextProj
    setProject(nextProj)
    setSelectedClipIds((prev) => prev.filter((id) => !drop.has(id)))
    if (kfEditClipId && drop.has(kfEditClipId)) setKfEditClipId('')
    syncProjectLive(nextProj)
    if (blackoutSet.size > 0 && hasBridge()) {
      void ShowAPI.blackoutFixtures(Array.from(blackoutSet))
    }
  }

  const splitClipAtMs = (clip: TimelineClip, atMs: number) => {
    const splitPoint = Math.round(atMs / 10) * 10
    if (splitPoint <= clip.startMs + 10 || splitPoint >= clip.startMs + clip.durationMs - 10) {
      onToast('请将播放头移到切片内部再拆分')
      return
    }
    pushHistory()
    const relMs = splitPoint - clip.startMs
    const firstDur = relMs
    const secondDur = clip.durationMs - relMs
    const kfs = sortKeyframes(clip.keyframes)
    const leftKfs = kfs
      .filter((k) => k.offsetMs <= relMs)
      .map((k) => ({ ...k, patch: k.patch ? cloneCuePatch(k.patch) : undefined }))
    const rightKfs = kfs
      .filter((k) => k.offsetMs >= relMs)
      .map((k) => ({
        ...k,
        offsetMs: k.offsetMs - relMs,
        patch: k.patch ? cloneCuePatch(k.patch) : undefined,
      }))
    const leftClip: TimelineClip = {
      ...cloneClip(clip),
      durationMs: firstDur,
      keyframes: leftKfs.length > 0 ? leftKfs : undefined,
    }
    const rightClip: TimelineClip = {
      ...cloneClip(clip),
      id: `clip-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      startMs: splitPoint,
      durationMs: secondDur,
      keyframes: rightKfs.length > 0 ? rightKfs.map((k, i) => ({ ...k, id: `kf-sp-${Date.now()}-${i}` })) : undefined,
    }
    const nextProj: ShowProject = {
      ...projectRef.current,
      clips: projectRef.current.clips.flatMap((c) => (c.id === clip.id ? [leftClip, rightClip] : [c])),
    }
    projectRef.current = nextProj
    setProject(nextProj)
    setSelectedClipIds([rightClip.id])
    syncProjectLive(nextProj)
    onToast('已拆分切片')
  }

  useEffect(() => {
    if (!active) return
    const onSpaceCapture = (e: KeyboardEvent) => {
      if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return
      if (e.code !== 'Space' && e.key !== ' ') return
      if (isTextEntryElement(e.target) || isTextEntryElement(document.activeElement)) return
      e.preventDefault()
      e.stopPropagation()
      e.stopImmediatePropagation()
      if (e.type === 'keydown') {
        if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
          document.activeElement.blur()
        }
        if (!e.repeat) {
          handleTogglePlayRef.current()
        }
      }
    }
    window.addEventListener('keydown', onSpaceCapture, { capture: true })
    window.addEventListener('keyup', onSpaceCapture, { capture: true })
    return () => {
      window.removeEventListener('keydown', onSpaceCapture, { capture: true })
      window.removeEventListener('keyup', onSpaceCapture, { capture: true })
    }
  }, [active])

  useEffect(() => {
    if (!active) return
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey
      const key = e.key.toLowerCase()
      if (mod && !e.shiftKey && !e.altKey && (key === 's' || e.code === 'KeyS')) {
        e.preventDefault()
        e.stopPropagation()
        handleSaveRef.current()
        return
      }
      if (mod && !e.shiftKey && !e.altKey && (key === 'j' || e.code === 'KeyJ')) {
        e.preventDefault()
        e.stopPropagation()
        handleBeatAddShortcutRef.current()
        return
      }
      if (mod && !e.altKey) {
        if (e.key === '+' || e.key === '=' || e.code === 'Equal' || e.code === 'NumpadAdd') {
          e.preventDefault()
          zoomTimeline(Math.max(pxPerSecRef.current + 4, pxPerSecRef.current * 1.2))
          return
        }
        if (e.key === '-' || e.key === '_' || e.code === 'Minus' || e.code === 'NumpadSubtract') {
          e.preventDefault()
          zoomTimeline(Math.min(pxPerSecRef.current - 4, pxPerSecRef.current / 1.2))
          return
        }
        if (e.key === '0' || e.code === 'Digit0' || e.code === 'Numpad0') {
          e.preventDefault()
          zoomTimeline(48)
          return
        }
      }
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return
      }
      if (mod && key === 'z' && !e.shiftKey) {
        e.preventDefault()
        undo()
      } else if (mod && (key === 'x' || key === 'y' || (key === 'z' && e.shiftKey))) {
        e.preventDefault()
        redo()
      } else if (mod && key === 'c') {
        if (selectedClipIdsRef.current.length > 0) {
          e.preventDefault()
          copyClips(selectedClipIdsRef.current)
        }
      } else if (mod && key === 'v') {
        if (clipboardRef.current) {
          e.preventDefault()
          pasteClipsAt(playheadRef.current, activeTrackId)
        }
      } else if (mod && key === 'a') {
        e.preventDefault()
        setSelectedClipIds(projectRef.current.clips.map((c) => c.id))
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedClipIdsRef.current.length > 0) {
          e.preventDefault()
          deleteClipsByIds(selectedClipIdsRef.current)
        }
      } else if (!mod && !e.altKey && !e.shiftKey && (key === 'm' || e.code === 'KeyM')) {
        e.preventDefault()
        handleMarkerShortcutRef.current('default')
      } else if (!mod && e.altKey && !e.shiftKey && (key === 'm' || e.code === 'KeyM')) {
        e.preventDefault()
        handleMarkerShortcutRef.current('alt')
      } else if (!mod && e.shiftKey && !e.altKey && (key === 'm' || e.code === 'KeyM')) {
        e.preventDefault()
        handleJumpShortcutRef.current(1)
      } else if (!mod && e.shiftKey && e.altKey && (key === 'm' || e.code === 'KeyM')) {
        e.preventDefault()
        handleJumpShortcutRef.current(-1)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [active, activeTrackId])

  const commitLockedClip = (
    trackId: string,
    startMs: number,
    durationMs: number,
    staggerTicks: number,
    label: string,
    targetIds: string[],
    patch: CuePatch,
    colorTag: string,
  ) => {
    if (targetIds.length === 0) {
      onToast('请先勾选至少 1 盏灯具')
      return
    }
    pushHistory()
    const frozenPatch = cloneCuePatch(patch)
    const frozenIds = [...targetIds]
    const clip: TimelineClip = {
      id: `clip-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      trackId,
      kind: 'patch',
      label,
      startMs,
      durationMs,
      staggerTicks,
      easing: 'easeInOut',
      locked: true,
      targetIds: frozenIds,
      startPatch: frozenPatch,
      endPatch: cloneCuePatch(frozenPatch),
      colorTag,
    }
    setPreviewMode('timeline')
    const nextProj: ShowProject = {
      ...projectRef.current,
      tracks: projectRef.current.tracks.map((tr) =>
        tr.id === trackId && (!tr.targetIds || tr.targetIds.length === 0)
          ? { ...tr, targetIds: frozenIds }
          : tr,
      ),
      clips: [...projectRef.current.clips, clip],
    }
    projectRef.current = nextProj
    setProject(nextProj)
    setActiveTrackId(trackId)
    setSelectedClipIds([clip.id])
    syncProjectLive(nextProj)
    onToast(`已锁定放入 ${frozenIds.length} 盏灯切片`)
  }

  const createTrackAndCommitClip = (
    targetIds: string[],
    patch: CuePatch,
    durationMs: number,
    staggerTicks: number,
    label: string,
    colorTag: string,
    atMs?: number,
    insertPos: 'top' | 'bottom' = 'bottom',
  ) => {
    if (targetIds.length === 0) {
      onToast('请先勾选至少 1 盏灯具')
      return
    }
    pushHistory()
    const trId = `trk-${Date.now()}`
    const frozenIds = [...targetIds]
    const frozenPatch = cloneCuePatch(patch)
    const startMs =
      atMs !== undefined ? Math.max(0, Math.round(atMs / 10) * 10) : Math.round(playheadRef.current / 10) * 10
    const clip: TimelineClip = {
      id: `clip-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      trackId: trId,
      kind: 'patch',
      label,
      startMs,
      durationMs,
      staggerTicks,
      easing: 'easeInOut',
      locked: true,
      targetIds: frozenIds,
      startPatch: frozenPatch,
      endPatch: cloneCuePatch(frozenPatch),
      colorTag,
    }
    const newTrack: TimelineTrack = {
      id: trId,
      name: `灯具轨 (${frozenIds.length}盏)`,
      kind: 'fixture',
      muted: false,
      targetIds: frozenIds,
    }
    setPreviewMode('timeline')
    const nextProj: ShowProject = {
      ...projectRef.current,
      durationMs: Math.max(projectRef.current.durationMs, startMs + durationMs),
      tracks:
        insertPos === 'top'
          ? [newTrack, ...projectRef.current.tracks]
          : [...projectRef.current.tracks, newTrack],
      clips: [...projectRef.current.clips, clip],
    }
    projectRef.current = nextProj
    setProject(nextProj)
    setActiveTrackId(trId)
    setSelectedClipIds([clip.id])
    syncProjectLive(nextProj)
    onToast(`已新建轨道并锁定放入 ${frozenIds.length} 盏灯切片`)
  }

  const targetsHaveMotion = (ids: string[]) => {
    for (const id of ids) {
      const f = availableFixtures.find((x) => x.id === id)
      if (f && f.kind !== 'q7' && f.kind !== 'line') return true
    }
    return false
  }

  const normalizePatchForTargets = (patch: CuePatch, ids: string[]): CuePatch => {
    const cloned = cloneCuePatch(patch)
    if (!targetsHaveMotion(ids)) {
      cloned.movement = 'STATIC'
    }
    return cloned
  }

  const handleStartDragToTrack = (e: React.MouseEvent) => {
    if (selectedIds.length === 0) {
      onToast('请先在左上角勾选至少 1 盏灯')
      return
    }
    e.preventDefault()
    lastPointerRef.current = { x: e.clientX, y: e.clientY }
    const { scrollerRect, bodyOriginY, lanes } = captureLaneGeometry()
    const allowMotion = targetsHaveMotion(selectedIds)
    const nextPatch = normalizePatchForTargets(draft, selectedIds)
    const summary = draftLabelRef.current.trim() || summarizePatchLabel(nextPatch, selectedIds.length, allowMotion)
    const colorTag = `#${((nextPatch.color ?? 0xe59a3c) & 0xffffff).toString(16).padStart(6, '0')}`
    stagingDragRef.current = {
      x: e.clientX,
      y: e.clientY,
      targetIds: [...selectedIds],
      patch: nextPatch,
      durationMs: draftDurationMs,
      staggerTicks: draftStaggerTicks,
      label: summary,
      colorTag,
      hoverTrackId: null,
      hoverTrackTop: 0,
      hoverTrackHeight: 50,
      hoverStartMs: Math.round(playheadRef.current / 10) * 10,
      ghostTrack: 'none',
      appliedGhostTrack: 'none',
      rafPending: false,
      snapTargets: collectSnapTargets(),
      scrollerRect,
      bodyOriginY,
      lanes,
    }
    setStagingDragMeta({ label: summary, durationMs: draftDurationMs })
  }

  const handleInsertAtPlayhead = (targetTrackId?: string, atMs?: number) => {
    const idsToUse = selectedIdsRef.current
    if (idsToUse.length === 0) {
      onToast('请先在左上角勾选至少 1 盏灯')
      return
    }
    const insertMs = atMs !== undefined ? Math.round(atMs / 10) * 10 : Math.round(playheadRef.current / 10) * 10
    const allowMotion = targetsHaveMotion(idsToUse)
    const nextPatch = normalizePatchForTargets(draft, idsToUse)
    const label = draftLabelRef.current.trim() || summarizePatchLabel(nextPatch, idsToUse.length, allowMotion)
    const colorTag = `#${((nextPatch.color ?? 0xe59a3c) & 0xffffff).toString(16).padStart(6, '0')}`
    const targetTrack =
      (targetTrackId ? projectRef.current.tracks.find((t) => t.id === targetTrackId && t.kind === 'fixture') : undefined) ??
      projectRef.current.tracks.find((t) => t.id === activeTrackId && t.kind === 'fixture') ??
      projectRef.current.tracks.find((t) => t.kind === 'fixture')
    if (!targetTrack) {
      createTrackAndCommitClip(idsToUse, nextPatch, draftDurationMs, draftStaggerTicks, label, colorTag)
      return
    }
    commitLockedClip(
      targetTrack.id,
      insertMs,
      draftDurationMs,
      draftStaggerTicks,
      label,
      idsToUse,
      nextPatch,
      colorTag,
    )
  }

  const addSceneClipToTrack = (trackId: string, atMs?: number) => {
    pushHistory()
    const tMs = atMs !== undefined ? Math.round(atMs / 10) * 10 : Math.round(playheadRef.current / 10) * 10
    const clip: TimelineClip = {
      id: `clip-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      trackId,
      kind: 'scene',
      label: '舞台快照',
      startMs: tMs,
      durationMs: 1000,
      easing: 'step',
      sceneId: snapshot?.scenes?.[0]?.id,
    }
    setPreviewMode('timeline')
    const nextProj: ShowProject = {
      ...projectRef.current,
      clips: [...projectRef.current.clips, clip],
    }
    setProject(nextProj)
    setSelectedClipIds([clip.id])
    syncProjectLive(nextProj)
  }

  const bindSelectedToTrack = (trackId: string) => {
    if (selectedIds.length === 0) {
      onToast('请先在左上角勾选要绑定的灯具')
      return
    }
    pushHistory()
    const frozen = [...selectedIds]
    const nextProj: ShowProject = {
      ...projectRef.current,
      tracks: projectRef.current.tracks.map((tr) =>
        tr.id === trackId ? { ...tr, targetIds: frozen } : tr,
      ),
    }
    setProject(nextProj)
    setActiveTrackId(trackId)
    syncProjectLive(nextProj)
    onToast(`已将 ${frozen.length} 盏灯绑定到轨道`)
  }

  const deleteTrack = (trackId: string) => {
    const p = projectRef.current
    const tr = p.tracks.find((t) => t.id === trackId)
    const blackoutSet = new Set<string>(tr?.targetIds ?? [])
    for (const c of p.clips) {
      if (c.trackId === trackId) {
        for (const id of c.targetIds ?? []) blackoutSet.add(id)
      }
    }
    const removedClipIds = new Set(p.clips.filter((c) => c.trackId === trackId).map((c) => c.id))
    pushHistory()
    const nextProj: ShowProject = {
      ...p,
      tracks: p.tracks.filter((t) => t.id !== trackId),
      clips: p.clips.filter((c) => c.trackId !== trackId),
    }
    setProject(nextProj)
    setSelectedClipIds((prev) => prev.filter((id) => !removedClipIds.has(id)))
    syncProjectLive(nextProj)
    if (blackoutSet.size > 0 && hasBridge()) {
      void ShowAPI.blackoutFixtures(Array.from(blackoutSet))
    }
    onToast('已删除轨道')
  }

  const updateSelectedClip = (patch: Partial<TimelineClip>, recordHistory = true) => {
    if (!selectedClip) return
    if (recordHistory) pushHistory()
    const nextProj: ShowProject = {
      ...projectRef.current,
      clips: projectRef.current.clips.map((c) => (c.id === selectedClip.id ? { ...c, ...patch } : c)),
    }
    setProject(nextProj)
    scheduleAutoSaveProject(nextProj)
  }

  const upsertClipKeyframeFields = (
    clipId: string,
    rawOffsetMs: number,
    partialPatch: CuePatch,
    recordHistory = false,
  ) => {
    if (!patchHasAnyKey(partialPatch)) return
    const targetClip = projectRef.current.clips.find((x) => x.id === clipId)
    if (!targetClip) return
    if (recordHistory) {
      const nowPerf = performance.now()
      if (
        lastAutoSaveHistoryRef.current.clipId !== clipId ||
        nowPerf - lastAutoSaveHistoryRef.current.at > 600
      ) {
        pushHistory()
        lastAutoSaveHistoryRef.current = { clipId, at: nowPerf }
      }
    }
    const offsetMs = Math.max(0, Math.min(targetClip.durationMs, Math.round(rawOffsetMs / 10) * 10))
    const nextProj: ShowProject = {
      ...projectRef.current,
      clips: projectRef.current.clips.map((c) => {
        if (c.id !== clipId) return c
        const existing = sortKeyframes(c.keyframes).map((k) => ({
          ...k,
          patch: k.patch ? cloneCuePatch(k.patch) : undefined,
        }))
        const hitIdx = existing.findIndex((k) => Math.abs(k.offsetMs - offsetMs) <= KEYFRAME_HIT_TOLERANCE_MS)
        if (hitIdx >= 0) {
          existing[hitIdx] = {
            ...existing[hitIdx],
            patch: mergePatchFields(existing[hitIdx].patch, partialPatch),
          }
        } else {
          existing.push({
            id: `kf-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
            offsetMs,
            easing: c.easing || 'easeInOut',
            patch: cloneCuePatch(partialPatch),
          })
        }
        return { ...c, keyframes: mergeKeyframesAtSameFrame(existing, 0) }
      }),
    }
    projectRef.current = nextProj
    setProject(nextProj)
    scheduleAutoSaveProject(nextProj)
  }

  const upsertClipKeyframe = (clipId: string, rawOffsetMs: number, patch: CuePatch) => {
    upsertClipKeyframeFields(clipId, rawOffsetMs, patch, false)
  }

  const toggleClipElementKeyframe = (clipId: string, keys: readonly CuePatchKey[]) => {
    const clip = projectRef.current.clips.find((c) => c.id === clipId && c.kind === 'patch')
    if (!clip || keys.length === 0) return
    const clampedLocal = Math.max(
      0,
      Math.min(clip.durationMs, Math.round((playheadRef.current - clip.startMs) / 10) * 10),
    )
    if (playheadRef.current < clip.startMs || playheadRef.current > clip.startMs + clip.durationMs) {
      seekToMs(clip.startMs + clampedLocal, true)
    }
    const sorted = sortKeyframes(clip.keyframes)
    const hitIdx = sorted.findIndex((k) => Math.abs(k.offsetMs - clampedLocal) <= KEYFRAME_HIT_TOLERANCE_MS)
    const removing = hitIdx >= 0 && patchHasKeys(sorted[hitIdx].patch, keys)
    pushHistory()

    let updatedClip: TimelineClip = clip
    const nextProj: ShowProject = {
      ...projectRef.current,
      clips: projectRef.current.clips.map((c) => {
        if (c.id !== clip.id) return c
        const existing = sortKeyframes(c.keyframes).map((k) => ({
          ...k,
          patch: k.patch ? cloneCuePatch(k.patch) : undefined,
        }))
        const idx = existing.findIndex((k) => Math.abs(k.offsetMs - clampedLocal) <= KEYFRAME_HIT_TOLERANCE_MS)
        if (idx >= 0 && patchHasKeys(existing[idx].patch, keys)) {
          const remaining = omitPatchKeys(existing[idx].patch, keys)
          if (patchHasAnyKey(remaining)) {
            existing[idx] = { ...existing[idx], patch: remaining }
          } else {
            existing.splice(idx, 1)
          }
        } else {
          const evaluated = evaluateClipPatchAt(c, clampedLocal)
          const mergedSource = normalizePatchForTargets(
            { ...evaluated, ...draftRef.current },
            c.targetIds ?? [],
          )
          const partial = pickPatchKeys(mergedSource, keys)
          if (idx >= 0) {
            existing[idx] = {
              ...existing[idx],
              patch: mergePatchFields(existing[idx].patch, partial),
            }
          } else {
            existing.push({
              id: `kf-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
              offsetMs: clampedLocal,
              easing: c.easing || 'easeInOut',
              patch: partial,
            })
          }
        }
        const merged = mergeKeyframesAtSameFrame(existing, 0)
        updatedClip = { ...c, keyframes: merged.length > 0 ? merged : undefined }
        return updatedClip
      }),
    }
    projectRef.current = nextProj
    setProject(nextProj)
    if (removing) {
      const evaluated = evaluateClipPatchAt(updatedClip, clampedLocal)
      draftRef.current = evaluated
      setDraft(evaluated)
    }
    if (!playback?.playing) setPreviewMode('timeline')
    syncProjectLive(nextProj)
    scheduleAutoSaveProject(nextProj)
  }
  toggleElementKeyframeRef.current = toggleClipElementKeyframe

  const handleToggleKeyframeAtPlayhead = (clip: TimelineClip) => {
    const clampedLocal = Math.max(
      0,
      Math.min(clip.durationMs, Math.round((playheadRef.current - clip.startMs) / 10) * 10),
    )
    const sorted = sortKeyframes(clip.keyframes)
    const hit = sorted.find((k) => Math.abs(k.offsetMs - clampedLocal) <= KEYFRAME_HIT_TOLERANCE_MS)
    pushHistory()
    if (hit) {
      let updatedClip: TimelineClip = clip
      const nextProj: ShowProject = {
        ...projectRef.current,
        clips: projectRef.current.clips.map((c) => {
          if (c.id !== clip.id) return c
          const next = (c.keyframes ?? []).filter((k) => k.id !== hit.id)
          updatedClip = { ...c, keyframes: next.length > 0 ? sortKeyframes(next) : undefined }
          return updatedClip
        }),
      }
      projectRef.current = nextProj
      setProject(nextProj)
      const evaluated = evaluateClipPatchAt(updatedClip, clampedLocal)
      draftRef.current = evaluated
      setDraft(evaluated)
      syncProjectLive(nextProj)
      scheduleAutoSaveProject(nextProj)
      return
    }
    if (playheadRef.current < clip.startMs || playheadRef.current > clip.startMs + clip.durationMs) {
      seekToMs(clip.startMs + clampedLocal, true)
    }
    const basePatch =
      kfEditClipId === clip.id ? draftRef.current : evaluateClipPatchAt(clip, clampedLocal)
    upsertClipKeyframe(clip.id, clampedLocal, basePatch)
  }

  const handleStepKeyframe = (clip: TimelineClip, dir: -1 | 1) => {
    const sorted = sortKeyframes(clip.keyframes)
    if (sorted.length === 0) return
    const localMs = playheadRef.current - clip.startMs
    let target: ClipKeyframe | undefined
    if (dir < 0) {
      for (let i = sorted.length - 1; i >= 0; i--) {
        if (sorted[i].offsetMs < localMs - 40) {
          target = sorted[i]
          break
        }
      }
      if (!target && localMs > sorted[sorted.length - 1].offsetMs) {
        target = sorted[sorted.length - 1]
      }
    } else {
      target = sorted.find((k) => k.offsetMs > localMs + 40)
      if (!target && localMs < sorted[0].offsetMs) {
        target = sorted[0]
      }
    }
    if (target) {
      setPreviewMode('timeline')
      seekToMs(clip.startMs + target.offsetMs, true, 'follow')
    }
  }

  const handleToggleKfEdit = (clip: TimelineClip) => {
    if (kfEditClipId === clip.id) {
      setKfEditClipId('')
      return
    }
    if (clip.targetIds && clip.targetIds.length > 0) {
      onSelectedIdsChange([...clip.targetIds])
    }
    const localMs = Math.max(
      0,
      Math.min(clip.durationMs, Math.round((playheadRef.current - clip.startMs) / 10) * 10),
    )
    if (playheadRef.current < clip.startMs || playheadRef.current > clip.startMs + clip.durationMs) {
      seekToMs(clip.startMs + localMs, true)
    }
    const evaluated = evaluateClipPatchAt(clip, localMs)
    draftRef.current = evaluated
    setDraft(evaluated)
    setPreviewMode('timeline')
    setKfEditClipId(clip.id)
  }

  const autoSaveSelectedClip = (overrides?: {
    patch?: CuePatch
    changedPatch?: Partial<CuePatch>
    ids?: string[]
    durationMs?: number
    staggerTicks?: number
    label?: string
  }) => {
    const clip =
      selectedClip ??
      (selectedClipIdsRef.current.length === 1
        ? projectRef.current.clips.find((c) => c.id === selectedClipIdsRef.current[0]) ?? null
        : null)
    if (!clip || clip.kind !== 'patch' || kfEditClipIdRef.current === clip.id) return

    const nowPerf = performance.now()
    if (
      lastAutoSaveHistoryRef.current.clipId !== clip.id ||
      nowPerf - lastAutoSaveHistoryRef.current.at > 600
    ) {
      pushHistory()
      lastAutoSaveHistoryRef.current = { clipId: clip.id, at: nowPerf }
    }

    const rawIds = overrides?.ids ?? selectedIdsRef.current
    const frozenIds = rawIds.length > 0 ? [...rawIds] : [...(clip.targetIds ?? [])]
    const allowMotion = targetsHaveMotion(frozenIds)
    const frozenPatch = normalizePatchForTargets(overrides?.patch ?? draftRef.current, frozenIds)
    const nextDur = Math.max(10, overrides?.durationMs ?? draftDurationMs)
    const nextStagger = Math.max(0, Math.min(40, overrides?.staggerTicks ?? draftStaggerTicks))
    const autoLabel = summarizePatchLabel(frozenPatch, frozenIds.length, allowMotion)
    const customDraft = draftLabelRef.current.trim()
    const nextLabel =
      overrides?.label !== undefined
        ? overrides.label.trim() || autoLabel
        : customDraft && !isAutoSummaryLabel(customDraft)
          ? customDraft
          : clip.label && !isAutoSummaryLabel(clip.label)
            ? clip.label
            : autoLabel
    const nextColorTag = `#${((frozenPatch.color ?? 0xe59a3c) & 0xffffff).toString(16).padStart(6, '0')}`

    const nextClips = projectRef.current.clips.map((c) => {
      if (c.id !== clip.id) return c
      if (c.keyframes && c.keyframes.length > 0) {
        const existing = sortKeyframes(c.keyframes).map((k) => ({
          ...k,
          offsetMs: Math.min(nextDur, k.offsetMs),
          patch: k.patch ? cloneCuePatch(k.patch) : undefined,
        }))
        let nextStartPatch = c.startPatch ? cloneCuePatch(c.startPatch) : undefined
        let nextEndPatch = c.endPatch ? cloneCuePatch(c.endPatch) : undefined
        if (overrides?.changedPatch !== undefined) {
          const animatedSet = collectAnimatedPatchKeys(existing)
          const changedKeys = Object.keys(overrides.changedPatch) as CuePatchKey[]
          const animatedPart: CuePatch = {}
          const staticPart: CuePatch = {}
          for (const k of changedKeys) {
            const val = frozenPatch[k]
            if (val === undefined) continue
            if (animatedSet.has(k)) {
              ;(animatedPart as Record<string, unknown>)[k] = val
            } else {
              ;(staticPart as Record<string, unknown>)[k] = val
            }
          }
          if (patchHasAnyKey(staticPart)) {
            nextStartPatch = mergePatchFields(nextStartPatch, staticPart)
            nextEndPatch = mergePatchFields(nextEndPatch ?? nextStartPatch, staticPart)
          }
          if (patchHasAnyKey(animatedPart)) {
            const localMs = Math.max(
              0,
              Math.min(nextDur, Math.round((playheadRef.current - c.startMs) / 10) * 10),
            )
            const hitIdx = existing.findIndex(
              (k) => Math.abs(k.offsetMs - localMs) <= KEYFRAME_HIT_TOLERANCE_MS,
            )
            if (hitIdx >= 0) {
              existing[hitIdx] = {
                ...existing[hitIdx],
                patch: mergePatchFields(existing[hitIdx].patch, animatedPart),
              }
            } else {
              existing.push({
                id: `kf-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
                offsetMs: localMs,
                easing: c.easing || 'easeInOut',
                patch: animatedPart,
              })
            }
          }
        } else if (overrides?.patch !== undefined) {
          const animatedSet = collectAnimatedPatchKeys(existing)
          const allKeys = Object.keys(frozenPatch) as CuePatchKey[]
          const animatedPart: CuePatch = {}
          const staticPart: CuePatch = {}
          for (const k of allKeys) {
            const val = frozenPatch[k]
            if (val === undefined) continue
            if (animatedSet.has(k)) {
              ;(animatedPart as Record<string, unknown>)[k] = val
            } else {
              ;(staticPart as Record<string, unknown>)[k] = val
            }
          }
          if (patchHasAnyKey(staticPart)) {
            nextStartPatch = mergePatchFields(nextStartPatch, staticPart)
            nextEndPatch = mergePatchFields(nextEndPatch ?? nextStartPatch, staticPart)
          }
          if (patchHasAnyKey(animatedPart)) {
            const localMs = Math.max(
              0,
              Math.min(nextDur, Math.round((playheadRef.current - c.startMs) / 10) * 10),
            )
            const hitIdx = existing.findIndex(
              (k) => Math.abs(k.offsetMs - localMs) <= KEYFRAME_HIT_TOLERANCE_MS,
            )
            if (hitIdx >= 0) {
              existing[hitIdx] = {
                ...existing[hitIdx],
                patch: mergePatchFields(existing[hitIdx].patch, animatedPart),
              }
            } else {
              existing.push({
                id: `kf-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
                offsetMs: localMs,
                easing: c.easing || 'easeInOut',
                patch: animatedPart,
              })
            }
          }
        }
        const mergedKfs = mergeKeyframesAtSameFrame(existing, 0)
        return {
          ...c,
          label: nextLabel,
          durationMs: nextDur,
          staggerTicks: nextStagger,
          targetIds: frozenIds,
          colorTag: nextColorTag,
          startPatch: nextStartPatch,
          endPatch: nextEndPatch,
          keyframes: mergedKfs.length > 0 ? mergedKfs : undefined,
        }
      }
      return {
        ...c,
        label: nextLabel,
        durationMs: nextDur,
        staggerTicks: nextStagger,
        targetIds: frozenIds,
        colorTag: nextColorTag,
        startPatch: frozenPatch,
        endPatch: cloneCuePatch(frozenPatch),
      }
    })

    const maxClipEnd = nextClips.reduce(
      (acc, c) => Math.max(acc, c.startMs + c.durationMs),
      projectRef.current.durationMs,
    )
    const nextProj: ShowProject = {
      ...projectRef.current,
      durationMs: maxClipEnd,
      clips: nextClips,
    }
    projectRef.current = nextProj
    setProject(nextProj)
    scheduleAutoSaveProject(nextProj)
  }

  const handleStopBeatAnalysis = () => {
    beatAbortRef.current?.abort()
  }

  const handleAutoBeat = async () => {
    const curAudio = projectRef.current.audio
    if (!curAudio?.mediaKey) {
      onToast('请先导入配乐后再识别节拍')
      return
    }
    beatAbortRef.current?.abort()
    const ctrl = new AbortController()
    beatAbortRef.current = ctrl
    setBeatStatus('queued')
    setBeatPercent(0)
    setPartialBeats(null)

    try {
      let audioBuf =
        decodedAudioRef.current?.mediaKey === curAudio.mediaKey ? decodedAudioRef.current.buffer : null
      if (!audioBuf) {
        const url = hasBridge() ? schemeUrl('showmedia', curAudio.mediaKey) : ''
        if (!url) {
          setBeatStatus('failed')
          setPartialBeats(null)
          onToast('无法读取音频数据')
          return
        }
        const buf = await fetch(url).then((r) => r.arrayBuffer())
        if (ctrl.signal.aborted) {
          setBeatStatus('stopped')
          setPartialBeats(null)
          onToast('已停止分析节拍')
          return
        }
        const ctx = new AudioContext()
        try {
          audioBuf = await ctx.decodeAudioData(buf)
        } finally {
          await ctx.close()
        }
        decodedAudioRef.current = { mediaKey: curAudio.mediaKey, buffer: audioBuf }
      }

      let latestPct = 0
      const res = await detectAudioBeats(audioBuf, {
        gear: curAudio.beatGear ?? 1,
        signal: ctrl.signal,
        onProgress: (ev) => {
          if (beatAbortRef.current !== ctrl) return
          latestPct = ev.percent
          setBeatStatus(ev.status)
          setBeatPercent(ev.percent)
          if (ev.partialBeats) {
            setPartialBeats(ev.partialBeats)
          }
        },
      })
      if (beatAbortRef.current !== ctrl) return
      beatAbortRef.current = null
      setPartialBeats(null)

      if (res.status === 'completed' || res.status === 'partially_completed') {
        const latestProj = projectRef.current
        const latestAudio = latestProj.audio
        if (!latestAudio) return
        const gear: BeatGear = latestAudio.beatGear ?? 1
        const manual = latestAudio.manualBeats ?? []
        const merged = resampleBeatsByGear(res.rawBeats, gear, res.beatPhase, manual)
        const beatSource = manual.length > 0 ? 'mixed' : 'auto'
        pushHistory()
        const nextProj: ShowProject = {
          ...latestProj,
          bpm: res.bpm > 0 ? Math.round(res.bpm) : latestProj.bpm,
          audio: {
            ...latestAudio,
            rawBeats: res.rawBeats,
            beats: merged,
            beatGear: gear,
            beatPhase: res.beatPhase,
            beatSource,
            detectedBpm: res.bpm > 0 ? res.bpm : latestAudio.detectedBpm,
          },
        }
        projectRef.current = nextProj
        setProject(nextProj)
        scheduleAutoSaveProject(nextProj)
        setBeatStatus(res.status)
        setBeatPercent(res.status === 'completed' ? 100 : latestPct)
        if (res.status === 'completed') {
          const bpmText = res.bpm > 0 ? `（约 ${Math.round(res.bpm)} BPM）` : ''
          onToast(`已分析节拍，共 ${merged.length} 个踩点${bpmText}`)
        } else {
          onToast('节拍分析已部分完成')
        }
      } else if (res.status === 'stopped') {
        setBeatStatus('stopped')
        onToast('已停止分析节拍')
      } else {
        setBeatStatus('failed')
        onToast(res.message || '该音频无踩点可生成')
      }
    } catch {
      if (beatAbortRef.current === ctrl) {
        beatAbortRef.current = null
      }
      setPartialBeats(null)
      setBeatStatus('failed')
      onToast('踩点失败，请重试')
    }
  }

  const handleBeatGearChange = (gear: BeatGear) => {
    const latestProj = projectRef.current
    const curAudio = latestProj.audio
    if (!curAudio) return
    const raw = curAudio.rawBeats ?? []
    const manual = curAudio.manualBeats ?? []
    const beats = resampleBeatsByGear(raw, gear, curAudio.beatPhase ?? 0, manual)
    pushHistory()
    const nextProj: ShowProject = {
      ...latestProj,
      audio: {
        ...curAudio,
        beatGear: gear,
        beats,
      },
    }
    projectRef.current = nextProj
    setProject(nextProj)
    scheduleAutoSaveProject(nextProj)
  }

  const handleDeleteBeatAtMs = (ms: number) => {
    const latestProj = projectRef.current
    const curAudio = latestProj.audio
    if (!curAudio) return
    const offsetMs = curAudio.offsetMs ?? 0
    const relMs = Math.max(0, Math.round((ms - offsetMs) / 10) * 10)
    const nextManual = (curAudio.manualBeats ?? []).filter((t) => Math.abs(t - relMs) > 80)
    const nextRaw = (curAudio.rawBeats ?? []).filter((t) => Math.abs(t - relMs) > 80)
    const nextBeats = (curAudio.beats ?? []).filter((t) => Math.abs(t - relMs) > 80)
    const nextSource =
      nextManual.length > 0 && nextRaw.length > 0
        ? 'mixed'
        : nextRaw.length > 0
          ? 'auto'
          : nextManual.length > 0
            ? 'manual'
            : undefined
    pushHistory()
    const nextProj: ShowProject = {
      ...latestProj,
      audio: {
        ...curAudio,
        rawBeats: nextRaw,
        manualBeats: nextManual,
        beats: nextBeats,
        beatSource: nextSource,
      },
    }
    projectRef.current = nextProj
    setProject(nextProj)
    scheduleAutoSaveProject(nextProj)
    onToast('已删除踩点')
  }

  const handleAddOrToggleBeatAtMs = (ms: number, toggleIfNear = false) => {
    const latestProj = projectRef.current
    const curAudio = latestProj.audio
    if (!curAudio) {
      onToast('请先导入配乐后再添加踩点')
      return
    }
    const offsetMs = curAudio.offsetMs ?? 0
    const relMs = Math.max(0, Math.round((ms - offsetMs) / 10) * 10)
    if (toggleIfNear && (curAudio.beats ?? []).some((t) => Math.abs(t - relMs) <= 40)) {
      handleDeleteBeatAtMs(ms)
      return
    }
    const raw = curAudio.rawBeats ?? []
    const manual = [...(curAudio.manualBeats ?? [])]
    if (!manual.some((t) => Math.abs(t - relMs) < 35)) {
      manual.push(relMs)
      manual.sort((a, b) => a - b)
    }
    const gear: BeatGear = curAudio.beatGear ?? 1
    const phase = curAudio.beatPhase ?? 0
    const beats = resampleBeatsByGear(raw, gear, phase, manual)
    pushHistory()
    const nextProj: ShowProject = {
      ...latestProj,
      audio: {
        ...curAudio,
        manualBeats: manual,
        beats,
        beatGear: gear,
        beatSource: raw.length > 0 ? 'mixed' : 'manual',
      },
    }
    projectRef.current = nextProj
    setProject(nextProj)
    scheduleAutoSaveProject(nextProj)
    onToast('已添加踩点')
  }

  const handleClearBeats = () => {
    const latestProj = projectRef.current
    const curAudio = latestProj.audio
    if (!curAudio) return
    beatAbortRef.current?.abort()
    beatAbortRef.current = null
    pushHistory()
    const nextProj: ShowProject = {
      ...latestProj,
      audio: {
        ...curAudio,
        rawBeats: [],
        manualBeats: [],
        beats: [],
        beatSource: undefined,
      },
    }
    projectRef.current = nextProj
    setProject(nextProj)
    setBeatStatus('idle')
    setBeatPercent(0)
    setPartialBeats(null)
    scheduleAutoSaveProject(nextProj)
    onToast('已清空踩点')
  }

  const handleToggleMarkerAtMs = (ms: number, color: 'default' | 'alt') => {
    const tMs = Math.max(0, Math.round(ms / 10) * 10)
    const latestProj = projectRef.current
    const existing = latestProj.markers ?? []
    const hit = existing.find((m) => Math.abs(m.timeMs - tMs) <= 40)
    pushHistory()
    const nextMarkers = hit
      ? existing.filter((m) => m.id !== hit.id)
      : [
          ...existing,
          {
            id: `mk-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
            timeMs: tMs,
            color,
          },
        ].sort((a, b) => a.timeMs - b.timeMs)
    const nextProj: ShowProject = {
      ...latestProj,
      markers: nextMarkers,
    }
    projectRef.current = nextProj
    setProject(nextProj)
    scheduleAutoSaveProject(nextProj)
  }

  const handleJumpMarker = (dir: -1 | 1) => {
    const pts = [
      ...activeBeatsRef.current,
      ...timelineMarkersRef.current.map((m) => m.timeMs),
    ].sort((a, b) => a - b)
    if (pts.length === 0) return
    const cur = playheadRef.current
    let target: number | undefined
    if (dir > 0) {
      target = pts.find((t) => t > cur + 25)
    } else {
      for (let i = pts.length - 1; i >= 0; i--) {
        if (pts[i] < cur - 25) {
          target = pts[i]
          break
        }
      }
    }
    if (target !== undefined) {
      seekToMs(target, true, 'center')
    }
  }

  const alignClipToNearestBeat = (clip: TimelineClip) => {
    const beats = activeBeatsRef.current
    if (beats.length === 0) {
      onToast('暂无可用踩点')
      return
    }
    let bestIdx = 0
    let bestDiff = Math.abs(beats[0] - clip.startMs)
    for (let i = 1; i < beats.length; i++) {
      const d = Math.abs(beats[i] - clip.startMs)
      if (d < bestDiff) {
        bestDiff = d
        bestIdx = i
      }
    }
    const nextStart = beats[bestIdx]
    const origEnd = clip.startMs + clip.durationMs
    let nextDur = clip.durationMs
    if (bestIdx + 1 < beats.length) {
      let endIdx = bestIdx + 1
      let bestEndDiff = Math.abs(beats[endIdx] - origEnd)
      for (let i = bestIdx + 2; i < beats.length; i++) {
        const d = Math.abs(beats[i] - origEnd)
        if (d < bestEndDiff) {
          bestEndDiff = d
          endIdx = i
        }
      }
      nextDur = Math.max(10, beats[endIdx] - nextStart)
    }
    pushHistory()
    const nextClips = projectRef.current.clips.map((c) =>
      c.id !== clip.id
        ? c
        : {
            ...c,
            startMs: nextStart,
            durationMs: nextDur,
            keyframes: c.keyframes
              ? mergeKeyframesAtSameFrame(
                  c.keyframes.map((k) => ({
                    ...k,
                    offsetMs: Math.min(nextDur, k.offsetMs),
                  })),
                  0,
                )
              : undefined,
          },
    )
    const maxClipEnd = nextClips.reduce(
      (acc, c) => Math.max(acc, c.startMs + c.durationMs),
      projectRef.current.durationMs,
    )
    const nextProj: ShowProject = {
      ...projectRef.current,
      durationMs: maxClipEnd,
      clips: nextClips,
    }
    projectRef.current = nextProj
    setProject(nextProj)
    scheduleAutoSaveProject(nextProj)
    onToast('切片已对齐最近节拍')
  }

  const splitClipByBeats = (clip: TimelineClip) => {
    const inside = activeBeatsRef.current.filter(
      (b) => b > clip.startMs + 20 && b < clip.startMs + clip.durationMs - 20,
    )
    if (inside.length === 0) {
      onToast('切片区间内没有踩点')
      return
    }
    const bounds = [clip.startMs, ...inside, clip.startMs + clip.durationMs]
    const kfs = sortKeyframes(clip.keyframes)
    const nowSeq = Date.now()
    const segments: TimelineClip[] = []
    for (let i = 0; i < bounds.length - 1; i++) {
      const s = bounds[i]
      const e = bounds[i + 1]
      const segDur = Math.max(10, e - s)
      const relS = s - clip.startMs
      const relE = e - clip.startMs
      const segKfs = kfs
        .filter((k) => k.offsetMs >= relS && k.offsetMs <= relE)
        .map((k, ki) => ({
          ...k,
          id: i === 0 ? k.id : `kf-bt-${nowSeq}-${i}-${ki}`,
          offsetMs: Math.max(0, Math.min(segDur, k.offsetMs - relS)),
          patch: k.patch ? cloneCuePatch(k.patch) : undefined,
        }))
      segments.push({
        ...cloneClip(clip),
        id: i === 0 ? clip.id : `clip-${nowSeq}-${i}-${Math.floor(Math.random() * 1000)}`,
        startMs: s,
        durationMs: segDur,
        keyframes: segKfs.length > 0 ? segKfs : undefined,
      })
    }
    pushHistory()
    const nextProj: ShowProject = {
      ...projectRef.current,
      clips: projectRef.current.clips.flatMap((c) => (c.id === clip.id ? segments : [c])),
    }
    projectRef.current = nextProj
    setProject(nextProj)
    setSelectedClipIds(segments.map((s) => s.id))
    scheduleAutoSaveProject(nextProj)
    onToast(`已按节拍拆分为 ${segments.length} 段`)
  }

  handleBeatAddShortcutRef.current = () => handleAddOrToggleBeatAtMs(playheadRef.current, false)
  handleMarkerShortcutRef.current = (color) => handleToggleMarkerAtMs(playheadRef.current, color)
  handleJumpShortcutRef.current = (dir) => handleJumpMarker(dir)

  const handleSave = async () => {
    try {
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current)
        autoSaveTimerRef.current = null
      }
      pendingAutoSaveProjRef.current = null
      const toSave = buildSyncProject(projectRef.current)
      const saved = await ShowAPI.saveProject(toSave)
      projectRef.current = saved
      setProject(saved)
      syncProjectLive(saved)
      await refreshProjects(false)
      onToast('演出工程已保存')
    } catch (err) {
      onToast(err instanceof Error ? err.message : '保存失败')
    }
  }
  handleSaveRef.current = () => {
    void handleSave()
  }

  const startRenameProject = () => {
    setProjectNameDraft(projectRef.current.name)
    setRenamingProject(true)
  }

  const cancelRenameProject = () => {
    setRenamingProject(false)
    setProjectNameDraft('')
  }

  const commitRenameProject = async () => {
    if (!renamingProject) return
    const nextName = projectNameDraft.trim()
    setRenamingProject(false)
    if (!nextName || nextName === projectRef.current.name) return
    const updated: ShowProject = {
      ...projectRef.current,
      name: nextName,
    }
    projectRef.current = updated
    setProject(updated)
    setProjects((prev) => prev.map((p) => (p.id === updated.id ? { ...p, name: nextName } : p)))
    if (hasBridge()) {
      try {
        if (autoSaveTimerRef.current !== null) {
          window.clearTimeout(autoSaveTimerRef.current)
          autoSaveTimerRef.current = null
        }
        pendingAutoSaveProjRef.current = null
        const saved = await ShowAPI.saveProject(buildSyncProject(updated))
        projectRef.current = saved
        setProject(saved)
        syncProjectLive(saved)
        await refreshProjects(false)
      } catch (err) {
        onToast(err instanceof Error ? err.message : '保存名称失败')
        return
      }
    }
    onToast(`已命名为「${nextName}」`)
  }

  const startRenameTrack = (trackId: string, curName: string) => {
    cancelTrackRenameRef.current = false
    setRenamingTrackId(trackId)
    setTrackNameDraft(curName)
  }

  const cancelTrackRename = () => {
    cancelTrackRenameRef.current = true
    setRenamingTrackId('')
    setTrackNameDraft('')
  }

  const commitTrackRename = (trackId: string, rawName: string) => {
    if (cancelTrackRenameRef.current) {
      cancelTrackRenameRef.current = false
      return
    }
    setRenamingTrackId('')
    const nextName = rawName.trim()
    const cur = projectRef.current
    const existing = cur.tracks.find((t) => t.id === trackId)
    if (!existing || !nextName || nextName === existing.name) return
    pushHistory()
    const nextProj: ShowProject = {
      ...cur,
      tracks: cur.tracks.map((t) => (t.id === trackId ? { ...t, name: nextName } : t)),
    }
    projectRef.current = nextProj
    setProject(nextProj)
    scheduleAutoSaveProject(nextProj)
    onToast(`轨道已命名为「${nextName}」`)
  }

  const handleExportProject = async () => {
    if (!hasBridge()) {
      onToast('仅桌面端支持导出')
      return
    }
    try {
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current)
        autoSaveTimerRef.current = null
      }
      pendingAutoSaveProjRef.current = null
      const toExport = buildSyncProject(projectRef.current)
      const exportedPath = await ShowAPI.exportProject(toExport)
      if (!exportedPath) return
      const fileName = exportedPath.split(/[/\\]/).pop() || exportedPath
      onToast(`已导出演出：${fileName}`)
    } catch (err) {
      onToast(err instanceof Error ? err.message : '导出失败')
    }
  }

  const applyImportedProject = async (imported: ShowProject, showToast = true) => {
    hasExplicitProjectRef.current = true
    beatAbortRef.current?.abort()
    beatAbortRef.current = null
    setBeatStatus('idle')
    setBeatPercent(0)
    setPartialBeats(null)
    setRenamingProject(false)
    setRenamingTrackId('')
    projectRef.current = imported
    setProject(imported)
    setSelectedClipIds([])
    setKfEditClipId('')
    undoStackRef.current.length = 0
    redoStackRef.current.length = 0
    setHistoryMeta({ undo: 0, redo: 0 })
    syncProjectLive(imported)
    await refreshProjects(false)
    if (showToast) {
      onToast(`已导入演出：${imported.name}`)
    }
  }

  useEffect(() => {
    if (!importedProjectSignal || importedProjectSignal.seq === appliedImportSeqRef.current) return
    appliedImportSeqRef.current = importedProjectSignal.seq
    void applyImportedProject(importedProjectSignal.project, false)
  }, [importedProjectSignal])

  const handleImportProject = async () => {
    if (!hasBridge()) {
      onToast('仅桌面端支持导入')
      return
    }
    try {
      const imported = await ShowAPI.importProject()
      if (!imported) return
      await applyImportedProject(imported, true)
    } catch (err) {
      onToast(err instanceof Error ? err.message : '导入失败')
    }
  }

  const handleTogglePlay = async () => {
    if (playBusyRef.current) return
    setPreviewMode('timeline')
    if (playback?.playing) {
      if (audioRef.current && !audioRef.current.paused) {
        audioRef.current.pause()
      }
      try {
        await ShowAPI.pause()
      } catch (err) {
        onToast(err instanceof Error ? err.message : '暂停失败')
      }
      return
    }

    playBusyRef.current = true
    setPlayBusy(true)
    try {
      const resumeMs = playheadRef.current >= project.durationMs ? 0 : playheadRef.current
      await ShowAPI.syncProject(buildSyncProject(project))
      if (resumeMs > 0 || (playback?.timeMs ?? 0) !== resumeMs) {
        await ShowAPI.seek(resumeMs)
      }
      await ShowAPI.play()
      if (audioRef.current && project.audio?.mediaKey) {
        audioRef.current.currentTime = Math.max(0, resumeMs - (project.audio.offsetMs || 0)) / 1000
        void audioRef.current.play().catch(() => {})
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : '播放失败')
    } finally {
      playBusyRef.current = false
      setPlayBusy(false)
    }
  }
  handleTogglePlayRef.current = () => {
    void handleTogglePlay()
  }

  const handleStop = () => {
    if (audioRef.current) {
      audioRef.current.pause()
      audioRef.current.currentTime = 0
    }
    setPlayheadMs(0)
    applyPlayheadDOM(0)
    scrollPlayheadIntoView(0, 'follow')
    void ShowAPI.stop().catch((err) => {
      onToast(err instanceof Error ? err.message : '停止失败')
    })
  }

  const handlePickAudio = async () => {
    try {
      const meta = await ShowAPI.pickAudio()
      if (!meta) return
      setProject((prev) => ({
        ...prev,
        audio: { ...meta, volume: prev.audio?.volume ?? 1 },
      }))
      onToast(`已导入音频 ${meta.fileName}`)
    } catch (err) {
      onToast(err instanceof Error ? err.message : '导入音频失败')
    }
  }

  const audioUrl =
    project.audio?.mediaKey && hasBridge() ? schemeUrl('showmedia', project.audio.mediaKey) : ''

  timelineActionsRef.current = {
    seekToMs,
    bindSelectedToTrack,
    addSceneClipToTrack,
    deleteTrack,
    onSelectedIdsChange,
    onToast,
    toggleTrackMute: (trackId: string) => {
      pushHistory()
      const cur = projectRef.current
      const nextProj: ShowProject = {
        ...cur,
        tracks: cur.tracks.map((x) => (x.id === trackId ? { ...x, muted: !x.muted } : x)),
      }
      setProject(nextProj)
      syncProjectLive(nextProj)
    },
    captureLaneGeometry,
    collectSnapTargets,
    startRenameTrack,
    commitTrackRename,
    cancelTrackRename,
  }

  const timelineContent = useMemo(
    () => {
      const visibleBeats: { ms: number; x: number; manual: boolean }[] = []
      for (const b of activeBeats) {
        const bx = (b / 1000) * pxPerSec
        if (bx >= viewRange.startPx && bx <= viewRange.endPx) {
          visibleBeats.push({ ms: b, x: bx, manual: manualBeatSet.has(b) })
        }
      }
      const visibleMarkers: { mk: TimelineMarker; x: number }[] = []
      for (const mk of timelineMarkers) {
        const mx = (mk.timeMs / 1000) * pxPerSec
        if (mx >= viewRange.startPx && mx <= viewRange.endPx) {
          visibleMarkers.push({ mk, x: mx })
        }
      }
      return (
        <>
          <div className="mk-ruler-row" style={{ minWidth: timelineWidth + 216 }}>
            <div className="mk-ruler-corner" />
            <div
              className="mk-ruler-lane"
              style={{ width: timelineWidth }}
              onMouseDown={(e) => {
                if (e.button !== 0) return
                e.preventDefault()
                lastPointerRef.current = { x: e.clientX, y: e.clientY }
                scrubbingRef.current = { mode: 'timeline', el: e.currentTarget }
                const rect = e.currentTarget.getBoundingClientRect()
                timelineActionsRef.current.seekToMs(((e.clientX - rect.left) / pxPerSec) * 1000, true)
              }}
              onContextMenu={(e) => {
                e.preventDefault()
                e.stopPropagation()
                const rect = e.currentTarget.getBoundingClientRect()
                const clickMs = Math.max(0, Math.round((((e.clientX - rect.left) / pxPerSec) * 1000) / 10) * 10)
                setCtxMenu({
                  x: e.clientX,
                  y: e.clientY,
                  kind: 'ruler',
                  trackId: '',
                  clickMs,
                })
              }}
            >
              {rulerTicks.map((t) => (
                <div key={t.sec} className="mk-ruler-tick tabular" style={{ left: t.x }}>
                  <span>{t.label}</span>
                </div>
              ))}
              {visibleBeats.map((b) => (
                <div
                  key={`bt-${b.ms}`}
                  className={`mk-beat-dot ${b.manual ? 'manual' : ''}`}
                  style={{ left: b.x }}
                  title={`踩点 ${formatMs(b.ms)}`}
                  onMouseDown={(e) => {
                    if (e.button !== 0) return
                    e.stopPropagation()
                    timelineActionsRef.current.seekToMs(b.ms, true)
                  }}
                />
              ))}
              {visibleMarkers.map(({ mk, x }) => (
                <div
                  key={mk.id}
                  className={`mk-time-marker ${mk.color === 'alt' ? 'alt' : ''}`}
                  style={{ left: x }}
                  title={`标记 ${formatMs(mk.timeMs)}`}
                  onMouseDown={(e) => {
                    if (e.button !== 0) return
                    e.stopPropagation()
                    timelineActionsRef.current.seekToMs(mk.timeMs, true)
                  }}
                />
              ))}
              <div ref={rulerPlayheadRef} className="mk-playhead mk-playhead-x">
                <div className="mk-playhead-cap" />
              </div>
            </div>
          </div>

          <div ref={tracksBodyRef} className="mk-tracks-body" style={{ minWidth: timelineWidth + 216 }}>
            {visibleBeats.map((b) => (
              <div
                key={`bl-${b.ms}`}
                className={`mk-beat-line ${b.manual ? 'manual' : ''}`}
                style={{ left: 216 + b.x }}
              />
            ))}
            <div ref={tracksPlayheadRef} className="mk-playhead mk-playhead-x mk-tracks-playhead" />
          <div ref={dropPreviewRef} className="mk-drop-preview" style={{ display: 'none' }}>
            <span ref={dropPreviewLabelRef} />
          </div>

          <div
            ref={ghostTrackTopRef}
            className="mk-ghost-track"
            style={{ minWidth: timelineWidth + 216 }}
          >
            <div className="mk-ghost-track-meta">
              <Plus size={12} strokeWidth={1.75} />
              <span ref={ghostTrackTopLabelRef}>松手新建灯具轨（上方）</span>
            </div>
            <div className="mk-ghost-track-lane" style={{ width: timelineWidth, backgroundSize: `${pxPerSec}px 100%` }} />
          </div>

          {project.tracks.map((tr) => {
            const boundCount = tr.targetIds?.length ?? 0
            const trackClips = clipsByTrack.get(tr.id) ?? []
            return (
              <div
                key={tr.id}
                className="mk-track-row"
                style={{ minWidth: timelineWidth + 216 }}
              >
                <div
                  className={`mk-track-meta ${activeTrackId === tr.id ? 'active-track' : ''}`}
                  onClick={() => setActiveTrackId(tr.id)}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    setActiveTrackId(tr.id)
                    setCtxMenu({
                      x: e.clientX,
                      y: e.clientY,
                      kind: 'track',
                      trackId: tr.id,
                      clickMs: playheadRef.current,
                    })
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                    {renamingTrackId === tr.id ? (
                      <input
                        className="mk-input"
                        autoFocus
                        value={trackNameDraft}
                        onChange={(e) => setTrackNameDraft(e.target.value)}
                        onClick={(e) => e.stopPropagation()}
                        onMouseDown={(e) => e.stopPropagation()}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            timelineActionsRef.current.commitTrackRename(tr.id, trackNameDraft)
                          } else if (e.key === 'Escape') {
                            e.preventDefault()
                            timelineActionsRef.current.cancelTrackRename()
                          }
                        }}
                        onBlur={() => timelineActionsRef.current.commitTrackRename(tr.id, trackNameDraft)}
                        style={{ flex: 1, minWidth: 0, height: 20, fontSize: 11, padding: '0 5px' }}
                      />
                    ) : (
                      <span
                        title="双击重命名轨道"
                        onDoubleClick={(e) => {
                          e.stopPropagation()
                          timelineActionsRef.current.startRenameTrack(tr.id, tr.name)
                        }}
                        style={{
                          fontSize: 11.5,
                          fontWeight: 500,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          cursor: 'text',
                        }}
                      >
                        {tr.name}
                      </span>
                    )}
                    {tr.kind === 'fixture' && (
                      <button
                        type="button"
                        className="mk-btn sm"
                        style={{ height: 18, padding: '0 5px', fontSize: 10 }}
                        onClick={(e) => {
                          e.stopPropagation()
                          if (tr.targetIds && tr.targetIds.length > 0) {
                            timelineActionsRef.current.onSelectedIdsChange([...tr.targetIds])
                            timelineActionsRef.current.onToast(`已选中 ${tr.targetIds.length} 盏轨道绑定灯具`)
                          }
                        }}
                      >
                        {boundCount} 盏
                      </button>
                    )}
                  </div>

                  <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                    {tr.kind === 'fixture' ? (
                      <button
                        type="button"
                        className="mk-btn sm"
                        onClick={(e) => {
                          e.stopPropagation()
                          timelineActionsRef.current.bindSelectedToTrack(tr.id)
                        }}
                      >
                        <Link2 size={11} strokeWidth={1.5} />
                        绑定已选
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="mk-btn sm"
                        onClick={(e) => {
                          e.stopPropagation()
                          timelineActionsRef.current.addSceneClipToTrack(tr.id)
                        }}
                      >
                        <Plus size={11} strokeWidth={1.75} />
                        快照
                      </button>
                    )}
                    <button
                      type="button"
                      className={`mk-btn sm ${tr.muted ? 'danger' : ''}`}
                      onClick={(e) => {
                        e.stopPropagation()
                        timelineActionsRef.current.toggleTrackMute(tr.id)
                      }}
                    >
                      {tr.muted ? '已静音' : '静音'}
                    </button>
                    <button
                      type="button"
                      className="mk-btn sm danger"
                      title="删除轨道"
                      style={{ padding: '0 6px', marginLeft: 'auto' }}
                      onClick={(e) => {
                        e.stopPropagation()
                        timelineActionsRef.current.deleteTrack(tr.id)
                      }}
                    >
                      <Trash2 size={12} strokeWidth={1.5} />
                    </button>
                  </div>
                </div>

                <div
                  className="mk-track-lane"
                  data-track-lane-id={tr.id}
                  data-track-kind={tr.kind}
                  style={{ width: timelineWidth, backgroundSize: `${pxPerSec}px 100%` }}
                  onMouseDown={(e) => {
                    if (e.button !== 0) return
                    setActiveTrackId(tr.id)
                    lastPointerRef.current = { x: e.clientX, y: e.clientY }
                    const scroller = tracksScrollRef.current
                    const { scrollerRect, bodyOriginY, lanes } = timelineActionsRef.current.captureLaneGeometry()
                    const trackRows = new Map<string, { top: number; bottom: number }>()
                    for (const lane of lanes) {
                      trackRows.set(lane.id, {
                        top: bodyOriginY + lane.top + 6,
                        bottom: bodyOriginY + lane.bottom - 6,
                      })
                    }
                    marqueeRef.current = {
                      startClientX: e.clientX,
                      startClientY: e.clientY,
                      startContentX: scrollerRect && scroller ? e.clientX - scrollerRect.left + scroller.scrollLeft : 0,
                      startContentY: scrollerRect && scroller ? e.clientY - scrollerRect.top + scroller.scrollTop : 0,
                      curClientX: e.clientX,
                      curClientY: e.clientY,
                      laneEl: e.currentTarget,
                      additive: e.ctrlKey || e.metaKey || e.shiftKey,
                      active: false,
                      rafPending: false,
                      scrollerRect,
                      bodyOriginY,
                      trackRows,
                      hoveredIds: new Set<string>(),
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    const rect = e.currentTarget.getBoundingClientRect()
                    const clickMs = Math.max(0, Math.round((((e.clientX - rect.left) / pxPerSec) * 1000) / 10) * 10)
                    setActiveTrackId(tr.id)
                    setCtxMenu({
                      x: e.clientX,
                      y: e.clientY,
                      kind: 'lane',
                      trackId: tr.id,
                      clickMs,
                    })
                  }}
                >
                  {trackClips.map(({ clip: c, sortedKfs }) => {
                    const left = (c.startMs / 1000) * pxPerSec
                    const width = Math.max(3, (c.durationMs / 1000) * pxPerSec)
                    const clipRight = left + width
                    const isSelected = selectedClipSet.has(c.id)
                    if (clipRight < viewRange.startPx || left > viewRange.endPx) {
                      if (!isSelected && c.id !== kfEditClipId) return null
                    }
                    const isCompact = width < 28
                    const isMicro = width < 12
                    const isLocked = c.kind === 'patch' && c.locked !== false
                    return (
                      <div
                        key={c.id}
                        data-clip-id={c.id}
                        className={`mk-clip ${c.kind === 'scene' ? 'scene' : ''} ${
                          isSelected ? 'selected' : ''
                        } ${sortedKfs.length > 0 ? 'has-kf' : ''} ${
                          isCompact ? 'compact' : ''
                        } ${isMicro ? 'micro' : ''}`}
                        style={{
                          left,
                          width,
                          borderColor: c.colorTag || undefined,
                        }}
                        onMouseDown={(e) => {
                          if (e.button !== 0) return
                          e.stopPropagation()
                          let nextIds = selectedClipIdsRef.current
                          if (e.ctrlKey || e.metaKey || e.shiftKey) {
                            nextIds = nextIds.includes(c.id)
                              ? nextIds.filter((x) => x !== c.id)
                              : [...nextIds, c.id]
                            setSelectedClipIds(nextIds)
                          } else if (!nextIds.includes(c.id)) {
                            nextIds = [c.id]
                            setSelectedClipIds(nextIds)
                          }
                          setActiveTrackId(c.trackId)
                          setPreviewMode('timeline')
                          const dragIds = nextIds.includes(c.id) ? nextIds : [c.id]
                          const dragClips = projectRef.current.clips.filter((cl) => dragIds.includes(cl.id))
                          const canSwitchTrack =
                            dragClips.length > 0 && dragClips.every((cl) => cl.trackId === c.trackId)
                          lastPointerRef.current = { x: e.clientX, y: e.clientY }
                          const { scrollerRect, bodyOriginY, lanes } = timelineActionsRef.current.captureLaneGeometry()
                          const originLane = lanes.find((l) => l.id === c.trackId)
                          const originRowEl = e.currentTarget.closest<HTMLElement>('.mk-track-row')
                          if (canSwitchTrack && originRowEl) {
                            originRowEl.classList.add('has-dragging-clip')
                          }
                          dragClipRef.current = {
                            primaryId: c.id,
                            kind: c.kind,
                            mode: 'move',
                            originX: e.clientX,
                            originY: e.clientY,
                            originScrollLeft: tracksScrollRef.current?.scrollLeft ?? 0,
                            originTrackId: c.trackId,
                            items: dragClips.map((cl) => ({
                              id: cl.id,
                              trackId: cl.trackId,
                              startMs: cl.startMs,
                              durationMs: cl.durationMs,
                              el: tracksScrollRef.current?.querySelector<HTMLElement>(
                                `[data-clip-id="${cl.id}"]`,
                              ) ?? null,
                            })),
                            lastDtMs: 0,
                            lastTargetTrackId: c.trackId,
                            lastStartMs: c.startMs,
                            lastDurationMs: c.durationMs,
                            rafPending: false,
                            snapTargets: timelineActionsRef.current.collectSnapTargets(new Set(dragIds)),
                            originRowEl: canSwitchTrack ? originRowEl : null,
                            scrollerRect,
                            bodyOriginY,
                            originLaneTop: originLane ? originLane.top : 0,
                            lanes,
                            canSwitchTrack,
                            ghostTrack: 'none',
                            appliedGhostTrack: 'none',
                          }
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault()
                          e.stopPropagation()
                          if (!selectedClipIdsRef.current.includes(c.id)) {
                            setSelectedClipIds([c.id])
                          }
                          setActiveTrackId(c.trackId)
                          setCtxMenu({
                            x: e.clientX,
                            y: e.clientY,
                            kind: 'clip',
                            trackId: c.trackId,
                            clipId: c.id,
                            clickMs: playheadRef.current,
                          })
                        }}
                      >
                        <div
                          className="mk-clip-handle-left"
                          onMouseDown={(e) => {
                            if (e.button !== 0) return
                            e.stopPropagation()
                            setSelectedClipIds([c.id])
                            lastPointerRef.current = { x: e.clientX, y: e.clientY }
                            dragClipRef.current = {
                              primaryId: c.id,
                              kind: c.kind,
                              mode: 'resize-left',
                              originX: e.clientX,
                              originY: e.clientY,
                              originScrollLeft: tracksScrollRef.current?.scrollLeft ?? 0,
                              originTrackId: c.trackId,
                              items: [
                                {
                                  id: c.id,
                                  trackId: c.trackId,
                                  startMs: c.startMs,
                                  durationMs: c.durationMs,
                                  el: tracksScrollRef.current?.querySelector<HTMLElement>(
                                    `[data-clip-id="${c.id}"]`,
                                  ) ?? null,
                                },
                              ],
                              lastDtMs: 0,
                              lastTargetTrackId: c.trackId,
                              lastStartMs: c.startMs,
                              lastDurationMs: c.durationMs,
                              rafPending: false,
                              snapTargets: timelineActionsRef.current.collectSnapTargets(new Set([c.id])),
                              originRowEl: null,
                              scrollerRect: null,
                              bodyOriginY: 24,
                              originLaneTop: 0,
                              lanes: [],
                              canSwitchTrack: false,
                              ghostTrack: 'none',
                              appliedGhostTrack: 'none',
                            }
                          }}
                        />
                        <div className="mk-clip-body">
                          {isLocked && (
                            <Lock size={10} strokeWidth={1.7} style={{ flexShrink: 0, marginRight: 4, opacity: 0.85 }} />
                          )}
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {c.label}
                          </span>
                        </div>
                        {sortedKfs.map((kf) => {
                          const pct =
                            c.durationMs > 0
                              ? Math.max(0, Math.min(100, (kf.offsetMs / c.durationMs) * 100))
                              : 0
                          const isAtPlayhead =
                            Math.abs(c.startMs + kf.offsetMs - playheadMs) <= KEYFRAME_HIT_TOLERANCE_MS
                          const kfTitle = `${formatMs(c.startMs + kf.offsetMs)} · ${summarizeKeyframeElements(kf.patch)}`
                          return (
                            <span
                              key={kf.id}
                              className={`mk-kf-diamond ${isAtPlayhead ? 'active' : ''}`}
                              style={{ left: `${pct}%` }}
                              title={kfTitle}
                              onMouseDown={(e) => {
                                if (e.button !== 0) return
                                e.stopPropagation()
                                setSelectedClipIds([c.id])
                                setActiveTrackId(c.trackId)
                                setPreviewMode('timeline')
                                lastPointerRef.current = { x: e.clientX, y: e.clientY }
                                e.currentTarget.classList.add('is-dragging')
                                dragKeyframeRef.current = {
                                  clipId: c.id,
                                  kfId: kf.id,
                                  el: e.currentTarget,
                                  originX: e.clientX,
                                  originScrollLeft: tracksScrollRef.current?.scrollLeft ?? 0,
                                  originOffsetMs: kf.offsetMs,
                                  durationMs: c.durationMs,
                                  clipStartMs: c.startMs,
                                  lastOffsetMs: kf.offsetMs,
                                  moved: false,
                                  rafPending: false,
                                  snapTargets: timelineActionsRef.current.collectSnapTargets(undefined, `${c.id}:${kf.id}`),
                                }
                              }}
                            />
                          )
                        })}
                        <div
                          className="mk-clip-handle"
                          onMouseDown={(e) => {
                            if (e.button !== 0) return
                            e.stopPropagation()
                            setSelectedClipIds([c.id])
                            lastPointerRef.current = { x: e.clientX, y: e.clientY }
                            dragClipRef.current = {
                              primaryId: c.id,
                              kind: c.kind,
                              mode: 'resize',
                              originX: e.clientX,
                              originY: e.clientY,
                              originScrollLeft: tracksScrollRef.current?.scrollLeft ?? 0,
                              originTrackId: c.trackId,
                              items: [
                                {
                                  id: c.id,
                                  trackId: c.trackId,
                                  startMs: c.startMs,
                                  durationMs: c.durationMs,
                                  el: tracksScrollRef.current?.querySelector<HTMLElement>(
                                    `[data-clip-id="${c.id}"]`,
                                  ) ?? null,
                                },
                              ],
                              lastDtMs: 0,
                              lastTargetTrackId: c.trackId,
                              lastStartMs: c.startMs,
                              lastDurationMs: c.durationMs,
                              rafPending: false,
                              snapTargets: timelineActionsRef.current.collectSnapTargets(new Set([c.id])),
                              originRowEl: null,
                              scrollerRect: null,
                              bodyOriginY: 24,
                              originLaneTop: 0,
                              lanes: [],
                              canSwitchTrack: false,
                              ghostTrack: 'none',
                              appliedGhostTrack: 'none',
                            }
                          }}
                        />
                      </div>
                    )
                  })}
                </div>
              </div>
            )
          })}

          <div
            ref={ghostTrackBottomRef}
            className="mk-ghost-track"
            style={{ minWidth: timelineWidth + 216 }}
          >
            <div className="mk-ghost-track-meta">
              <Plus size={12} strokeWidth={1.75} />
              <span ref={ghostTrackBottomLabelRef}>松手新建灯具轨（下方）</span>
            </div>
            <div className="mk-ghost-track-lane" style={{ width: timelineWidth, backgroundSize: `${pxPerSec}px 100%` }} />
          </div>
        </div>
      </>
    )
    },
    [
      project.tracks,
      clipsByTrack,
      rulerTicks,
      timelineWidth,
      pxPerSec,
      viewRange,
      selectedClipSet,
      activeTrackId,
      kfEditClipId,
      playheadMs,
      activeBeats,
      manualBeatSet,
      timelineMarkers,
      renamingTrackId,
      trackNameDraft,
    ],
  )

  const elementKeyframes = useMemo<ElementKeyframeControls | null>(() => {
    const target =
      kfEditClip ?? (selectedClip && selectedClip.kind === 'patch' ? selectedClip : null)
    if (!target) return null
    const sorted = sortKeyframes(target.keyframes)
    const localMs = Math.max(
      0,
      Math.min(target.durationMs, Math.round((playheadMs - target.startMs) / 10) * 10),
    )
    const hit = sorted.find((k) => Math.abs(k.offsetMs - localMs) <= KEYFRAME_HIT_TOLERANCE_MS)
    const activeKeys = new Set<CuePatchKey>()
    if (hit?.patch) {
      for (const k of Object.keys(hit.patch) as CuePatchKey[]) {
        if (hit.patch[k] !== undefined) activeKeys.add(k)
      }
    }
    const animatedKeys = collectAnimatedPatchKeys(sorted)
    const clipId = target.id
    return {
      clipId,
      activeKeys,
      animatedKeys,
      onToggleElementKeyframe: (keys) => toggleElementKeyframeRef.current(clipId, keys),
    }
  }, [kfEditClip, selectedClip, playheadMs])

  return (
    <div ref={rootRef} className="mk-show-nle">
      {audioUrl && <audio ref={audioRef} src={audioUrl} preload="auto" style={{ display: 'none' }} />}

      {/* Project & Preview Mode Header */}
      <div className="mk-bar" style={{ flexShrink: 0 }}>
        {renamingProject ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <input
              className="mk-input"
              autoFocus
              value={projectNameDraft}
              placeholder="输入演出名称"
              onChange={(e) => setProjectNameDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  void commitRenameProject()
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  cancelRenameProject()
                }
              }}
              onBlur={() => void commitRenameProject()}
              style={{ width: 170, height: 26, fontSize: 12 }}
            />
            <button
              type="button"
              className="mk-btn sm primary"
              title="确认命名"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void commitRenameProject()}
            >
              <Check size={13} strokeWidth={1.75} />
            </button>
            <button
              type="button"
              className="mk-btn sm"
              title="取消"
              onMouseDown={(e) => e.preventDefault()}
              onClick={cancelRenameProject}
            >
              <X size={13} strokeWidth={1.75} />
            </button>
          </div>
        ) : (
          <>
            <select
              className="mk-select"
              value={project.id}
              onChange={(e) => {
                const found = projects.find((p) => p.id === e.target.value)
                if (found) {
                  hasExplicitProjectRef.current = true
                  beatAbortRef.current?.abort()
                  beatAbortRef.current = null
                  setBeatStatus('idle')
                  setBeatPercent(0)
                  setPartialBeats(null)
                  setRenamingTrackId('')
                  setProject(found)
                  setSelectedClipIds([])
                  undoStackRef.current.length = 0
                  redoStackRef.current.length = 0
                  setHistoryMeta({ undo: 0, redo: 0 })
                  syncProjectLive(found)
                }
              }}
              style={{ minWidth: 150 }}
            >
              {!projects.some((p) => p.id === project.id) && (
                <option value={project.id}>{project.name}</option>
              )}
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="mk-btn sm"
              title="重命名当前工程"
              onClick={startRenameProject}
            >
              <Pencil size={12} strokeWidth={1.5} />
              {COPY.show.renameProject}
            </button>
          </>
        )}
        <button
          type="button"
          className="mk-btn sm"
          onClick={() => {
            hasExplicitProjectRef.current = true
            beatAbortRef.current?.abort()
            beatAbortRef.current = null
            setBeatStatus('idle')
            setBeatPercent(0)
            setPartialBeats(null)
            setRenamingProject(false)
            setRenamingTrackId('')
            const fresh = makeDefaultProject(effectiveStageId, activeSceneName)
            setProject(fresh)
            setSelectedClipIds([])
            undoStackRef.current.length = 0
            redoStackRef.current.length = 0
            setHistoryMeta({ undo: 0, redo: 0 })
            syncProjectLive(fresh)
          }}
        >
          <Plus size={13} strokeWidth={1.5} />
          {COPY.show.newProject}
        </button>
        <button type="button" className="mk-btn sm" onClick={handleSave}>
          <Save size={13} strokeWidth={1.5} />
          {COPY.show.saveProject}
        </button>
        <button type="button" className="mk-btn sm" onClick={() => void handleImportProject()}>
          <Upload size={13} strokeWidth={1.5} />
          {COPY.show.importProject}
        </button>
        <button type="button" className="mk-btn sm" onClick={() => void handleExportProject()}>
          <Download size={13} strokeWidth={1.5} />
          {COPY.show.exportProject}
        </button>
        <button type="button" className="mk-btn sm" onClick={handlePickAudio}>
          <FileAudio size={13} strokeWidth={1.5} />
          {COPY.show.importAudio}
        </button>
        <button
          type="button"
          className="mk-btn sm"
          disabled={historyMeta.undo === 0}
          onClick={undo}
          title="撤销 (Ctrl+Z)"
        >
          <Undo2 size={13} strokeWidth={1.5} />
        </button>
        <button
          type="button"
          className="mk-btn sm"
          disabled={historyMeta.redo === 0}
          onClick={redo}
          title="恢复 (Ctrl+X)"
        >
          <Redo2 size={13} strokeWidth={1.5} />
        </button>

        <div style={{ display: 'flex', gap: 8, marginLeft: 'auto', alignItems: 'center' }}>
          <div className="mk-segmented">
            <button
              type="button"
              className={`mk-btn sm ${previewMode === 'timeline' ? 'active' : ''}`}
              onClick={() => setPreviewMode('timeline')}
            >
              时间轴预览
            </button>
            <button
              type="button"
              className={`mk-btn sm ${previewMode === 'staging' ? 'active' : ''}`}
              onClick={() => setPreviewMode('staging')}
            >
              调灯预览
            </button>
          </div>
          <span className="mk-pill ok">实时引擎</span>
        </div>
      </div>

      {/* Upper Split: Top-Left Fixture Selector + Staging Workbench | Top-Right 3D Stage Preview */}
      <div ref={upperRef} className="mk-show-upper" style={{ height: `${upperPct}%` }}>
        <div style={{ width: `${leftPct}%`, minWidth: 340, height: '100%' }}>
          <ShowStagingPanel
            fixtures={availableFixtures}
            players={snapshot?.players ?? []}
            selectedIds={selectedIds}
            onSelectedIdsChange={(ids) => {
              onSelectedIdsChange(ids)
              if (selectedClip?.kind === 'patch' && !kfEditClip && ids.length > 0) {
                autoSaveSelectedClip({ ids })
              }
              if (!playback?.playing) setPreviewMode('staging')
            }}
            draft={draft}
            onDraftChange={(patch) => {
              const next = { ...draftRef.current, ...patch }
              draftRef.current = next
              setDraft(next)
              if (kfEditClip) {
                const localMs = Math.max(
                  0,
                  Math.min(
                    kfEditClip.durationMs,
                    Math.round((playheadRef.current - kfEditClip.startMs) / 10) * 10,
                  ),
                )
                const normalized = normalizePatchForTargets(next, kfEditClip.targetIds ?? [])
                const changedKeys = Object.keys(patch) as CuePatchKey[]
                const partial = pickPatchKeys(normalized, changedKeys)
                upsertClipKeyframeFields(kfEditClip.id, localMs, partial, true)
                if (!playback?.playing) setPreviewMode('timeline')
                return
              }
              if (selectedClip?.kind === 'patch') {
                const hasKfs = (selectedClip.keyframes?.length ?? 0) > 0
                autoSaveSelectedClip({ patch: next, changedPatch: patch })
                if (!playback?.playing) {
                  setPreviewMode(hasKfs ? 'timeline' : 'staging')
                }
                return
              }
              if (!playback?.playing) setPreviewMode('staging')
            }}
            onResetDraft={() => {
              const next = createDefaultDraftPatch()
              draftRef.current = next
              setDraft(next)
              if (!selectedClip) {
                draftLabelRef.current = ''
                setDraftLabel('')
              }
              if (kfEditClip) {
                const localMs = Math.max(
                  0,
                  Math.min(kfEditClip.durationMs, Math.round((playheadMs - kfEditClip.startMs) / 10) * 10),
                )
                upsertClipKeyframe(kfEditClip.id, localMs, next)
                if (!playback?.playing) setPreviewMode('timeline')
                return
              }
              if (selectedClip?.kind === 'patch') {
                autoSaveSelectedClip({ patch: next })
              }
              if (!playback?.playing) setPreviewMode('staging')
            }}
            onPickFromLive={() => {
              const firstId = selectedIds[0]
              const f = availableFixtures.find((x) => x.id === firstId)
              if (!f) {
                onToast('请先选中一盏灯具')
                return
              }
              const live = liveFrameBus.getLatestUdpState(f.id) ?? f.state
              const picked = cuePatchFromLightingState(live)
              draftRef.current = picked
              setDraft(picked)
              if (kfEditClip) {
                const localMs = Math.max(
                  0,
                  Math.min(kfEditClip.durationMs, Math.round((playheadRef.current - kfEditClip.startMs) / 10) * 10),
                )
                upsertClipKeyframe(kfEditClip.id, localMs, picked)
                setPreviewMode('timeline')
                onToast(`已从 ${f.name} 吸取并写入关键帧`)
                return
              }
              if (selectedClip?.kind === 'patch') {
                autoSaveSelectedClip({ patch: picked })
                setPreviewMode('staging')
                onToast(`已从 ${f.name} 吸取并更新切片`)
                return
              }
              setPreviewMode('staging')
              onToast(`已从 ${f.name} 吸取当前状态`)
            }}
            keyframeEdit={
              kfEditClip
                ? {
                    clipLabel: kfEditClip.label,
                    offsetMs: Math.max(
                      0,
                      Math.min(
                        kfEditClip.durationMs,
                        Math.round((playheadMs - kfEditClip.startMs) / 10) * 10,
                      ),
                    ),
                    onExit: () => setKfEditClipId(''),
                  }
                : null
            }
            editingClip={
              selectedClip && selectedClip.kind === 'patch'
                ? (() => {
                    const clipTargetIds =
                      selectedClip.targetIds && selectedClip.targetIds.length > 0
                        ? selectedClip.targetIds
                        : project.tracks.find((t) => t.id === selectedClip.trackId)?.targetIds ?? []
                    const firstFixture =
                      clipTargetIds.length > 0
                        ? availableFixtures.find((f) => clipTargetIds.includes(f.id))
                        : undefined
                    return {
                      id: selectedClip.id,
                      label: selectedClip.label,
                      targetKind: firstFixture?.kind,
                    }
                  })()
                : null
            }
            elementKeyframes={elementKeyframes}
            draftDurationMs={draftDurationMs}
            onDraftDurationChange={(ms) => {
              setDraftDurationMs(ms)
              if (selectedClip?.kind === 'patch' && !kfEditClip) {
                autoSaveSelectedClip({ durationMs: ms })
              }
            }}
            draftStaggerTicks={draftStaggerTicks}
            onDraftStaggerChange={(ticks) => {
              setDraftStaggerTicks(ticks)
              if (selectedClip?.kind === 'patch' && !kfEditClip) {
                autoSaveSelectedClip({ staggerTicks: ticks })
              }
            }}
            draftLabel={draftLabel}
            onDraftLabelChange={(s) => {
              draftLabelRef.current = s
              setDraftLabel(s)
              if (selectedClip?.kind === 'patch' && !kfEditClip) {
                autoSaveSelectedClip({ label: s })
              }
            }}
            onStartDragToTrack={handleStartDragToTrack}
            onInsertAtPlayhead={() => handleInsertAtPlayhead()}
          />
        </div>

        <div
          className={`mk-resizer ${resizingCol ? 'dragging' : ''}`}
          onMouseDown={() => setResizingCol(true)}
        />

        <div style={{ flex: 1, minWidth: 280, height: '100%' }}>
          <ViewportPanel
            active={active}
            useShowBus
            onReady={onViewportReady}
            sceneDoc={sceneDoc}
            scenes={scenes}
            activeSceneName={activeSceneName}
            onSelectScene={onSelectScene}
            snapshot={snapshot}
            selectedIds={selectedIds}
            onSelectFixture={(id, additive) => {
              onSelectFixtureFrom3D(id, additive)
              if (!playback?.playing) setPreviewMode('staging')
            }}
            renderMode={renderMode}
            onRenderModeChange={onRenderModeChange}
            status={status}
            onDetachPreview={onDetachPreview}
            cameraPresetSignal={cameraPresetSignal}
            onCameraPreset={onCameraPreset}
          />
        </div>
      </div>

      <div
        className={`mk-resizer-h ${resizingRow ? 'dragging' : ''}`}
        onMouseDown={() => setResizingRow(true)}
      />

      {/* Bottom Full-Width Multi-Track Timeline */}
      <div ref={lowerRef} className="mk-show-lower">
        {/* Transport & Timecode */}
        <div className="mk-bar" style={{ padding: '5px 10px' }}>
          <button
            type="button"
            className="mk-btn sm primary"
            disabled={playBusy}
            onClick={() => void handleTogglePlay()}
          >
            {playback?.playing ? <Pause size={13} strokeWidth={1.5} /> : <Play size={13} strokeWidth={1.5} />}
            {playback?.playing ? COPY.show.pause : COPY.show.play}
          </button>
          <button type="button" className="mk-btn sm" onClick={handleStop}>
            <Square size={13} strokeWidth={1.5} />
            {COPY.show.stop}
          </button>
          <button
            type="button"
            className={`mk-btn sm ${playback?.liveSync ? 'active' : ''}`}
            onClick={() => void ShowAPI.setLiveSync(!(playback?.liveSync ?? false))}
          >
            <Radio size={13} strokeWidth={1.5} />
            {playback?.liveSync ? COPY.show.liveSyncOn : COPY.show.liveSyncOff}
          </button>

          <span ref={timecodeRef} className="tabular" style={{ fontSize: 12.5, fontWeight: 600 }}>
            {formatMs(playheadMs)} / {formatMs(project.durationMs)}
          </span>

          <input
            ref={scrubberRef}
            className="mk-range mk-scrubber"
            type="range"
            min={0}
            max={Math.max(1000, project.durationMs)}
            step={10}
            defaultValue={Math.min(playheadMs, Math.max(1000, project.durationMs))}
            onInput={(e) => seekToMs(Number((e.target as HTMLInputElement).value), false, 'center')}
            onMouseUp={(e) => seekToMs(Number((e.target as HTMLInputElement).value), true, 'center')}
            onKeyUp={(e) => {
              if (e.code === 'Space' || e.key === ' ') return
              seekToMs(Number((e.target as HTMLInputElement).value), true, 'center')
            }}
          />

          {project.audio?.mediaKey && (
            <div className="mk-vol-box">
              <button
                type="button"
                className="mk-btn sm"
                style={{ padding: '0 4px', border: 'none', background: 'transparent' }}
                onClick={() => setAudioMuted((v) => !v)}
              >
                {audioMuted || audioVolume <= 0.01 ? <VolumeX size={13} /> : <Volume2 size={13} />}
              </button>
              <input
                className="mk-range"
                type="range"
                min={0}
                max={100}
                step={1}
                value={audioMuted ? 0 : Math.round(audioVolume * 100)}
                onChange={(e) => {
                  const vol = Math.max(0, Math.min(1, Number(e.target.value) / 100))
                  if (audioMuted && vol > 0) setAudioMuted(false)
                  setProject((prev) =>
                    prev.audio ? { ...prev, audio: { ...prev.audio, volume: vol } } : prev,
                  )
                }}
                style={{ width: 64 }}
              />
              <span className="tabular" style={{ fontSize: 11, minWidth: 32, textAlign: 'right' }}>
                {audioMuted ? 0 : Math.round(audioVolume * 100)}%
              </span>
            </div>
          )}

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginLeft: 'auto' }}>
            <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>总时长 (s)</span>
            <input
              className="mk-input tabular"
              type="number"
              min={5}
              max={600}
              style={{ width: 58, height: 24 }}
              value={Math.round(project.durationMs / 1000)}
              onChange={(e) => {
                pushHistory()
                const nextProj: ShowProject = {
                  ...project,
                  durationMs: Math.max(5000, (Number(e.target.value) || 30) * 1000),
                }
                setProject(nextProj)
                syncProjectLive(nextProj)
              }}
            />
            <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>BPM</span>
            <input
              className="mk-input tabular"
              type="number"
              style={{ width: 54, height: 24 }}
              value={project.bpm}
              onChange={(e) => {
                pushHistory()
                setProject({ ...project, bpm: Number(e.target.value) || 120 })
              }}
            />
            <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>缩放</span>
            <input
              className="mk-range"
              type="range"
              title="缩放 (Ctrl+滚轮)"
              min={20}
              max={400}
              value={pxPerSec}
              onChange={(e) => zoomTimeline(Number(e.target.value))}
              style={{ width: 76 }}
            />
          </div>
        </div>

        {/* Audio Waveform */}
        <div
          className="mk-waveform-box"
          onMouseDown={(e) => {
            if (e.button !== 0) return
            e.preventDefault()
            scrubbingRef.current = { mode: 'waveform', el: e.currentTarget }
            const rect = e.currentTarget.getBoundingClientRect()
            const ratio =
              rect.width > 0 ? Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) : 0
            seekToMs(ratio * project.durationMs, true, 'center')
          }}
          onContextMenu={(e) => {
            e.preventDefault()
            e.stopPropagation()
            const rect = e.currentTarget.getBoundingClientRect()
            const ratio =
              rect.width > 0 ? Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) : 0
            setCtxMenu({
              x: e.clientX,
              y: e.clientY,
              kind: 'waveform',
              trackId: '',
              clickMs: Math.round((ratio * project.durationMs) / 10) * 10,
            })
          }}
        >
          <canvas
            ref={waveCanvasRef}
            width={1600}
            height={44}
            style={{ width: '100%', height: '100%', display: 'block' }}
          />
          <div ref={wavePlayheadRef} className="mk-wave-playhead-track">
            <div className="mk-playhead" />
          </div>
        </div>

        {/* Track Toolbar */}
        <div className="mk-bar" style={{ padding: '4px 10px' }}>
          <button
            type="button"
            className="mk-btn sm"
            onClick={() => {
              pushHistory()
              const id = `trk-${Date.now()}`
              const bound = [...selectedIds]
              const nextProj: ShowProject = {
                ...project,
                tracks: [
                  ...project.tracks,
                  {
                    id,
                    name: bound.length > 0 ? `灯具轨 (${bound.length} 盏)` : `灯具轨 ${project.tracks.length + 1}`,
                    kind: 'fixture',
                    muted: false,
                    targetIds: bound,
                  },
                ],
              }
              setProject(nextProj)
              setActiveTrackId(id)
              syncProjectLive(nextProj)
            }}
          >
            <Plus size={12} strokeWidth={1.75} />
            <span>{COPY.show.addFixtureTrack}</span>
            {selectedIds.length > 0 && (
              <span className="mk-group-count tabular">{selectedIds.length} 盏</span>
            )}
          </button>
          <button
            type="button"
            className="mk-btn sm"
            onClick={() => {
              pushHistory()
              const id = `trk-${Date.now()}`
              const nextProj: ShowProject = {
                ...project,
                tracks: [...project.tracks, { id, name: '快照轨', kind: 'scene', muted: false }],
              }
              setProject(nextProj)
              syncProjectLive(nextProj)
            }}
          >
            <Plus size={12} strokeWidth={1.75} />
            {COPY.show.addSceneTrack}
          </button>

          <div className="mk-beat-group" style={{ marginLeft: 'auto' }}>
            {beatStatus === 'queued' || beatStatus === 'in_progress' ? (
              <button
                type="button"
                className="mk-btn sm danger"
                onClick={handleStopBeatAnalysis}
              >
                <X size={12} strokeWidth={1.75} />
                {COPY.show.stopBeat} {beatPercent > 0 ? `${beatPercent}%` : ''}
              </button>
            ) : (
              <button
                type="button"
                className="mk-btn sm"
                disabled={!project.audio?.mediaKey}
                onClick={() => void handleAutoBeat()}
              >
                <Activity size={12} strokeWidth={1.75} />
                {COPY.show.autoBeat}
              </button>
            )}

            {project.audio && (project.audio.rawBeats?.length ?? 0) > 0 && (
              <select
                className="mk-select"
                style={{ height: 24, fontSize: 11.5 }}
                value={project.audio.beatGear ?? 1}
                onChange={(e) => handleBeatGearChange((Number(e.target.value) as BeatGear) || 1)}
              >
                {COPY.show.beatGears.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.label}
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              className="mk-btn sm"
              title="Ctrl+J"
              disabled={!project.audio?.mediaKey}
              onClick={() => handleAddOrToggleBeatAtMs(playheadRef.current, false)}
            >
              <Flag size={11} strokeWidth={1.75} />
              {COPY.show.addBeat}
            </button>

            {activeBeats.length > 0 && (
              <button
                type="button"
                className="mk-btn sm danger"
                title={COPY.show.clearBeats}
                onClick={handleClearBeats}
              >
                <Trash2 size={11} strokeWidth={1.6} />
              </button>
            )}

            {beatStatus !== 'idle' ? (
              <span
                className={`mk-beat-status tabular ${
                  beatStatus === 'queued' || beatStatus === 'in_progress'
                    ? 'running'
                    : beatStatus === 'completed'
                      ? 'ok'
                      : beatStatus === 'partially_completed' || beatStatus === 'stopped'
                        ? 'warn'
                        : 'err'
                }`}
              >
                {BEAT_STATUS_LABELS[beatStatus]}
                {(beatStatus === 'queued' || beatStatus === 'in_progress') && beatPercent > 0
                  ? ` ${beatPercent}%`
                  : beatStatus === 'completed' && activeBeats.length > 0
                    ? ` · ${activeBeats.length} 点`
                    : ''}
              </span>
            ) : (
              activeBeats.length > 0 && (
                <span className="mk-beat-status ok tabular">
                  已分析节拍 · {activeBeats.length} 点
                </span>
              )
            )}
          </div>

          <button
            type="button"
            className={`mk-btn sm ${snapEnabled ? 'active' : ''}`}
            onClick={() => setSnapEnabled((v) => !v)}
          >
            <Magnet size={12} strokeWidth={1.75} />
            吸附
          </button>
        </div>

        {/* Multi-Track Scroll Area */}
        <div ref={tracksScrollRef} className="mk-tracks-scroll">
          <div ref={marqueeBoxRef} className="mk-marquee-box" style={{ display: 'none' }} />
          <div ref={snapGuideRef} className="mk-snap-guide" style={{ display: 'none' }} />
          {timelineContent}
        </div>

        {selectedClipIds.length > 1 && (
          <div className="mk-clip-inspector">
            <span className="mk-pill ok">已选中 {selectedClipIds.length} 个切片</span>
            <button
              type="button"
              className="mk-btn sm"
              onClick={() => copyClips(selectedClipIds)}
            >
              <Copy size={12} strokeWidth={1.5} />
              复制所选
            </button>
            <button
              type="button"
              className="mk-btn sm danger"
              style={{ marginLeft: 'auto' }}
              onClick={() => deleteClipsByIds(selectedClipIds)}
            >
              <Trash2 size={12} strokeWidth={1.5} />
              删除所选
            </button>
          </div>
        )}

        {/* Selected Locked Clip Compact Bar */}
        {selectedClip && (
          <div className="mk-clip-inspector">
            <span style={{ fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <Lock size={12} strokeWidth={1.6} style={{ color: 'var(--accent)' }} />
              {selectedClip.label}
            </span>

            {selectedClip.kind === 'patch' && (
              <>
                <span className="mk-pill ok">
                  已锁定 · {selectedClip.targetIds?.length ?? 0} 盏灯
                </span>
                <button
                  type="button"
                  className="mk-btn sm"
                  onClick={() => {
                    const ids = selectedClip.targetIds ?? []
                    if (ids.length > 0) {
                      onSelectedIdsChange([...ids])
                      onToast(`已选中切片锁定的 ${ids.length} 盏灯`)
                    }
                  }}
                >
                  <MousePointerClick size={12} strokeWidth={1.5} />
                  选中灯具
                </button>
                {(() => {
                  const sortedKfs = sortKeyframes(selectedClip.keyframes)
                  const rawOffset = playheadMs - selectedClip.startMs
                  const localMs = Math.max(0, Math.min(selectedClip.durationMs, Math.round(rawOffset / 10) * 10))
                  const activeKf = sortedKfs.find((k) => Math.abs(k.offsetMs - localMs) <= 40) ?? null
                  let segKf: ClipKeyframe | null = null
                  for (const k of sortedKfs) {
                    if (k.offsetMs <= localMs + 40) segKf = k
                  }
                  const hasPrev = sortedKfs.some((k) => k.offsetMs < rawOffset - 40)
                  const hasNext = sortedKfs.some((k) => k.offsetMs > rawOffset + 40)
                  const curveTarget = activeKf ?? segKf
                  const easingVal: KeyframeEasing = curveTarget?.easing ?? selectedClip.easing ?? 'easeInOut'
                  return (
                    <div className="mk-kf-bar">
                      <button
                        type="button"
                        className="mk-btn sm"
                        disabled={!hasPrev}
                        onClick={() => handleStepKeyframe(selectedClip, -1)}
                      >
                        <ChevronLeft size={12} strokeWidth={1.7} />
                      </button>
                      <button
                        type="button"
                        className={`mk-btn sm ${activeKf ? 'active' : ''}`}
                        onClick={() => handleToggleKeyframeAtPlayhead(selectedClip)}
                      >
                        <Diamond size={11} strokeWidth={1.7} />
                        {activeKf ? '删关键帧' : '加关键帧'}
                      </button>
                      <button
                        type="button"
                        className="mk-btn sm"
                        disabled={!hasNext}
                        onClick={() => handleStepKeyframe(selectedClip, 1)}
                      >
                        <ChevronRight size={12} strokeWidth={1.7} />
                      </button>
                      <button
                        type="button"
                        className={`mk-btn sm ${kfEditClipId === selectedClip.id ? 'primary' : ''}`}
                        onClick={() => handleToggleKfEdit(selectedClip)}
                      >
                        {kfEditClipId === selectedClip.id ? '退出调参' : '关键帧调参'}
                      </button>
                      <select
                        className="mk-select"
                        style={{ height: 24, fontSize: 11.5 }}
                        value={easingVal}
                        onChange={(e) => {
                          const mode = e.target.value as KeyframeEasing
                          pushHistory()
                          if (curveTarget) {
                            const nextProj: ShowProject = {
                              ...project,
                              clips: project.clips.map((c) =>
                                c.id === selectedClip.id && c.keyframes
                                  ? {
                                      ...c,
                                      keyframes: c.keyframes.map((k) =>
                                        k.id === curveTarget.id ? { ...k, easing: mode } : k,
                                      ),
                                    }
                                  : c,
                              ),
                            }
                            setProject(nextProj)
                            syncProjectLive(nextProj)
                          } else {
                            updateSelectedClip({ easing: mode }, false)
                          }
                        }}
                      >
                        {COPY.show.easings.map((ea) => (
                          <option key={ea.id} value={ea.id}>
                            {ea.label}
                          </option>
                        ))}
                      </select>
                      {sortedKfs.length > 0 && <span className="mk-pill">{sortedKfs.length} 帧</span>}
                    </div>
                  )
                })()}
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <span style={{ fontSize: 11, color: 'var(--accent)' }}>{COPY.console.groupDelay}</span>
                  <input
                    className="mk-input tabular"
                    type="number"
                    min={0}
                    max={40}
                    step={1}
                    style={{ width: 54, height: 24, fontSize: 11.5 }}
                    value={selectedClip.staggerTicks ?? 0}
                    onChange={(e) => {
                      const nextStagger = Math.max(0, Math.min(40, Number(e.target.value) || 0))
                      updateSelectedClip({ staggerTicks: nextStagger })
                      setDraftStaggerTicks(nextStagger)
                    }}
                  />
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>tick</span>
                </label>
              </>
            )}

            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>名称</span>
              <input
                className="mk-input"
                style={{ width: 120, height: 24, fontSize: 11.5 }}
                value={selectedClip.label}
                onChange={(e) => {
                  const v = e.target.value
                  updateSelectedClip({ label: v })
                  const nextDraft = isAutoSummaryLabel(v) ? '' : v
                  draftLabelRef.current = nextDraft
                  setDraftLabel(nextDraft)
                }}
              />
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>起点(ms)</span>
              <input
                className="mk-input tabular"
                type="number"
                step={10}
                style={{ width: 72, height: 24, fontSize: 11.5 }}
                value={selectedClip.startMs}
                onChange={(e) => updateSelectedClip({ startMs: Math.max(0, Number(e.target.value)) })}
              />
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>时长(ms)</span>
              <input
                className="mk-input tabular"
                type="number"
                min={10}
                step={10}
                style={{ width: 72, height: 24, fontSize: 11.5 }}
                value={selectedClip.durationMs}
                onChange={(e) => {
                  const nextDur = Math.max(10, Number(e.target.value))
                  updateSelectedClip({
                    durationMs: nextDur,
                    keyframes: selectedClip.keyframes
                      ? mergeKeyframesAtSameFrame(
                          selectedClip.keyframes.map((k) => ({
                            ...k,
                            offsetMs: Math.min(nextDur, k.offsetMs),
                          })),
                          0,
                        )
                      : undefined,
                  })
                  setDraftDurationMs(nextDur)
                }}
              />
            </label>

            {selectedClip.kind === 'scene' && (
              <select
                className="mk-select"
                style={{ height: 24, fontSize: 11.5 }}
                value={selectedClip.sceneId ?? ''}
                onChange={(e) => updateSelectedClip({ sceneId: e.target.value })}
              >
                <option value="">选择舞台快照</option>
                {(snapshot?.scenes ?? []).map((sc) => (
                  <option key={sc.id} value={sc.id}>
                    {sc.name}
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              className="mk-btn sm danger"
              style={{ marginLeft: 'auto' }}
              onClick={() => deleteClipsByIds([selectedClip.id])}
            >
              <Trash2 size={12} strokeWidth={1.5} />
              删除切片
            </button>
          </div>
        )}
      </div>

      {/* Jianying-style Context Menu */}
      {ctxMenu && (() => {
        const menuLeft = Math.min(ctxMenu.x, Math.max(8, window.innerWidth - 200))
        const menuTop = Math.min(ctxMenu.y, Math.max(8, window.innerHeight - 250))
        const ctxClip = ctxMenu.clipId ? project.clips.find((c) => c.id === ctxMenu.clipId) ?? null : null
        const ctxTrack = project.tracks.find((t) => t.id === ctxMenu.trackId) ?? null
        const hasClipboard = !!(clipboardRef.current && clipboardRef.current.items.length > 0)
        const canSplit =
          !!ctxClip &&
          selectedClipIds.length === 1 &&
          playheadMs > ctxClip.startMs + 100 &&
          playheadMs < ctxClip.startMs + ctxClip.durationMs - 100
        return (
          <div className="mk-ctx-menu" style={{ left: menuLeft, top: menuTop }}>
            {ctxMenu.kind === 'clip' && ctxClip && (
              <>
                <button
                  type="button"
                  className="mk-ctx-item"
                  onClick={() => {
                    copyClips(selectedClipIds.length > 0 ? selectedClipIds : [ctxClip.id])
                    setCtxMenu(null)
                  }}
                >
                  <span className="mk-ctx-item-left">
                    <Copy size={13} strokeWidth={1.5} />
                    复制
                  </span>
                  <span className="mk-ctx-kbd">Ctrl+C</span>
                </button>
                <button
                  type="button"
                  className="mk-ctx-item"
                  disabled={!hasClipboard}
                  onClick={() => {
                    pasteClipsAt(playheadRef.current, ctxClip.trackId)
                    setCtxMenu(null)
                  }}
                >
                  <span className="mk-ctx-item-left">
                    <Plus size={13} strokeWidth={1.5} />
                    粘贴到播放头
                  </span>
                  <span className="mk-ctx-kbd">Ctrl+V</span>
                </button>
                <button
                  type="button"
                  className="mk-ctx-item"
                  disabled={!canSplit}
                  onClick={() => {
                    splitClipAtMs(ctxClip, playheadRef.current)
                    setCtxMenu(null)
                  }}
                >
                  <span className="mk-ctx-item-left">
                    <Scissors size={13} strokeWidth={1.5} />
                    在播放头拆分
                  </span>
                </button>
                {ctxClip.kind === 'patch' && selectedClipIds.length === 1 && (
                  <>
                    <div className="mk-ctx-sep" />
                    <button
                      type="button"
                      className="mk-ctx-item"
                      onClick={() => {
                        handleToggleKeyframeAtPlayhead(ctxClip)
                        setCtxMenu(null)
                      }}
                    >
                      <span className="mk-ctx-item-left">
                        <Diamond size={13} strokeWidth={1.5} />
                        打帧 / 删关键帧
                      </span>
                    </button>
                    <button
                      type="button"
                      className="mk-ctx-item"
                      onClick={() => {
                        if (ctxClip.targetIds && ctxClip.targetIds.length > 0) {
                          onSelectedIdsChange([...ctxClip.targetIds])
                        }
                        setCtxMenu(null)
                      }}
                    >
                      <span className="mk-ctx-item-left">
                        <MousePointerClick size={13} strokeWidth={1.5} />
                        选中切片灯具
                      </span>
                    </button>
                  </>
                )}
                {activeBeats.length > 0 && (
                  <>
                    <div className="mk-ctx-sep" />
                    <button
                      type="button"
                      className="mk-ctx-item"
                      onClick={() => {
                        alignClipToNearestBeat(ctxClip)
                        setCtxMenu(null)
                      }}
                    >
                      <span className="mk-ctx-item-left">
                        <Activity size={13} strokeWidth={1.5} />
                        {COPY.show.alignBeat}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="mk-ctx-item"
                      onClick={() => {
                        splitClipByBeats(ctxClip)
                        setCtxMenu(null)
                      }}
                    >
                      <span className="mk-ctx-item-left">
                        <Scissors size={13} strokeWidth={1.5} />
                        {COPY.show.splitByBeats}
                      </span>
                    </button>
                  </>
                )}
                <div className="mk-ctx-sep" />
                <button
                  type="button"
                  className="mk-ctx-item danger"
                  onClick={() => {
                    deleteClipsByIds(selectedClipIds.length > 0 ? selectedClipIds : [ctxClip.id])
                    setCtxMenu(null)
                  }}
                >
                  <span className="mk-ctx-item-left">
                    <Trash2 size={13} strokeWidth={1.5} />
                    删除
                  </span>
                  <span className="mk-ctx-kbd">Del</span>
                </button>
              </>
            )}

            {ctxMenu.kind === 'lane' && (
              <>
                <button
                  type="button"
                  className="mk-ctx-item"
                  disabled={!hasClipboard}
                  onClick={() => {
                    pasteClipsAt(ctxMenu.clickMs, ctxMenu.trackId)
                    setCtxMenu(null)
                  }}
                >
                  <span className="mk-ctx-item-left">
                    <Copy size={13} strokeWidth={1.5} />
                    粘贴到此位置
                  </span>
                  <span className="mk-ctx-kbd">Ctrl+V</span>
                </button>
                <button
                  type="button"
                  className="mk-ctx-item"
                  disabled={selectedIds.length === 0 || ctxTrack?.kind === 'scene'}
                  onClick={() => {
                    handleInsertAtPlayhead(ctxMenu.trackId, ctxMenu.clickMs)
                    setCtxMenu(null)
                  }}
                >
                  <span className="mk-ctx-item-left">
                    <Plus size={13} strokeWidth={1.5} />
                    在此处插入当前切片
                  </span>
                </button>
                <div className="mk-ctx-sep" />
                <button
                  type="button"
                  className="mk-ctx-item"
                  onClick={() => {
                    pushHistory()
                    const id = `trk-${Date.now()}`
                    const bound = [...selectedIds]
                    const nextProj: ShowProject = {
                      ...project,
                      tracks: [
                        ...project.tracks,
                        {
                          id,
                          name: bound.length > 0 ? `灯具轨 (${bound.length} 盏)` : `灯具轨 ${project.tracks.length + 1}`,
                          kind: 'fixture',
                          muted: false,
                          targetIds: bound,
                        },
                      ],
                    }
                    setProject(nextProj)
                    setActiveTrackId(id)
                    syncProjectLive(nextProj)
                    setCtxMenu(null)
                  }}
                >
                  <span className="mk-ctx-item-left">
                    <Plus size={13} strokeWidth={1.5} />
                    {COPY.show.addFixtureTrack}
                  </span>
                </button>
                <button
                  type="button"
                  className="mk-ctx-item"
                  onClick={() => {
                    pushHistory()
                    const id = `trk-${Date.now()}`
                    const nextProj: ShowProject = {
                      ...project,
                      tracks: [...project.tracks, { id, name: '快照轨', kind: 'scene', muted: false }],
                    }
                    setProject(nextProj)
                    syncProjectLive(nextProj)
                    setCtxMenu(null)
                  }}
                >
                  <span className="mk-ctx-item-left">
                    <Plus size={13} strokeWidth={1.5} />
                    {COPY.show.addSceneTrack}
                  </span>
                </button>
              </>
            )}

            {ctxMenu.kind === 'track' && ctxTrack && (
              <>
                <button
                  type="button"
                  className="mk-ctx-item"
                  onClick={() => {
                    startRenameTrack(ctxTrack.id, ctxTrack.name)
                    setCtxMenu(null)
                  }}
                >
                  <span className="mk-ctx-item-left">
                    <Pencil size={13} strokeWidth={1.5} />
                    重命名轨道
                  </span>
                </button>
                {ctxTrack.kind === 'fixture' && (
                  <button
                    type="button"
                    className="mk-ctx-item"
                    onClick={() => {
                      bindSelectedToTrack(ctxTrack.id)
                      setCtxMenu(null)
                    }}
                  >
                    <span className="mk-ctx-item-left">
                      <Link2 size={13} strokeWidth={1.5} />
                      绑定已选灯具
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  className="mk-ctx-item"
                  onClick={() => {
                    pushHistory()
                    const nextProj: ShowProject = {
                      ...project,
                      tracks: project.tracks.map((x) =>
                        x.id === ctxTrack.id ? { ...x, muted: !x.muted } : x,
                      ),
                    }
                    setProject(nextProj)
                    syncProjectLive(nextProj)
                    setCtxMenu(null)
                  }}
                >
                  <span className="mk-ctx-item-left">
                    {ctxTrack.muted ? '取消静音' : '静音轨道'}
                  </span>
                </button>
                <div className="mk-ctx-sep" />
                <button
                  type="button"
                  className="mk-ctx-item danger"
                  onClick={() => {
                    deleteTrack(ctxTrack.id)
                    setCtxMenu(null)
                  }}
                >
                  <span className="mk-ctx-item-left">
                    <Trash2 size={13} strokeWidth={1.5} />
                    删除轨道
                  </span>
                </button>
              </>
            )}

            {(ctxMenu.kind === 'waveform' || ctxMenu.kind === 'ruler') && (
              <>
                <button
                  type="button"
                  className="mk-ctx-item"
                  disabled={!project.audio?.mediaKey || beatStatus === 'queued' || beatStatus === 'in_progress'}
                  onClick={() => {
                    void handleAutoBeat()
                    setCtxMenu(null)
                  }}
                >
                  <span className="mk-ctx-item-left">
                    <Activity size={13} strokeWidth={1.5} />
                    {COPY.show.autoBeat}
                  </span>
                </button>
                <button
                  type="button"
                  className="mk-ctx-item"
                  disabled={!project.audio?.mediaKey}
                  onClick={() => {
                    handleAddOrToggleBeatAtMs(ctxMenu.clickMs, false)
                    setCtxMenu(null)
                  }}
                >
                  <span className="mk-ctx-item-left">
                    <Flag size={13} strokeWidth={1.5} />
                    {COPY.show.addBeat}
                  </span>
                  <span className="mk-ctx-kbd">Ctrl+J</span>
                </button>
                {activeBeats.some((b) => Math.abs(b - ctxMenu.clickMs) <= 80) && (
                  <button
                    type="button"
                    className="mk-ctx-item danger"
                    onClick={() => {
                      handleDeleteBeatAtMs(ctxMenu.clickMs)
                      setCtxMenu(null)
                    }}
                  >
                    <span className="mk-ctx-item-left">
                      <Trash2 size={13} strokeWidth={1.5} />
                      {COPY.show.deleteBeat}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  className="mk-ctx-item"
                  onClick={() => {
                    handleToggleMarkerAtMs(ctxMenu.clickMs, 'default')
                    setCtxMenu(null)
                  }}
                >
                  <span className="mk-ctx-item-left">
                    <Diamond size={13} strokeWidth={1.5} />
                    {timelineMarkers.some((m) => Math.abs(m.timeMs - ctxMenu.clickMs) <= 40)
                      ? '删除时间标记'
                      : '添加时间标记'}
                  </span>
                  <span className="mk-ctx-kbd">M</span>
                </button>
                {activeBeats.length > 0 && (
                  <>
                    <div className="mk-ctx-sep" />
                    <button
                      type="button"
                      className="mk-ctx-item danger"
                      onClick={() => {
                        handleClearBeats()
                        setCtxMenu(null)
                      }}
                    >
                      <span className="mk-ctx-item-left">
                        <Trash2 size={13} strokeWidth={1.5} />
                        {COPY.show.clearBeats}
                      </span>
                    </button>
                  </>
                )}
              </>
            )}
          </div>
        )
      })()}

      {/* Pointer Drag Ghost */}
      {stagingDragMeta && (
        <div ref={dragGhostRef} className="mk-drag-ghost">
          <Lock size={12} strokeWidth={1.7} style={{ color: 'var(--accent)' }} />
          <span>{stagingDragMeta.label}</span>
          <span className="tabular" style={{ opacity: 0.72 }}>
            ({(stagingDragMeta.durationMs / 1000).toFixed(1)}s)
          </span>
        </div>
      )}
    </div>
  )
})

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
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
  FolderOpen,
  Layers,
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
import { getThemeColors } from '../theme/tokens'
import { RulerSlider, setRulerValue } from './RulerSlider'
import { RingToggle } from './RingToggle'
import { ConsoleAPI, hasBridge, schemeUrl, ShowAPI } from '../bridge/mygo'
import {
  BEAT_STATUS_LABELS,
  detectAudioBeats,
  resampleBeatsByGear,
  type BeatAnalysisStatus,
} from '../engine/beatDetector'
import { liveFrameBus } from '../engine/liveFrameBus'
import {
  TimelineTrackRow,
  type IndexedKeyframe,
  type IndexedTrackClip,
  type TimelineTrackActions,
} from './TimelineTrackRow'
import {
  cloneCuePatch,
  collectAnimatedPatchKeys,
  createDefaultDraftPatch,
  cuePatchFromLightingState,
  evaluateClipPatchAt,
  evaluateClipStaggerAt,
  evaluatePyroCuesAt,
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
  supportsMotion,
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
  PlayerPos,
  PyroKind,
  SceneDocument,
  ShowProject,
  Snapshot,
  TimelineClip,
  TimelineMarker,
  TimelineTrack,
} from '../types/monokit'
import {
  buildProjectStageIndex,
  extractSceneStages,
  formatStageDisplayName,
  projectStageIndexEqual,
  resolveProjectStage,
  type ProjectStageIndex,
  type ResolvedProjectStage,
} from '../engine/projectStage'
import { ShowStagingPanel, type ElementKeyframeControls } from './ShowStagingPanel'
import { PYRO_KINDS } from '../types/monokit'
import { filterPyroPatch } from './PyroParameters'
import { type PyroDraft, type PyroTarget, createPyroDraft } from './PyroStagingPanel'
import { ViewportPanel } from './ViewportPanel'
import { useProjectAutosave } from './useProjectAutosave'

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
  onSelectFixturesFrom3D: (ids: string[], additive: boolean) => void
  stageId: string
  onStageIdChange: (id: string) => void
  onOpenConnection?: () => void
  renderMode: RenderMode
  onRenderModeChange: (m: RenderMode) => void
  playback: PlaybackState | null
  importedProjectSignal?: { project: ShowProject; seq: number } | null
  externalShowSignal?: { project: ShowProject; activate: boolean; seq: number } | null
  deletedShowSignal?: { id: string; seq: number } | null
  onDetachPreview?: () => void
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
  source: { kind: 'fixture'; patch: CuePatch } | { kind: 'pyro'; draft: PyroDraft }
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

function trackKindFor(kind: TimelineClip['kind']): TimelineTrack['kind'] {
  return kind === 'patch' ? 'fixture' : kind
}

function clipTargets(c: TimelineClip, tracks: TimelineTrack[]) {
  return c.targetIds?.length ? c.targetIds : tracks.find((t) => t.id === c.trackId)?.targetIds ?? []
}

function clipEnd(c: TimelineClip, tracks: TimelineTrack[]) {
  const stagger = c.kind === 'pyro' ? Math.max(0, clipTargets(c, tracks).length - 1) * (c.staggerTicks ?? 0) * 50 : 0
  return c.startMs + c.durationMs + stagger
}

function makePyroTrack(targetIds: string[] = [], id = `trk-${Date.now()}`): TimelineTrack {
  return { id, name: '烟火轨', kind: 'pyro', muted: false, targetIds: [...targetIds] }
}

function cloneClip(c: TimelineClip): TimelineClip {
  return {
    ...c,
    targetIds: c.targetIds ? [...c.targetIds] : undefined,
    pyroPatch: c.pyroPatch ? { ...c.pyroPatch } : undefined,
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
    tracks: [...p.tracks],
    clips: [...p.clips],
    durationMs: p.durationMs,
    bpm: p.bpm,
    audio: p.audio ? { ...p.audio } : undefined,
    markers: p.markers ? [...p.markers] : undefined,
  }
}

const EMPTY_INDEXED_CLIPS: readonly IndexedTrackClip[] = []
const EMPTY_SELECTED_IDS: readonly string[] = []
const EMPTY_IDS: string[] = []
const EMPTY_PLAYERS: PlayerPos[] = []
const EMPTY_MARKERS: TimelineMarker[] = []
const clipKeyframesCache = new WeakMap<TimelineClip, IndexedKeyframe[]>()

function sameStringArray(a?: readonly string[], b?: readonly string[]): boolean {
  const al = a?.length ?? 0
  const bl = b?.length ?? 0
  if (al !== bl) return false
  for (let i = 0; i < al; i++) {
    if (a![i] !== b![i]) return false
  }
  return true
}

function getIndexedKeyframes(c: TimelineClip): IndexedKeyframe[] {
  const cached = clipKeyframesCache.get(c)
  if (cached) return cached
  const sorted = sortKeyframes(c.keyframes)
  const out: IndexedKeyframe[] = sorted.map((kf) => ({
    kf,
    pct: c.durationMs > 0 ? Math.max(0, Math.min(100, (kf.offsetMs / c.durationMs) * 100)) : 0,
    absMs: c.startMs + kf.offsetMs,
    title: `${formatMs(c.startMs + kf.offsetMs)} · ${summarizeKeyframeElements(kf.patch)}`,
  }))
  clipKeyframesCache.set(c, out)
  return out
}

const EMPTY_PROJECT_ID = '__empty__'

function makeEmptyPlaceholderProject(): ShowProject {
  return {
    format: 'monokit-show-project',
    version: 1,
    id: EMPTY_PROJECT_ID,
    name: '',
    stageId: '',
    sceneName: '',
    durationMs: 30000,
    bpm: 120,
    stepMs: 50,
    updatedAt: 0,
    baseStates: {},
    tracks: [],
    clips: [],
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

async function decodeAudio(key: string) {
  const bytes = await fetch(schemeUrl('showmedia', key)).then((response) => response.arrayBuffer())
  const ctx = new AudioContext()
  try {
    return await ctx.decodeAudioData(bytes)
  } finally {
    await ctx.close()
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
  onSelectFixturesFrom3D,
  stageId,
  onStageIdChange,
  onOpenConnection,
  renderMode,
  onRenderModeChange,
  playback: localPlayback,
  importedProjectSignal,
  externalShowSignal,
  deletedShowSignal,
  onDetachPreview,
  cameraPresetSignal,
  onCameraPreset,
  onToast,
}: ShowWorkspaceProps) {
  const bridgeAvailable = hasBridge()
  const connected = bridgeAvailable && status?.wsState === 'connected'
  const offlineStages = useMemo(() => extractSceneStages(sceneDoc), [sceneDoc])
  const [offlineStageId, setOfflineStageId] = useState('')

  useEffect(() => {
    if (offlineStages.length === 0) {
      if (offlineStageId !== '') setOfflineStageId('')
      return
    }
    if (!offlineStageId || !offlineStages.some((s) => s.id === offlineStageId)) {
      setOfflineStageId(offlineStages[0].id)
    }
  }, [offlineStages, offlineStageId])

  const effectiveStageId = connected
    ? (snapshot?.stages?.some((s) => s.id === stageId) ? stageId : '')
    : offlineStageId
  const stageRef = useRef(effectiveStageId)
  stageRef.current = effectiveStageId
  const connectedRef = useRef(connected)
  connectedRef.current = connected
  const localPlaybackRef = useRef(localPlayback)
  localPlaybackRef.current = localPlayback
  const autosave = useProjectAutosave(onToast)

  const [projects, setProjects] = useState<ShowProject[]>([])
  const [projectsLoaded, setProjectsLoaded] = useState(() => !hasBridge())
  const [hasActiveProject, setHasActiveProject] = useState(false)
  const hasActiveProjectRef = useRef(hasActiveProject)
  hasActiveProjectRef.current = hasActiveProject
  const [pendingOpenProjectId, setPendingOpenProjectId] = useState('')
  const [allProjectsOpen, setAllProjectsOpen] = useState(false)
  const allProjectsOpenRef = useRef(allProjectsOpen)
  allProjectsOpenRef.current = allProjectsOpen

  const [project, setProject] = useState<ShowProject>(() => makeEmptyPlaceholderProject())
  const saveState = hasActiveProject ? autosave.states[project.id] : undefined
  const [uploading, setUploading] = useState(false)
  const [localProject, setLocalProject] = useState('')
  const [serverDirtyKey, setServerDirtyKey] = useState('')
  const projectKey = effectiveStageId + '/' + project.id
  const prevStageIndexRef = useRef<ProjectStageIndex | null>(null)
  const stageIndex = useMemo(() => {
    const next = buildProjectStageIndex(snapshot, connected, scenes, sceneDoc)
    const prev = prevStageIndexRef.current
    if (prev && projectStageIndexEqual(prev, next)) {
      return prev
    }
    prevStageIndexRef.current = next
    return next
  }, [snapshot, connected, scenes, sceneDoc])
  const stageIndexRef = useRef(stageIndex)
  stageIndexRef.current = stageIndex
  const projectStageById = useMemo(() => {
    const map = new Map<string, ResolvedProjectStage>()
    for (const item of projects) {
      map.set(item.id, resolveProjectStage(item, stageIndex))
    }
    return map
  }, [projects, stageIndex])
  const projectStageByIdRef = useRef(projectStageById)
  projectStageByIdRef.current = projectStageById
  const stageProjects = useMemo(() => {
    if (!effectiveStageId) return []
    return projects.filter((p) => projectStageById.get(p.id)?.stageId === effectiveStageId)
  }, [projects, projectStageById, effectiveStageId])

  const uploaded =
    hasActiveProject && effectiveStageId
      ? snapshot?.shows?.find((s) => s.stageId === effectiveStageId && s.id === project.id)
      : undefined
  const serverShow = !localPlayback?.playing && localProject !== projectKey ? uploaded : undefined
  const serverActive = !!serverShow && serverShow.status !== 'stopped'
  const serverPlaying = !!serverShow && serverShow.status === 'playing'
  const serverDirty = !!uploaded && serverDirtyKey === projectKey
  const serverMode = !!serverShow
  const playback = serverShow
    ? { playing: connected && serverShow.status === 'playing', timeMs: serverShow.timeMs, liveSync: false }
    : localPlayback
  const serverRef = useRef(serverShow)
  serverRef.current = serverShow
  const uploadedRef = useRef(uploaded)
  uploadedRef.current = uploaded
  const projectKeyRef = useRef(projectKey)
  projectKeyRef.current = projectKey
  const serverDirtyRef = useRef(serverDirty)
  serverDirtyRef.current = serverDirty

  const sendServer = async (action: string, fields: Record<string, number> = {}) => {
    const show = serverRef.current ?? uploadedRef.current
    if (!show || !hasBridge()) return false
    try {
      const result = await ConsoleAPI.sendOp('show.' + action, { stageId: show.stageId, id: show.id, ...fields })
      if (!result.ok) {
        onToast(result.message || COPY.show.serverError)
        return false
      }
      return true
    } catch (err) {
      onToast(err instanceof Error ? err.message : COPY.show.serverError)
      return false
    }
  }

  useEffect(() => {
    if (serverMode && localPlayback?.liveSync && hasBridge()) void ShowAPI.setLiveSync(false)
  }, [serverMode, localPlayback?.liveSync])
  const [selectedClipIds, setSelectedClipIds] = useState<string[]>([])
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
  const [exportBusy, setExportBusy] = useState(false)
  const exportBusyRef = useRef(false)
  const [deleteModal, setDeleteModal] = useState<{
    id: string
    name: string
    stageId: string
    hasServerShow: boolean
    deleteServer: boolean
    busy: boolean
  } | null>(null)
  const deleteModalRef = useRef(deleteModal)
  deleteModalRef.current = deleteModal
  const [draft, setDraft] = useState<CuePatch>(() => createDefaultDraftPatch())
  const [pyroDomain, setPyroDomain] = useState(false)
  const [pyroDraft, setPyroDraft] = useState<PyroDraft>(() => createPyroDraft())
  const draftRef = useRef<CuePatch>(draft)
  draftRef.current = draft
  const projectRef = useRef<ShowProject>(project)
  projectRef.current = project
  const selectedClipIdsRef = useRef<string[]>(selectedClipIds)
  selectedClipIdsRef.current = selectedClipIds
  const playheadRef = useRef<number>(playheadMs)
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
  const draftStaggerTicksRef = useRef(draftStaggerTicks)
  draftStaggerTicksRef.current = draftStaggerTicks
  const [draftLabel, setDraftLabel] = useState('')
  const draftLabelRef = useRef(draftLabel)
  draftLabelRef.current = draftLabel
  const loadedClipIdRef = useRef<string>('')
  const lastAutoSaveHistoryRef = useRef<{ clipId: string; at: number }>({ clipId: '', at: 0 })
  const autoSyncTimerRef = useRef<number | null>(null)
  const handleSaveRef = useRef<() => void>(() => {})
  const [beatStatus, setBeatStatus] = useState<BeatAnalysisStatus>('idle')
  const [beatPercent, setBeatPercent] = useState(0)
  const [partialBeats, setPartialBeats] = useState<number[] | null>(null)
  const beatAbortRef = useRef<AbortController | null>(null)
  const handleBeatAddShortcutRef = useRef<() => void>(() => {})
  const handleMarkerShortcutRef = useRef<(color: 'default' | 'alt') => void>(() => {})
  const handleJumpShortcutRef = useRef<(dir: -1 | 1) => void>(() => {})
  const appliedImportSeqRef = useRef<number>(0)
  const appliedExternalSeqRef = useRef<number>(0)
  const appliedDeletedSeqRef = useRef<number>(0)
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
  const waveFlagRef = useRef<HTMLSpanElement | null>(null)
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
  durationMsRef.current = serverDirty ? project.durationMs : serverShow?.durationMs ?? project.durationMs
  const audioOffsetMsRef = useRef(project.audio?.offsetMs || 0)
  audioOffsetMsRef.current = project.audio?.offsetMs || 0
  const scrubbingRef = useRef<{ mode: 'waveform' | 'timeline'; el: HTMLElement } | null>(null)
  const scrubberDraggingRef = useRef(false)
  if (!playback?.playing && !scrubbingRef.current && !scrubberDraggingRef.current) {
    playheadRef.current = playheadMs
  }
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
  const pendingSeekRef = useRef<{ targetMs: number; expiresPerf: number } | null>(null)
  const lastServerShowKeyRef = useRef('')
  const kfNodesRef = useRef<Array<{ el: HTMLElement; absMs: number; active: boolean }>>([])
  const mirroredUdpRef = useRef(false)
  const pendingScrubScrollModeRef = useRef<'center' | 'follow' | null>(null)
  const scrollerWidthRef = useRef(1200)
  const scrollLeftRef = useRef(0)
  const zoomRafRef = useRef<number | null>(null)
  const pendingWheelRef = useRef<{ deltaY: number; clientX: number } | null>(null)

  const dragClipRef = useRef<{
    primaryId: string
    kind: TimelineClip['kind']
    mode: 'move' | 'resize' | 'resize-left'
    originX: number
    originY: number
    originScrollLeft: number
    originTrackId: string
    items: { id: string; trackId: string; startMs: number; durationMs: number; el: HTMLElement | null }[]
    minStart: number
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
    clipElMap: Map<string, HTMLElement>
  } | null>(null)

  const availableFixtures = useMemo<ShowFixtureItem[]>(() => {
    if (!effectiveStageId) return []
    if (connected && snapshot?.fixtures && snapshot.fixtures.length > 0) {
      const list = snapshot.fixtures.filter((f) => f.stageId === effectiveStageId)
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
        state: f.state ?? makeBlackoutBaseState(),
      }))
    }
    if (sceneDoc?.fixtures && sceneDoc.fixtures.length > 0) {
      const seqCounts = new Map<string, number>()
      return sceneDoc.fixtures
        .filter((f) => (f.stageId || '').trim() === effectiveStageId)
        .map((f) => {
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
  }, [connected, snapshot?.fixtures, effectiveStageId, sceneDoc?.fixtures])

  const availableFixturesRef = useRef(availableFixtures)
  availableFixturesRef.current = availableFixtures

  const pyroTargets = useMemo<PyroTarget[]>(() => {
    if (!effectiveStageId) return []
    const devices: PyroTarget[] = (snapshot?.pyroDevices ?? [])
      .filter((device) => device.stageId === effectiveStageId || !device.stageId)
      .map((device) => (device.stageId ? device : { ...device, unbound: true }))
    if (connected || devices.length) return devices
    if (project.pyroLayout?.length) {
      return project.pyroLayout
        .filter((d) => PYRO_KINDS.includes(d.kind) && (!effectiveStageId || d.stageId === effectiveStageId || !d.stageId))
        .map((d) => (d.stageId ? d : { ...d, unbound: true }))
    }
    return Object.entries(project.pyroKinds ?? {})
      .filter(([, kind]) => PYRO_KINDS.includes(kind))
      .map(([id, kind]) => ({ id, name: id, kind, groups: [] }))
  }, [snapshot?.pyroDevices, effectiveStageId, project.pyroKinds, project.pyroLayout, connected])
  const pyroKindsRef = useRef<Record<string, PyroKind>>({})
  pyroKindsRef.current = useMemo(() => Object.fromEntries(pyroTargets.map((d) => [d.id, d.kind])), [pyroTargets])
  useEffect(() => {
    setPyroDraft(createPyroDraft())
  }, [projectKey])

  const previewTimeline = (proj: ShowProject, ms: number) => {
    const states = evaluateShowProjectAt(proj, ms, availableFixturesRef.current)
    const pyroCues = evaluatePyroCuesAt(proj, ms, pyroKindsRef.current)
    const pyroActive: Record<string, boolean> = {}
    for (const id in pyroCues) {
      if (Object.prototype.hasOwnProperty.call(pyroCues, id) && pyroCues[id].active) {
        pyroActive[id] = true
      }
    }
    liveFrameBus.publishLocalShowPreview(states, ms, false, pyroActive, pyroCues)
  }

  const fixtureKindsRef = useRef<Record<string, string>>({})
  fixtureKindsRef.current = useMemo(() =>
    Object.fromEntries(availableFixtures.map((fixture) => [fixture.id, fixture.kind])), [availableFixtures])

  const buildSyncProject = (proj: ShowProject): ShowProject => {
    return {
      ...proj,
      stageId: stageRef.current || proj.stageId,
      fixtureKinds: { ...proj.fixtureKinds, ...fixtureKindsRef.current },
      pyroKinds: { ...proj.pyroKinds, ...pyroKindsRef.current },
      baseStates: {},
    }
  }

  const buildLiveSyncPayload = (proj: ShowProject): ShowProject => {
    const base = buildSyncProject(proj)
    const trackTargets = new Map<string, string[]>()
    for (const tr of base.tracks) {
      if (tr.targetIds && tr.targetIds.length > 0) {
        trackTargets.set(tr.id, tr.targetIds)
      }
    }
    let changed = false
    const compactClips = base.clips.map((c) => {
      if (c.targetIds && c.targetIds.length > 0) {
        const trIds = trackTargets.get(c.trackId)
        if (trIds && sameStringArray(c.targetIds, trIds)) {
          changed = true
          return { ...c, targetIds: undefined }
        }
      }
      return c
    })
    return {
      ...base,
      audio: undefined,
      markers: undefined,
      clips: changed ? compactClips : base.clips,
    }
  }

  const handleUpload = async () => {
    if (uploading || !connected || !effectiveStageId || !hasActiveProjectRef.current) return
    setUploading(true)
    try {
      if (uploadedRef.current && uploadedRef.current.status === 'paused') {
        const stopped = await sendServer('stop')
        if (!stopped) return
      }
      await ShowAPI.upload(buildLiveSyncPayload(projectRef.current))
      setLocalProject('')
      setServerDirtyKey('')
      onToast(COPY.show.uploaded)
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err))
    } finally {
      setUploading(false)
    }
  }

  const pendingLiveSyncProjRef = useRef<ShowProject | null>(null)

  const syncProjectLive = (proj: ShowProject, immediate = false) => {
    if (!hasBridge()) return
    pendingLiveSyncProjRef.current = proj
    if (autoSyncTimerRef.current !== null) {
      window.clearTimeout(autoSyncTimerRef.current)
      autoSyncTimerRef.current = null
    }
    if (immediate) {
      pendingLiveSyncProjRef.current = null
      void ShowAPI.syncProject(buildLiveSyncPayload(proj)).catch(() => {})
      return
    }
    autoSyncTimerRef.current = window.setTimeout(() => {
      autoSyncTimerRef.current = null
      const latest = pendingLiveSyncProjRef.current
      pendingLiveSyncProjRef.current = null
      if (latest) {
        void ShowAPI.syncProject(buildLiveSyncPayload(latest)).catch(() => {})
      }
    }, playingRef.current ? 120 : 350)
  }

  const showProject = (next: ShowProject) => {
    hasExplicitProjectRef.current = true
    hasActiveProjectRef.current = true
    setHasActiveProject(true)
    projectRef.current = next
    setProject(next)
    syncProjectLive(next)
  }

  const commitProject = (proj: ShowProject, manual = false) => {
    if (!hasActiveProjectRef.current || !proj.id || proj.id === EMPTY_PROJECT_ID) return
    const next = {
      ...proj,
      stageId: proj.stageId || stageRef.current,
      fixtureKinds: { ...proj.fixtureKinds, ...fixtureKindsRef.current },
      pyroKinds: { ...proj.pyroKinds, ...pyroKindsRef.current },
      updatedAt: Date.now(),
    }
    if (!manual && uploadedRef.current && uploadedRef.current.id === next.id) {
      setServerDirtyKey(projectKeyRef.current)
    }
    showProject(next)
    setProjects((prev) => [next, ...prev.filter((item) => item.id !== next.id)])
    autosave.save(next, manual)
  }

  useEffect(() => {
    return () => {
      beatAbortRef.current?.abort()
      beatAbortRef.current = null
      if (autoSyncTimerRef.current !== null) {
        window.clearTimeout(autoSyncTimerRef.current)
        autoSyncTimerRef.current = null
      }
    }
  }, [])

  const loadClipIntoStaging = (clip: TimelineClip, sourceProj?: ShowProject) => {
    if (clip.kind !== 'patch') return
    let loadedPatch: CuePatch
    let loadedStagger = clip.staggerTicks ?? 0
    if (clip.keyframes && clip.keyframes.length > 0) {
      const localMs = Math.max(
        0,
        Math.min(clip.durationMs, Math.round((playheadRef.current - clip.startMs) / 10) * 10),
      )
      loadedPatch = evaluateClipPatchAt(clip, localMs)
      loadedStagger = evaluateClipStaggerAt(clip, localMs)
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
    draftStaggerTicksRef.current = loadedStagger
    setDraftStaggerTicks(loadedStagger)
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
    if (undoStackRef.current.length > 40) {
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
    commitProject(nextProj)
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
    commitProject(nextProj)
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
  }

  useEffect(() => {
    if (!hasBridge()) {
      setProjectsLoaded(true)
      return
    }
    let cancelled = false
    void ShowAPI.listProjects().then((items) => {
      if (cancelled) return
      const list = items ?? []
      setProjects((prev) => {
        const ids = new Set(prev.map((p) => p.id))
        const merged = [...prev, ...list.filter((p) => !ids.has(p.id))]
        merged.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
        return merged
      })
      setProjectsLoaded(true)
    }).catch((err) => {
      if (!cancelled) {
        onToast(err instanceof Error ? err.message : '工程读取失败')
        setProjectsLoaded(true)
      }
    })
    return () => { cancelled = true }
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
      setPeaks([])
      return
    }
    if (!hasBridge()) return

    let cancelled = false
    decodeAudio(key)
      .then((audioBuf) => {
        if (cancelled) return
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
        const current = projectRef.current
        if (current.audio?.mediaKey === key && current.audio.durationMs !== durMs) {
          setProject({
            ...current,
            durationMs: Math.max(current.durationMs, durMs),
            audio: { ...current.audio, durationMs: durMs },
          })
        }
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

  const timelineMarkers = project.markers ?? EMPTY_MARKERS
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
    const observer = new ResizeObserver(([entry]) => {
      const { width: w, height: h } = entry.contentRect
      if (!w || !h) return
      const scale = window.devicePixelRatio
      const width = Math.round(w * scale)
      const height = Math.round(h * scale)
      if (cvs.width !== width) cvs.width = width
      if (cvs.height !== height) cvs.height = height
      ctx.setTransform(scale, 0, 0, scale, 0, 0)
      const colors = getThemeColors()
      ctx.fillStyle = colors.canvas
      ctx.fillRect(0, 0, w, h)
      ctx.fillStyle = colors.hairlineSubtle
      ctx.fillRect(0, Math.floor(h / 2), w, 1)
      for (let i = 0; i < peaks.length; i++) {
        const amp = Math.max(2, peaks[i] * (h - 10))
        ctx.fillStyle = peaks[i] >= 0.75 ? colors.waveformCoral : colors.waveform
        ctx.fillRect(((i + 0.5) / peaks.length) * w - 0.75, (h - amp) / 2, 1.5, amp)
      }
      const durMs = project.durationMs
      if (durMs <= 0) return
      for (const b of activeBeats) {
        const x = (b / durMs) * w
        ctx.fillStyle = manualBeatSet.has(b) ? colors.cyan : colors.waveformCoral
        ctx.fillRect(x, h - 8, 1.5, 8)
      }
      for (const mk of timelineMarkers) {
        const x = (mk.timeMs / durMs) * w
        ctx.fillStyle = mk.color === 'alt' ? colors.cyan : colors.ok
        ctx.fillRect(x - 1, 0, 2, 7)
      }
    })
    observer.observe(cvs)
    return () => observer.disconnect()
  }, [peaks, project.durationMs, activeBeats, manualBeatSet, timelineMarkers])

  useEffect(() => {
    if (
      !scrubbingRef.current &&
      !scrubberDraggingRef.current &&
      !playback?.playing &&
      playback?.timeMs !== undefined &&
      !serverMode
    ) {
      setPlayheadMs(playback.timeMs)
    }
  }, [playback?.playing, playback?.timeMs, serverMode])

  const syncViewRange = (nextScrollLeft: number, nextClientW?: number, force = false) => {
    scrollLeftRef.current = nextScrollLeft
    if (nextClientW !== undefined && nextClientW > 0) {
      scrollerWidthRef.current = nextClientW
    }
    const laneVisW = Math.max(320, scrollerWidthRef.current - 216)
    const overscan = Math.max(320, Math.round(laneVisW * 0.45))
    const threshold = Math.max(120, Math.round(laneVisW * 0.18))
    const cur = viewRangeRef.current
    const visStart = Math.max(0, nextScrollLeft)
    const visEnd = nextScrollLeft + laneVisW
    if (
      force ||
      (visStart < cur.startPx + threshold && cur.startPx > 0) ||
      visEnd > cur.endPx - threshold
    ) {
      const startPx = Math.max(0, Math.floor((visStart - overscan) / 80) * 80)
      const endPx = Math.ceil((visEnd + overscan) / 80) * 80
      if (startPx !== cur.startPx || endPx !== cur.endPx) {
        const next = { startPx, endPx }
        viewRangeRef.current = next
        setViewRange(next)
      }
    }
  }

  const hasAnyKeyframesRef = useRef(false)

  useEffect(() => {
    if (!active || !hasAnyKeyframesRef.current) {
      kfNodesRef.current = []
      return
    }
    const root = tracksScrollRef.current
    if (!root) {
      kfNodesRef.current = []
      return
    }
    const els = root.querySelectorAll<HTMLElement>('.mk-kf-diamond')
    const cached: Array<{ el: HTMLElement; absMs: number; active: boolean }> = new Array(els.length)
    for (let i = 0; i < els.length; i++) {
      const el = els[i]
      cached[i] = {
        el,
        absMs: Number(el.dataset.kfMs),
        active: el.classList.contains('active'),
      }
    }
    kfNodesRef.current = cached
  }, [project.clips, viewRange, pxPerSec, active])

  const syncActiveKeyframesDOM = (ms: number) => {
    const cached = kfNodesRef.current
    if (cached.length === 0) return
    for (let i = 0; i < cached.length; i++) {
      const item = cached[i]
      const nextActive = Math.abs(item.absMs - ms) <= KEYFRAME_HIT_TOLERANCE_MS
      if (nextActive !== item.active) {
        item.active = nextActive
        item.el.classList.toggle('active', nextActive)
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
        const position = formatMs(clamped)
        const txt = `${position} / ${formatMs(maxMs)}`
        if (forceMeta || txt !== lastTimecodeTextRef.current) {
          lastTimecodeTextRef.current = txt
          timecodeRef.current.textContent = txt
          if (waveFlagRef.current) {
            waveFlagRef.current.textContent = position
            waveFlagRef.current.style.transform = `translateX(-${pct}%)`
          }
        }
      }
      if (scrubberRef.current && !scrubberDraggingRef.current) {
        const rounded = Math.round(clamped)
        if (forceMeta || rounded !== lastScrubberValRef.current) {
          lastScrubberValRef.current = rounded
          setRulerValue(scrubberRef.current, rounded)
        }
      }
      if (!scrubbingRef.current && !scrubberDraggingRef.current) {
        syncActiveKeyframesDOM(clamped)
      }
    }
  }

  const scrollPlayheadIntoView = (ms: number, mode: 'center' | 'follow') => {
    const scroller = tracksScrollRef.current
    if (!scroller) return
    const clientW = scrollerWidthRef.current > 0 ? scrollerWidthRef.current : scroller.clientWidth
    const visibleW = Math.max(80, clientW - 216)
    const maxScroll = Math.max(0, scroller.scrollWidth - scroller.clientWidth)
    const px = (ms / 1000) * pxPerSecRef.current
    if (mode === 'center') {
      const targetLeft = Math.max(0, Math.min(maxScroll, px - visibleW * 0.4))
      if (Math.abs(targetLeft - scroller.scrollLeft) >= 1) {
        scroller.scrollLeft = targetLeft
        syncViewRange(targetLeft)
      }
      return
    }
    const curLeft = scrollLeftRef.current
    const rightMargin = Math.min(80, visibleW * 0.15)
    const leftMargin = Math.min(48, visibleW * 0.1)
    if (px > curLeft + visibleW - rightMargin) {
      if (curLeft >= maxScroll - 1) return
      const targetLeft = Math.max(0, Math.min(maxScroll, px - visibleW * 0.25))
      if (Math.abs(targetLeft - scroller.scrollLeft) >= 1) {
        scroller.scrollLeft = targetLeft
        syncViewRange(targetLeft)
      }
    } else if (px < curLeft + leftMargin) {
      if (curLeft <= 0) return
      const targetLeft = Math.max(0, Math.min(maxScroll, px - leftMargin))
      if (Math.abs(targetLeft - scroller.scrollLeft) >= 1) {
        scroller.scrollLeft = targetLeft
        syncViewRange(targetLeft)
      }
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
    out.sort((a, b) => a - b)
    let w = 0
    for (let i = 0; i < out.length; i++) {
      if (w === 0 || out[i] !== out[w - 1]) {
        out[w++] = out[i]
      }
    }
    out.length = w
    return out
  }

  const findSnap = (candidateMs: number, targets: number[]): number | null => {
    const n = targets.length
    if (!snapEnabledRef.current || n === 0) return null
    const tolMs = (8 / Math.max(1, pxPerSecRef.current)) * 1000
    let lo = 0
    let hi = n
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (targets[mid] < candidateMs) lo = mid + 1
      else hi = mid
    }
    let best: number | null = null
    let bestDiff = tolMs + 1
    if (lo < n) {
      const diff = Math.abs(targets[lo] - candidateMs)
      if (diff <= tolMs && diff < bestDiff) {
        bestDiff = diff
        best = targets[lo]
      }
    }
    if (lo > 0) {
      const diff = Math.abs(targets[lo - 1] - candidateMs)
      if (diff <= tolMs && diff < bestDiff) {
        best = targets[lo - 1]
      }
    }
    return best
  }

  useEffect(() => {
    if (!playingRef.current && !scrubbingRef.current && !scrubberDraggingRef.current) {
      applyPlayheadDOM(playheadMs, undefined, true)
    }
  }, [playheadMs])

  useLayoutEffect(() => {
    applyPlayheadDOM(playheadRef.current, undefined, true)
  }, [pxPerSec, project.durationMs, serverShow?.durationMs, serverDirty, hasActiveProject])

  useEffect(() => {
    if (!active) return
    return liveFrameBus.subscribeShowTime((tMs, isPlaying, reset) => {
      if (serverRef.current) return
      const now = performance.now()
      const ps = pendingSeekRef.current
      if (ps) {
        if (now < ps.expiresPerf) {
          if (Math.abs(tMs - ps.targetMs) <= 400) {
            pendingSeekRef.current = null
          } else if (!reset) {
            return
          }
        } else {
          pendingSeekRef.current = null
        }
      }
      if (!isPlaying) {
        const wasPlaying = playClockRef.current.playing
        playClockRef.current = { baseMs: tMs, syncPerf: now, playing: false }
        if ((reset || wasPlaying) && !scrubbingRef.current && !scrubberDraggingRef.current && !dragKeyframeRef.current) {
          applyPlayheadDOM(tMs, now, true)
        }
        return
      }
      const cur = playClockRef.current
      const predicted = cur.playing ? cur.baseMs + (now - cur.syncPerf) : tMs
      const drift = tMs - predicted
      if (reset || !cur.playing || Math.abs(drift) > 300) {
        playClockRef.current = { baseMs: tMs, syncPerf: now, playing: true }
        if (!scrubbingRef.current && !scrubberDraggingRef.current && !dragKeyframeRef.current) {
          applyPlayheadDOM(tMs, now, true)
        }
      } else {
        playClockRef.current = {
          baseMs: predicted + drift * 0.15,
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
    const initMs = Math.max(0, serverRef.current?.timeMs ?? liveFrameBus.getShowSnapshot().timeMs)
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
      if (!scrubbingRef.current && !scrubberDraggingRef.current && !dragKeyframeRef.current) {
        const tMs =
          clamped < playheadRef.current && playheadRef.current - clamped < 300
            ? playheadRef.current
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
    if (!serverMode && !playback?.playing) {
      setPlayheadMs(liveFrameBus.getShowSnapshot().timeMs)
    }
  }, [playback?.playing, serverMode])

  useEffect(() => {
    if (
      !serverShow ||
      serverShow.status === 'stopped' ||
      !connected ||
      scrubbingRef.current ||
      scrubberDraggingRef.current ||
      dragKeyframeRef.current
    ) {
      return
    }
    const playing = serverShow.status === 'playing'
    if (!playing && serverDirtyRef.current) return
    const time = serverShow.timeMs
    const now = performance.now()
    const ps = pendingSeekRef.current
    if (ps) {
      if (now < ps.expiresPerf) {
        if (Math.abs(time - ps.targetMs) <= 400) {
          pendingSeekRef.current = null
        } else {
          return
        }
      } else {
        pendingSeekRef.current = null
      }
    }
    const showKey = `${serverShow.id}:${serverShow.status}`
    const samePlayingSession = playing && playClockRef.current.playing && lastServerShowKeyRef.current === showKey
    lastServerShowKeyRef.current = showKey
    if (samePlayingSession) {
      const predicted = playClockRef.current.baseMs + (now - playClockRef.current.syncPerf)
      const drift = time - predicted
      if (Math.abs(drift) <= 350) {
        playClockRef.current = { baseMs: predicted + drift * 0.12, syncPerf: now, playing: true }
        return
      }
    }
    playClockRef.current = { baseMs: time, syncPerf: now, playing }
    if (!playing) setPlayheadMs(time)
    applyPlayheadDOM(time, now, true)
    const audio = audioRef.current
    if (audio && project.audio?.mediaKey) {
      const target = Math.max(0, time - (project.audio.offsetMs || 0)) / 1000
      if (Math.abs(audio.currentTime - target) > (playing ? 0.25 : 0.02)) audio.currentTime = target
    }
  }, [serverShow?.timeMs, serverShow?.status, serverShow?.id, connected, active])

  const seekToMs = (ms: number, immediate = false, scrollMode?: 'center' | 'follow') => {
    const maxMs = Math.max(10, durationMsRef.current)
    const clamped = Math.max(0, Math.min(maxMs, Math.round(ms / 10) * 10))
    if (immediate) {
      if (activeScrubRafRef.current !== null) {
        cancelAnimationFrame(activeScrubRafRef.current)
        activeScrubRafRef.current = null
      }
      pendingScrubScrollModeRef.current = null
      playClockRef.current = {
        baseMs: clamped,
        syncPerf: performance.now(),
        playing: playingRef.current,
      }
      pendingSeekRef.current = {
        targetMs: clamped,
        expiresPerf: performance.now() + 600,
      }
      applyPlayheadDOM(clamped, undefined, true)
      if (scrollMode) {
        scrollPlayheadIntoView(clamped, scrollMode)
      }
      setPlayheadMs(clamped)
      setPreviewMode('timeline')
      const audio = audioRef.current
      if (audio) {
        audio.currentTime = Math.max(0, clamped - audioOffsetMsRef.current) / 1000
      }
      const remote = serverRef.current
      if (remote && remote.status !== 'stopped' && (!serverDirtyRef.current || remote.status === 'playing')) {
        void sendServer('seek', { timeMs: Math.round(clamped) })
      } else if (hasBridge()) {
        if (pendingLiveSyncProjRef.current) {
          syncProjectLive(pendingLiveSyncProjRef.current, true)
        }
        void ShowAPI.seek(clamped)
      }
      return
    }
    applyPlayheadDOM(clamped, performance.now(), false)
    if (scrollMode) {
      pendingScrubScrollModeRef.current = scrollMode
    }
    if (activeScrubRafRef.current === null) {
      activeScrubRafRef.current = requestAnimationFrame(() => {
        activeScrubRafRef.current = null
        const targetMs = lastScrubMsRef.current
        const pendingScroll = pendingScrubScrollModeRef.current
        pendingScrubScrollModeRef.current = null
        if (pendingScroll) {
          scrollPlayheadIntoView(targetMs, pendingScroll)
        }
        if (!playingRef.current && previewModeRef.current === 'timeline') {
          previewTimeline(projectRef.current, targetMs)
        }
      })
    }
  }

  const handleNudgeMs = async (deltaMs: number) => {
    if (serverRef.current) {
      await sendServer('nudge', { deltaMs })
      return
    }
    if (playingRef.current && hasBridge()) {
      try {
        const nextMs = await ShowAPI.nudge(deltaMs)
        const clock = playClockRef.current
        const liveMs = clock.playing
          ? clock.baseMs + (performance.now() - clock.syncPerf)
          : nextMs
        const audio = audioRef.current
        if (audio && projectRef.current.audio?.mediaKey) {
          audio.currentTime = Math.max(0, liveMs - audioOffsetMsRef.current) / 1000
        }
        scrollPlayheadIntoView(liveMs, 'follow')
      } catch (err) {
        onToast(err instanceof Error ? err.message : '同步微调失败')
      }
      return
    }
    seekToMs(playheadRef.current + deltaMs, true, 'follow')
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
      const pps = Math.max(1, pxPerSecRef.current)
      const laneLeft = left - 216
      const laneRight = right - 216
      if (laneRight < 0) return hits
      const minStartMs = (laneLeft / pps) * 1000 - (4 / pps) * 1000
      const maxStartMs = (laneRight / pps) * 1000
      const byTrack = clipsByTrackRef.current
      for (const [trackId, row] of cur.trackRows) {
        if (row.bottom < top || row.top > bottom) continue
        const items = byTrack.get(trackId)
        if (!items || items.length === 0) continue
        let lo = 0
        let hi = items.length
        while (lo < hi) {
          const mid = (lo + hi) >>> 1
          if (items[mid].maxEndPrefixMs < minStartMs) lo = mid + 1
          else hi = mid
        }
        for (let i = lo; i < items.length; i++) {
          const c = items[i].clip
          if (c.startMs > maxStartMs) break
          const clipL = 216 + (c.startMs / 1000) * pps
          const clipR = clipL + Math.max(3, (c.durationMs / 1000) * pps)
          if (!(clipR < left || clipL > right)) {
            hits.add(c.id)
          }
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

    const setGhostTrackDOM = (pos: GhostTrackPos, kind: TimelineTrack['kind'], prevPos: GhostTrackPos) => {
      const name = kind === 'pyro' ? '烟火轨' : kind === 'fixture' ? '灯具轨' : '快照轨'
      const topEl = ghostTrackTopRef.current
      const botEl = ghostTrackBottomRef.current
      if (topEl) {
        topEl.style.display = pos === 'top' ? 'grid' : 'none'
        if (pos === 'top' && ghostTrackTopLabelRef.current) {
          ghostTrackTopLabelRef.current.textContent = `松手新建${name}（上方）`
        }
      }
      if (botEl) {
        botEl.style.display = pos === 'bottom' ? 'grid' : 'none'
        if (pos === 'bottom' && ghostTrackBottomLabelRef.current) {
          ghostTrackBottomLabelRef.current.textContent = `松手新建${name}（下方）`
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
              previewTimeline(projectRef.current, lastScrubMsRef.current)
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
                cur.clipElMap.get(prevId)?.classList.remove('multi-hover')
              }
            }
            for (const nextId of nextHovered) {
              if (!cur.hoveredIds.has(nextId)) {
                cur.clipElMap.get(nextId)?.classList.add('multi-hover')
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
                  if (lane.kind === sd.source.kind) {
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
              setGhostTrackDOM(cur.ghostTrack, cur.source.kind, cur.appliedGhostTrack)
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
          const minStart = d.minStart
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
                  if (lane.kind === trackKindFor(d.kind)) {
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
                  trackKindFor(cur.kind),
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
                previewTimeline(updatedProj, cur.clipStartMs + cur.lastOffsetMs)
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
              for (const fid of clipTargets(c, projectRef.current.tracks)) targetSet.add(fid)
            }
            const boundTargets = Array.from(targetSet)
            const newTrack: TimelineTrack =
              d.kind === 'scene'
                ? { id: trId, name: '快照轨', kind: 'scene', muted: false }
                : d.kind === 'pyro' ? makePyroTrack(boundTargets, trId)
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
                targetIds: c.kind === 'pyro' ? clipTargets(c, projectRef.current.tracks) : c.targetIds,
                startMs: Math.max(0, c.startMs + d.lastDtMs),
              }
            })
            const maxClipEnd = nextClips.reduce(
              (acc, c) => Math.max(acc, clipEnd(c, nextTracks)),
              projectRef.current.durationMs,
            )
            const nextProj: ShowProject = {
              ...projectRef.current,
              durationMs: maxClipEnd,
              tracks: nextTracks,
              clips: nextClips,
            }
            commitProject(nextProj)
            setActiveTrackId(trId)
          } else if (d.lastDtMs !== 0 || (d.canSwitchTrack && d.lastTargetTrackId !== d.originTrackId)) {
            pushHistory()
            const moveSet = new Set(d.items.map((x) => x.id))
            const nextClips = projectRef.current.clips.map((c) => {
              if (!moveSet.has(c.id)) return c
              return {
                ...c,
                trackId: d.canSwitchTrack ? d.lastTargetTrackId : c.trackId,
                targetIds: c.kind === 'pyro' ? clipTargets(c, projectRef.current.tracks) : c.targetIds,
                startMs: Math.max(0, c.startMs + d.lastDtMs),
              }
            })
            const maxClipEnd = nextClips.reduce(
              (acc, c) => Math.max(acc, clipEnd(c, projectRef.current.tracks)),
              projectRef.current.durationMs,
            )
            const nextProj: ShowProject = {
              ...projectRef.current,
              durationMs: maxClipEnd,
              clips: nextClips,
            }
            commitProject(nextProj)
            if (d.canSwitchTrack) setActiveTrackId(d.lastTargetTrackId)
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
              (acc, c) => Math.max(acc, clipEnd(c, projectRef.current.tracks)),
              projectRef.current.durationMs,
            )
            const nextProj: ShowProject = {
              ...projectRef.current,
              durationMs: maxClipEnd,
              clips: nextClips,
            }
            commitProject(nextProj)
            if (d.kind === 'patch' && selectedClipIdsRef.current.length === 1 && selectedClipIdsRef.current[0] === d.primaryId) {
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
            (acc, c) => Math.max(acc, clipEnd(c, projectRef.current.tracks)),
            projectRef.current.durationMs,
          )
          const nextProj: ShowProject = {
            ...projectRef.current,
            durationMs: maxClipEnd,
            clips: nextClips,
          }
          commitProject(nextProj)
          if (d.kind === 'patch' && selectedClipIdsRef.current.length === 1 && selectedClipIdsRef.current[0] === d.primaryId) {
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
            commitProject(nextProj)
            if (updatedClip) {
              const evaluated = evaluateClipPatchAt(updatedClip, dkf.lastOffsetMs)
              draftRef.current = evaluated
              setDraft(evaluated)
              const evaluatedStagger = evaluateClipStaggerAt(updatedClip, dkf.lastOffsetMs)
              draftStaggerTicksRef.current = evaluatedStagger
              setDraftStaggerTicks(evaluatedStagger)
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
        const hadSelectedClips = selectedClipIdsRef.current.length > 0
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
          if (!m.additive && hits.length === 0 && hadSelectedClips) {
            timelineActionsRef.current.onSelectedIdsChange([])
          }
        } else {
          if (!m.additive) {
            setSelectedClipIds([])
            if (hadSelectedClips) {
              timelineActionsRef.current.onSelectedIdsChange([])
            }
          }
          const rect = m.laneEl.getBoundingClientRect()
          seekToMs(((e.clientX - rect.left) / pxPerSecRef.current) * 1000, true)
        }
      }

      if (scrubbingRef.current) {
        scrubbingRef.current = null
        seekToMs(lastScrubMsRef.current, true)
      }
      if (scrubberDraggingRef.current) {
        scrubberDraggingRef.current = false
        seekToMs(lastScrubMsRef.current, true, 'center')
      }

      const sd = stagingDragRef.current
      if (sd) {
        stagingDragRef.current = null
        setGhostTrackDOM('none', 'fixture', sd.appliedGhostTrack)
        setStagingDragMeta(null)
        if (dropPreviewRef.current) {
          dropPreviewRef.current.style.display = 'none'
        }
        if (sd.source.kind === 'pyro') {
          if (sd.hoverTrackId || sd.ghostTrack !== 'none') {
            insertPyroClip(sd.source.draft, sd.hoverTrackId, sd.hoverStartMs, sd.ghostTrack)
          }
        } else if (sd.hoverTrackId) {
          commitLockedClip(
            sd.hoverTrackId,
            sd.hoverStartMs,
            sd.durationMs,
            sd.staggerTicks,
            sd.label,
            sd.targetIds,
            sd.source.patch,
            sd.colorTag,
          )
        } else if (sd.ghostTrack !== 'none') {
          createTrackAndCommitClip(
            sd.targetIds,
            sd.source.patch,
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

    const onCancel = () => {
      scrubberDraggingRef.current = false
    }

    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    window.addEventListener('pointercancel', onCancel)
    window.addEventListener('blur', onCancel)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('blur', onCancel)
      scrubberDraggingRef.current = false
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

  const editingPyro = selectedClip?.kind === 'pyro'
  const showPyro = selectedClip ? editingPyro : pyroDomain
  const targetKind = (id: string) => {
    const kind = pyroKindsRef.current[id] ?? project.pyroKinds?.[id]
    return PYRO_KINDS.includes(kind) ? kind : undefined
  }
  const pyroClipIds = editingPyro ? clipTargets(selectedClip, project.tracks) : []
  const activePyro: PyroDraft = editingPyro ? {
    deviceKind: targetKind(pyroClipIds[0]) ?? pyroDraft.deviceKind,
    targetIds: pyroClipIds,
    pyroAction: selectedClip.pyroAction ?? 'fire',
    pyroPatch: selectedClip.pyroPatch ?? {},
    durationMs: selectedClip.durationMs,
    staggerTicks: selectedClip.staggerTicks ?? 0,
    label: selectedClip.label,
  } : pyroDraft
  const switchDomain = (isPyro: boolean) => {
    if (isPyro !== showPyro) setSelectedClipIds([])
    setPyroDomain(isPyro)
    if (isPyro) setPreviewMode('timeline')
  }
  const selectPyro = (ids: string[]) => {
    const kind = targetKind(ids[0]) ?? activePyro.deviceKind
    setSelectedClipIds([])
    setPyroDomain(true)
    setPreviewMode('timeline')
    setPyroDraft({ ...(kind === activePyro.deviceKind ? activePyro : createPyroDraft(kind)), targetIds: ids })
  }

  useEffect(() => {
    if (selectedClip) setPyroDomain(selectedClip.kind === 'pyro')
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

  useEffect(() => {
    const targetClip =
      selectedClip && selectedClip.kind === 'patch' && (selectedClip.keyframes?.length ?? 0) > 0
        ? selectedClip
        : null
    if (!targetClip) return
    const localMs = Math.max(
      0,
      Math.min(targetClip.durationMs, Math.round((playheadMs - targetClip.startMs) / 10) * 10),
    )
    const evaluated = evaluateClipPatchAt(targetClip, localMs)
    draftRef.current = evaluated
    setDraft(evaluated)
    const evaluatedStagger = evaluateClipStaggerAt(targetClip, localMs)
    draftStaggerTicksRef.current = evaluatedStagger
    setDraftStaggerTicks(evaluatedStagger)
  }, [selectedClip?.id, selectedClip?.startMs, playheadMs])

  const timelineWidth = Math.max(760, Math.ceil((project.durationMs / 1000) * pxPerSec) + 240)

  const stepSec = pxPerSec >= 72 ? 1 : pxPerSec >= 34 ? 2 : 5
  const rulerTicks = useMemo(() => {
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
  }, [project.durationMs, pxPerSec, stepSec, viewRange])

  const prevTrackClipsCacheRef = useRef<
    Map<string, { raw: TimelineClip[]; indexed: IndexedTrackClip[] }>
  >(new Map())

  const { clipsByTrack, clipById } = useMemo(() => {
    const rawByTrack = new Map<string, TimelineClip[]>()
    const idMap = new Map<string, TimelineClip>()
    let hasKfs = false
    for (let i = 0; i < project.clips.length; i++) {
      const c = project.clips[i]
      idMap.set(c.id, c)
      if (!hasKfs && c.keyframes && c.keyframes.length > 0) hasKfs = true
      let arr = rawByTrack.get(c.trackId)
      if (!arr) {
        arr = []
        rawByTrack.set(c.trackId, arr)
      }
      arr.push(c)
    }
    hasAnyKeyframesRef.current = hasKfs

    const prevCache = prevTrackClipsCacheRef.current
    const nextCache = new Map<string, { raw: TimelineClip[]; indexed: IndexedTrackClip[] }>()
    const outMap = new Map<string, IndexedTrackClip[]>()

    for (const [trackId, raw] of rawByTrack) {
      const prev = prevCache.get(trackId)
      let unchanged = Boolean(prev && prev.raw.length === raw.length)
      if (unchanged && prev) {
        for (let i = 0; i < raw.length; i++) {
          if (prev.raw[i] !== raw[i]) {
            unchanged = false
            break
          }
        }
      }
      if (unchanged && prev) {
        nextCache.set(trackId, prev)
        outMap.set(trackId, prev.indexed)
        continue
      }
      const sortedRaw = [...raw].sort((a, b) =>
        a.startMs !== b.startMs ? a.startMs - b.startMs : a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
      )
      let maxEndPrefix = 0
      const indexed: IndexedTrackClip[] = sortedRaw.map((c) => {
        const endMs = c.startMs + Math.max(10, c.durationMs)
        if (endMs > maxEndPrefix) maxEndPrefix = endMs
        return {
          clip: c,
          endMs,
          maxEndPrefixMs: maxEndPrefix,
          sortedKfs: getIndexedKeyframes(c),
        }
      })
      nextCache.set(trackId, { raw, indexed })
      outMap.set(trackId, indexed)
    }
    prevTrackClipsCacheRef.current = nextCache
    return { clipsByTrack: outMap, clipById: idMap }
  }, [project.clips])

  const clipsByTrackRef = useRef(clipsByTrack)
  clipsByTrackRef.current = clipsByTrack
  const clipByIdRef = useRef(clipById)
  clipByIdRef.current = clipById

  const prevSelByTrackRef = useRef<Map<string, readonly string[]>>(new Map())

  const selectedIdsByTrack = useMemo(() => {
    const grouped = new Map<string, string[]>()
    for (let i = 0; i < selectedClipIds.length; i++) {
      const id = selectedClipIds[i]
      const c = clipById.get(id)
      if (!c) continue
      let arr = grouped.get(c.trackId)
      if (!arr) {
        arr = []
        grouped.set(c.trackId, arr)
      }
      arr.push(id)
    }
    const prev = prevSelByTrackRef.current
    const next = new Map<string, readonly string[]>()
    for (const [trackId, arr] of grouped) {
      const oldArr = prev.get(trackId)
      if (oldArr && sameStringArray(oldArr, arr)) {
        next.set(trackId, oldArr)
      } else {
        next.set(trackId, arr)
      }
    }
    prevSelByTrackRef.current = next
    return next
  }, [selectedClipIds, clipById])

  useLayoutEffect(() => {
    syncActiveKeyframesDOM(playheadRef.current)
  }, [clipsByTrack, viewRange, pxPerSec, project.tracks])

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
    const mirrorServer =
      active &&
      serverActive &&
      snapshot &&
      serverShow &&
      (serverShow.status === 'playing' || (!serverDirty && previewMode === 'timeline'))
    if (mirrorServer) {
      const udpLive = liveFrameBus.getUdpSnapshot().map.size > 0
      if (udpLive) {
        if (mirroredUdpRef.current) return
        mirroredUdpRef.current = true
        liveFrameBus.publishLocalShowPreview({}, serverShow.timeMs, serverShow.status === 'playing')
      } else {
        mirroredUdpRef.current = false
        const states = Object.fromEntries((snapshot.fixtures ?? [])
          .filter((fixture) => fixture.stageId === serverShow.stageId && fixture.state?.effect)
          .map((fixture) => [fixture.id, fixture.state]))
        liveFrameBus.publishLocalShowPreview(states, serverShow.timeMs, serverShow.status === 'playing')
      }
      return
    }
    mirroredUdpRef.current = false
    if (!active || playback?.playing) return
    if (previewMode === 'staging' && showPyro) {
      const states = evaluateShowProjectAt(project, playheadMs, availableFixtures)
      const pyroActive = Object.fromEntries(activePyro.targetIds.map((id) => [id, true]))
      const pyroCues = Object.fromEntries(
        activePyro.targetIds.map((id) => [
          id,
          { active: true, mode: 'hold' as const, patch: activePyro.pyroPatch },
        ]),
      )
      liveFrameBus.publishLocalShowPreview(states, playheadMs, false, pyroActive, pyroCues)
    } else if (previewMode === 'staging') {
      const states = evaluateStagingDraft(draft, selectedIds, availableFixtures, draftStaggerTicks)
      liveFrameBus.publishLocalShowPreview(states, playheadMs, false)
    } else {
      previewTimeline(project, playheadMs)
    }
  }, [active, playback?.playing, previewMode, draft, draftStaggerTicks, selectedIds, availableFixtures,
    showPyro, activePyro.targetIds, pyroTargets, project, playheadMs, serverShow, serverDirty, snapshot])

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
        clip: cloneClip(c.kind === 'pyro' ? { ...c, targetIds: clipTargets(c, projectRef.current.tracks) } : c),
      })),
    }
  }

  const pasteClipsAt = (targetMs: number, preferTrackId?: string) => {
    const cb = clipboardRef.current
    if (!cb || cb.items.length === 0) return
    const p = projectRef.current
    const tracks = [...p.tracks]
    pushHistory()
    const snappedBase = Math.max(0, Math.round(targetMs / 10) * 10)
    const nowSeq = Date.now()
    const added = cb.items.map((item, idx) => {
      const cloned = cloneClip(item.clip)
      const kind = trackKindFor(cloned.kind)
      let targetTrack = tracks.find((t) => t.id === cloned.trackId && t.kind === kind)
      if (preferTrackId && cb.items.length === 1) {
        const pt = tracks.find((t) => t.id === preferTrackId)
        if (pt?.kind === kind) {
          targetTrack = pt
        }
      }
      if (!targetTrack) {
        const fallback = tracks[item.trackIndex]
        targetTrack = fallback?.kind === kind ? fallback : tracks.find((t) => t.kind === kind)
      }
      if (!targetTrack) {
        targetTrack = {
          id: `trk-${nowSeq}-${idx}`, kind, muted: false, targetIds: cloned.targetIds,
          name: kind === 'pyro' ? '烟火轨' : kind === 'scene' ? '快照轨' : '灯具轨',
        }
        tracks.push(targetTrack)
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
      tracks,
      durationMs: added.reduce((end, c) => Math.max(end, clipEnd(c, tracks)), p.durationMs),
      clips: [...p.clips, ...added],
    }
    commitProject(nextProj)
    setSelectedClipIds(added.map((c) => c.id))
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
    commitProject(nextProj)
    setSelectedClipIds((prev) => prev.filter((id) => !drop.has(id)))
    if (blackoutSet.size > 0 && hasBridge()) {
      void ShowAPI.blackoutFixtures(Array.from(blackoutSet))
    }
  }

  const splitClipAtMs = (clip: TimelineClip, atMs: number) => {
    const splitPoint = Math.round(atMs / 10) * 10
    if (splitPoint <= clip.startMs + 10 || splitPoint >= clip.startMs + clip.durationMs - 10) {
      onToast('播放头不在切片内')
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
    commitProject(nextProj)
    setSelectedClipIds([rightClip.id])
  }

  useEffect(() => {
    if (!active) return
    const onSpaceCapture = (e: KeyboardEvent) => {
      if (!hasActiveProjectRef.current || deleteModalRef.current || allProjectsOpenRef.current) return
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
      if (!hasActiveProjectRef.current || deleteModalRef.current || allProjectsOpenRef.current) return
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
    if (targetIds.length === 0) return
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
    commitProject(nextProj)
    setActiveTrackId(trackId)
    setSelectedClipIds([clip.id])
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
    if (targetIds.length === 0) return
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
    commitProject(nextProj)
    setActiveTrackId(trId)
    setSelectedClipIds([clip.id])
  }

  const resolveFixtureKind = (id: string): string | undefined => {
    const f = availableFixturesRef.current.find((x) => x.id === id)
    return f?.kind || projectRef.current.fixtureKinds?.[id]
  }

  const targetsHaveMotion = (ids: string[]) => {
    if (ids.length === 0) return true
    for (const id of ids) {
      const kind = resolveFixtureKind(id)
      if (!kind || supportsMotion(kind)) return true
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

  const handleStartDragToTrack = (e: React.MouseEvent, pyro?: PyroDraft) => {
    if (!hasActiveProjectRef.current) {
      onToast(stageRef.current ? '请先点击「新建工程」创建演出工程' : '请先绑定舞台')
      return
    }
    const ids = pyro?.targetIds ?? selectedIds
    if (ids.length === 0) return
    e.preventDefault()
    lastPointerRef.current = { x: e.clientX, y: e.clientY }
    const { scrollerRect, bodyOriginY, lanes } = captureLaneGeometry()
    const source: StagingDragState['source'] = pyro
      ? { kind: 'pyro', draft: pyro }
      : { kind: 'fixture', patch: normalizePatchForTargets(draft, ids) }
    const summary = source.kind === 'pyro'
      ? `${source.draft.pyroAction.toUpperCase()} · ${ids.length} 台`
      : draftLabelRef.current.trim() || summarizePatchLabel(source.patch, ids.length, targetsHaveMotion(ids))
    const colorTag = source.kind === 'pyro' ? 'var(--mk-pyro-cue)'
      : `#${((source.patch.color ?? 0xe59a3c) & 0xffffff).toString(16).padStart(6, '0')}`
    const durationMs = pyro?.durationMs ?? draftDurationMs
    stagingDragRef.current = {
      x: e.clientX,
      y: e.clientY,
      targetIds: [...ids],
      source,
      durationMs,
      staggerTicks: pyro?.staggerTicks ?? draftStaggerTicks,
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
    setStagingDragMeta({ label: summary, durationMs })
  }

  const addPyroTrack = () => {
    const current = projectRef.current
    const track = makePyroTrack(showPyro ? activePyro.targetIds : [])
    pushHistory()
    commitProject({ ...current, tracks: [...current.tracks, track] })
    setActiveTrackId(track.id)
    selectPyro(track.targetIds ?? [])
  }

  const insertPyroClip = (
    source: PyroDraft,
    trackId: string | null,
    atMs: number,
    ghost: GhostTrackPos = 'none',
  ) => {
    if (!hasActiveProjectRef.current) {
      onToast(stageRef.current ? '请先点击「新建工程」创建演出工程' : '请先绑定舞台')
      return
    }
    if (!source.targetIds.length) return
    const p = projectRef.current
    const target = ghost === 'none' ? p.tracks.find((t) => t.kind === 'pyro' && t.id === trackId) : null
    const track = target ?? makePyroTrack(source.targetIds)
    const tracks = target
      ? p.tracks.map((t) => t === target && !t.targetIds?.length ? { ...t, targetIds: [...source.targetIds] } : t)
      : ghost === 'top' ? [track, ...p.tracks] : [...p.tracks, track]
    const clip: TimelineClip = {
      id: `clip-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      trackId: track.id,
      kind: 'pyro',
      label: source.label || COPY.pyro.kinds[source.deviceKind],
      startMs: Math.max(0, Math.round(atMs / 10) * 10),
      durationMs: source.durationMs,
      easing: 'step',
      targetIds: [...source.targetIds],
      staggerTicks: source.staggerTicks,
      pyroAction: source.pyroAction,
      pyroPatch: filterPyroPatch(source.deviceKind, source.pyroPatch),
    }
    pushHistory()
    commitProject({
      ...p,
      tracks,
      clips: [...p.clips, clip],
      durationMs: Math.max(p.durationMs, clipEnd(clip, tracks)),
    })
    setPreviewMode('timeline')
    setActiveTrackId(track.id)
    setSelectedClipIds([clip.id])
  }

  const handleInsertAtPlayhead = (targetTrackId?: string, atMs?: number) => {
    if (!hasActiveProjectRef.current) {
      onToast(stageRef.current ? '请先点击「新建工程」创建演出工程' : '请先绑定舞台')
      return
    }
    const idsToUse = selectedIdsRef.current
    if (idsToUse.length === 0) return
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
    commitProject(nextProj)
    setSelectedClipIds([clip.id])
  }

  const bindSelectedToTrack = (trackId: string) => {
    const track = projectRef.current.tracks.find((t) => t.id === trackId)
    const targets = track?.kind === 'pyro' ? activePyro.targetIds : selectedIds
    if (!targets.length) return
    pushHistory()
    const frozen = [...targets]
    const nextProj: ShowProject = {
      ...projectRef.current,
      tracks: projectRef.current.tracks.map((tr) =>
        tr.id === trackId ? { ...tr, targetIds: frozen } : tr,
      ),
    }
    commitProject(nextProj)
    setActiveTrackId(trackId)
  }

  const deleteTrack = (trackId: string) => {
    const p = projectRef.current
    const tr = p.tracks.find((t) => t.id === trackId)
    const blackoutSet = new Set<string>(tr?.kind === 'fixture' ? tr.targetIds : [])
    for (const c of p.clips) {
      if (c.trackId === trackId && c.kind === 'patch') {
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
    commitProject(nextProj)
    setSelectedClipIds((prev) => prev.filter((id) => !removedClipIds.has(id)))
    if (blackoutSet.size > 0 && hasBridge()) {
      void ShowAPI.blackoutFixtures(Array.from(blackoutSet))
    }
  }

  const updateSelectedClip = (patch: Partial<TimelineClip>, recordHistory = true) => {
    if (!selectedClip) return
    if (recordHistory) pushHistory()
    const updated = { ...selectedClip, ...patch }
    const nextProj: ShowProject = {
      ...projectRef.current,
      clips: projectRef.current.clips.map((c) => (c.id === selectedClip.id ? updated : c)),
    }
    if (updated.kind === 'pyro' && (patch.startMs != null || patch.durationMs != null || patch.staggerTicks != null || patch.targetIds)) {
      nextProj.durationMs = Math.max(nextProj.durationMs, clipEnd(updated, nextProj.tracks))
    }
    commitProject(nextProj)
  }

  const changePyroDraft = (changes: Partial<PyroDraft>) => {
    if (!editingPyro) {
      setPyroDraft((current) => ({ ...current, ...changes }))
      return
    }
    const { deviceKind, ...patch } = changes
    if (deviceKind && selectedClip.label === COPY.pyro.kinds[activePyro.deviceKind]) {
      patch.label = COPY.pyro.kinds[deviceKind]
    }
    const previous = lastAutoSaveHistoryRef.current
    const now = performance.now()
    const continuous = !changes.pyroAction && !changes.targetIds
    const record = !continuous || previous.clipId !== selectedClip.id || now - previous.at > 350
    lastAutoSaveHistoryRef.current = { clipId: selectedClip.id, at: now }
    updateSelectedClip(patch, record)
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
    commitProject(nextProj)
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
          const targetIds = clipTargets(c, projectRef.current.tracks)
          const mergedSource: CuePatch = {
            ...normalizePatchForTargets({ ...evaluated, ...draftRef.current }, targetIds),
            staggerTicks: draftStaggerTicksRef.current,
          }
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
    commitProject(nextProj)
    if (removing) {
      const evaluated = evaluateClipPatchAt(updatedClip, clampedLocal)
      draftRef.current = evaluated
      setDraft(evaluated)
      const evaluatedStagger = evaluateClipStaggerAt(updatedClip, clampedLocal)
      draftStaggerTicksRef.current = evaluatedStagger
      setDraftStaggerTicks(evaluatedStagger)
    }
    if (!playback?.playing) setPreviewMode('timeline')
  }
  toggleElementKeyframeRef.current = toggleClipElementKeyframe

  const keyframeAtPlayhead = (clip: TimelineClip) => {
    const clampedLocal = Math.max(
      0,
      Math.min(clip.durationMs, Math.round((playheadRef.current - clip.startMs) / 10) * 10),
    )
    const sorted = sortKeyframes(clip.keyframes)
    const hit = sorted.find((k) => Math.abs(k.offsetMs - clampedLocal) <= KEYFRAME_HIT_TOLERANCE_MS)
    return { clampedLocal, hit }
  }

  const handleToggleKeyframeAtPlayhead = (clip: TimelineClip) => {
    const { clampedLocal, hit } = keyframeAtPlayhead(clip)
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
      commitProject(nextProj)
      const evaluated = evaluateClipPatchAt(updatedClip, clampedLocal)
      draftRef.current = evaluated
      setDraft(evaluated)
      const evaluatedStagger = evaluateClipStaggerAt(updatedClip, clampedLocal)
      draftStaggerTicksRef.current = evaluatedStagger
      setDraftStaggerTicks(evaluatedStagger)
      return
    }
    if (playheadRef.current < clip.startMs || playheadRef.current > clip.startMs + clip.durationMs) {
      seekToMs(clip.startMs + clampedLocal, true)
    }
    const basePatch: CuePatch = {
      ...evaluateClipPatchAt(clip, clampedLocal),
      staggerTicks: evaluateClipStaggerAt(clip, clampedLocal),
    }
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

  const handleStaggerTicksChange = (rawTicks: number) => {
    const nextTicks = Math.max(0, Math.min(40, Math.round(rawTicks) || 0))
    draftStaggerTicksRef.current = nextTicks
    setDraftStaggerTicks(nextTicks)
    if (!selectedClip || selectedClip.kind !== 'patch') return
    const animatedSet = collectAnimatedPatchKeys(selectedClip.keyframes)
    if (animatedSet.has('staggerTicks')) {
      const localMs = Math.max(
        0,
        Math.min(
          selectedClip.durationMs,
          Math.round((playheadRef.current - selectedClip.startMs) / 10) * 10,
        ),
      )
      if (
        playheadRef.current < selectedClip.startMs ||
        playheadRef.current > selectedClip.startMs + selectedClip.durationMs
      ) {
        seekToMs(selectedClip.startMs + localMs, true)
      }
      upsertClipKeyframeFields(selectedClip.id, localMs, { staggerTicks: nextTicks }, true)
      if (!playback?.playing) setPreviewMode('timeline')
      return
    }
    autoSaveSelectedClip({ staggerTicks: nextTicks })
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
    if (!clip || clip.kind !== 'patch') return

    const nowPerf = performance.now()
    if (
      lastAutoSaveHistoryRef.current.clipId !== clip.id ||
      nowPerf - lastAutoSaveHistoryRef.current.at > 600
    ) {
      pushHistory()
      lastAutoSaveHistoryRef.current = { clipId: clip.id, at: nowPerf }
    }

    const fallbackIds = clipTargets(clip, projectRef.current.tracks)
    const rawIds = overrides?.ids ?? selectedIdsRef.current
    const frozenIds = rawIds.length > 0 ? [...rawIds] : [...fallbackIds]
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
          staggerTicks: overrides?.staggerTicks !== undefined ? nextStagger : c.staggerTicks,
          targetIds: frozenIds.length > 0 ? frozenIds : c.targetIds,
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
        targetIds: frozenIds.length > 0 ? frozenIds : c.targetIds,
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
    commitProject(nextProj)
  }

  const handleStopBeatAnalysis = () => {
    beatAbortRef.current?.abort()
  }

  const handleAutoBeat = async () => {
    const curAudio = projectRef.current.audio
    if (!curAudio?.mediaKey) {
      onToast('未导入配乐')
      return
    }
    beatAbortRef.current?.abort()
    const ctrl = new AbortController()
    beatAbortRef.current = ctrl
    setBeatStatus('queued')
    setBeatPercent(0)
    setPartialBeats(null)

    try {
      const url = hasBridge() ? schemeUrl('showmedia', curAudio.mediaKey) : ''
      if (!url) {
        setBeatStatus('failed')
        setPartialBeats(null)
        onToast('音频读取失败')
        return
      }
      const buf = await fetch(url).then((r) => r.arrayBuffer())
      if (ctrl.signal.aborted) {
        setBeatStatus('stopped')
        setPartialBeats(null)
        return
      }
      let audioBuf: AudioBuffer
      const ctx = new AudioContext()
      try {
        audioBuf = await ctx.decodeAudioData(buf)
      } finally {
        await ctx.close()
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
        commitProject(nextProj)
        setBeatStatus(res.status)
        setBeatPercent(res.status === 'completed' ? 100 : latestPct)
      } else if (res.status === 'stopped') {
        setBeatStatus('stopped')
      } else {
        setBeatStatus('failed')
        onToast(res.message || '未识别到节拍')
      }
    } catch {
      if (beatAbortRef.current === ctrl) {
        beatAbortRef.current = null
      }
      setPartialBeats(null)
      setBeatStatus('failed')
      onToast('节拍分析失败')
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
    commitProject(nextProj)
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
    commitProject(nextProj)
  }

  const handleAddOrToggleBeatAtMs = (ms: number, toggleIfNear = false) => {
    const latestProj = projectRef.current
    const curAudio = latestProj.audio
    if (!curAudio) {
      onToast('未导入配乐')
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
    commitProject(nextProj)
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
    commitProject(nextProj)
    setBeatStatus('idle')
    setBeatPercent(0)
    setPartialBeats(null)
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
    commitProject(nextProj)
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
      onToast('没有节拍')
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
    commitProject(nextProj)
  }

  const splitClipByBeats = (clip: TimelineClip) => {
    const inside = activeBeatsRef.current.filter(
      (b) => b > clip.startMs + 20 && b < clip.startMs + clip.durationMs - 20,
    )
    if (inside.length === 0) {
      onToast('切片内没有节拍')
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
    commitProject(nextProj)
    setSelectedClipIds(segments.map((s) => s.id))
  }

  handleBeatAddShortcutRef.current = () => handleAddOrToggleBeatAtMs(playheadRef.current, false)
  handleMarkerShortcutRef.current = (color) => handleToggleMarkerAtMs(playheadRef.current, color)
  handleJumpShortcutRef.current = (dir) => handleJumpMarker(dir)

  const handleSave = () => {
    if (!hasActiveProjectRef.current) return
    commitProject(projectRef.current, true)
  }
  handleSaveRef.current = handleSave

  const startRenameProject = () => {
    if (!hasActiveProjectRef.current) return
    setProjectNameDraft(projectRef.current.name)
    setRenamingProject(true)
  }

  const cancelRenameProject = () => {
    setRenamingProject(false)
    setProjectNameDraft('')
  }

  const commitRenameProject = () => {
    if (!renamingProject) return
    const nextName = projectNameDraft.trim()
    setRenamingProject(false)
    if (!nextName || nextName === projectRef.current.name) return
    const updated: ShowProject = {
      ...projectRef.current,
      name: nextName,
    }
    commitProject(updated)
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
    commitProject(nextProj)
  }

  const handleExportProject = async () => {
    if (exportBusyRef.current || !hasActiveProjectRef.current) return
    if (!hasBridge()) {
      onToast('当前环境不支持导出')
      return
    }
    exportBusyRef.current = true
    setExportBusy(true)
    try {
      const toExport = buildSyncProject(projectRef.current)
      const exportedPath = await ShowAPI.exportProject(toExport)
      if (!exportedPath) return
      const fileName = exportedPath.split(/[/\\]/).pop() || exportedPath
      onToast(`已导出演出：${fileName}`)
    } catch (err) {
      onToast(err instanceof Error ? err.message : '导出失败')
    } finally {
      exportBusyRef.current = false
      setExportBusy(false)
    }
  }

  const stopLocalPlaybackForSwitch = () => {
    if (audioRef.current) {
      audioRef.current.pause()
      audioRef.current.currentTime = 0
    }
    if (localPlaybackRef.current?.playing && hasBridge()) {
      void ShowAPI.stop().catch(() => {})
    }
  }

  const resetEditorTransientState = (clearAudio = false) => {
    beatAbortRef.current?.abort()
    beatAbortRef.current = null
    setBeatStatus('idle')
    setBeatPercent(0)
    setPartialBeats(null)
    if (autoSyncTimerRef.current !== null) {
      window.clearTimeout(autoSyncTimerRef.current)
      autoSyncTimerRef.current = null
    }
    pendingLiveSyncProjRef.current = null
    if (clearAudio) {
      setPeaks([])
    }
    setRenamingProject(false)
    setRenamingTrackId('')
    setLocalProject('')
    setServerDirtyKey('')
    setPyroDomain(false)
    setPlayheadMs(0)
    applyPlayheadDOM(0, undefined, true)
    setSelectedClipIds([])
    undoStackRef.current.length = 0
    redoStackRef.current.length = 0
    setHistoryMeta({ undo: 0, redo: 0 })
  }

  const enterEmptyState = () => {
    stopLocalPlaybackForSwitch()
    resetEditorTransientState(true)
    liveFrameBus.publishLocalShowPreview({}, 0, false, {}, {})
    hasActiveProjectRef.current = false
    setHasActiveProject(false)
    const placeholder = makeEmptyPlaceholderProject()
    projectRef.current = placeholder
    setProject(placeholder)
  }

  const activateProject = (next: ShowProject) => {
    stopLocalPlaybackForSwitch()
    resetEditorTransientState(false)
    setActiveTrackId(next.tracks[0]?.id ?? 'trk-fix-1')
    showProject(next)
  }

  const handleCreateProject = () => {
    const targetStage = stageRef.current
    if (!targetStage) {
      onToast('请先绑定舞台')
      return
    }
    stopLocalPlaybackForSwitch()
    resetEditorTransientState(true)
    const fresh = makeDefaultProject(targetStage, activeSceneName)
    hasActiveProjectRef.current = true
    setHasActiveProject(true)
    setActiveTrackId(fresh.tracks[0]?.id ?? 'trk-fix-1')
    commitProject(fresh)
  }

  useEffect(() => {
    if (!projectsLoaded) return
    if (!effectiveStageId) {
      if (hasActiveProjectRef.current) {
        enterEmptyState()
      }
      return
    }
    if (pendingOpenProjectId) {
      const target = stageProjects.find((p) => p.id === pendingOpenProjectId)
      if (target) {
        setPendingOpenProjectId('')
        if (!hasActiveProjectRef.current || projectRef.current.id !== target.id) {
          activateProject(target)
        }
        return
      }
    }
    if (hasActiveProjectRef.current) {
      if (stageProjects.some((p) => p.id === projectRef.current.id)) {
        return
      }
      if (stageProjects.length > 0) {
        activateProject(stageProjects[0])
      } else {
        enterEmptyState()
      }
      return
    }
    if (stageProjects.length > 0) {
      activateProject(stageProjects[0])
    }
  }, [projectsLoaded, effectiveStageId, stageProjects, pendingOpenProjectId])

  const applyImportedProject = async (imported: ShowProject, showToast = true) => {
    const normalized: ShowProject = {
      ...imported,
      tracks: imported.tracks ?? [],
      clips: imported.clips ?? [],
      baseStates: imported.baseStates ?? {},
    }
    setProjects((prev) => {
      const next = [normalized, ...prev.filter((p) => p.id !== normalized.id)]
      next.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      return next
    })
    const resolved = resolveProjectStage(normalized, stageIndexRef.current)
    const curStage = stageRef.current

    if (curStage && resolved.stageId === curStage) {
      activateProject(normalized)
      if (showToast) onToast(`已导入演出：${normalized.name}`)
      return
    }

    if (connectedRef.current && resolved.stageId && resolved.onlineStage) {
      setPendingOpenProjectId(normalized.id)
      onStageIdChange(resolved.stageId)
      const stLabel = formatStageDisplayName(resolved.stageId, resolved.stageName)
      if (showToast) onToast(`已导入演出：${normalized.name}，已切换到舞台「${stLabel}」`)
      return
    }

    if (!connectedRef.current && resolved.stageId) {
      if (offlineStages.some((s) => s.id === resolved.stageId)) {
        setPendingOpenProjectId(normalized.id)
        setOfflineStageId(resolved.stageId)
        const stLabel = formatStageDisplayName(resolved.stageId, resolved.stageName)
        if (showToast) onToast(`已导入演出：${normalized.name}，已切换到舞台「${stLabel}」`)
        return
      }
      const matchedScene =
        scenes.find((s) => s.name === normalized.sceneName) ??
        scenes.find((s) => s.stageIds?.includes(resolved.stageId))
      if (matchedScene) {
        setPendingOpenProjectId(normalized.id)
        onSelectScene(matchedScene.name)
        if (showToast) onToast(`已导入演出：${normalized.name}，已载入对应场馆「${matchedScene.name}」`)
        return
      }
    }

    if (showToast) {
      onToast(`已导入演出：${normalized.name}，该工程不属于当前舞台，可在「全部工程」查看或绑定对应舞台后编辑`)
    }
  }

  useEffect(() => {
    if (!importedProjectSignal || importedProjectSignal.seq === appliedImportSeqRef.current) return
    appliedImportSeqRef.current = importedProjectSignal.seq
    void applyImportedProject(importedProjectSignal.project, true)
  }, [importedProjectSignal])

  useEffect(() => {
    if (!externalShowSignal || externalShowSignal.seq === appliedExternalSeqRef.current) return
    appliedExternalSeqRef.current = externalShowSignal.seq
    const incoming = externalShowSignal.project
    setProjects((prev) => {
      const next = [incoming, ...prev.filter((p) => p.id !== incoming.id)]
      next.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      return next
    })
    const sameProject = hasActiveProjectRef.current && projectRef.current.id === incoming.id
    if (sameProject) {
      if (autoSyncTimerRef.current !== null) {
        window.clearTimeout(autoSyncTimerRef.current)
        autoSyncTimerRef.current = null
      }
      pendingLiveSyncProjRef.current = null
      projectRef.current = incoming
      setProject(incoming)
      if (uploadedRef.current && uploadedRef.current.id === incoming.id) {
        setServerDirtyKey(projectKeyRef.current)
      }
      const validClipIds = new Set(incoming.clips.map((c) => c.id))
      setSelectedClipIds((prev) => prev.filter((id) => validClipIds.has(id)))
      return
    }
    if (externalShowSignal.activate) {
      const resolved = resolveProjectStage(incoming, stageIndexRef.current)
      if (stageRef.current && resolved.stageId === stageRef.current) {
        activateProject(incoming)
      } else if (connectedRef.current && resolved.stageId && resolved.onlineStage) {
        setPendingOpenProjectId(incoming.id)
        onStageIdChange(resolved.stageId)
      }
    }
  }, [externalShowSignal])

  const switchAwayFromDeletedProject = (deletedId: string, remaining: ShowProject[]) => {
    autosave.cancel(deletedId)
    if (!hasActiveProjectRef.current || projectRef.current.id !== deletedId) return
    const curStage = stageRef.current
    const idx = stageIndexRef.current
    const remainingForStage = curStage
      ? remaining.filter((p) => resolveProjectStage(p, idx).stageId === curStage)
      : []
    if (remainingForStage.length > 0) {
      activateProject(remainingForStage[0])
    } else {
      enterEmptyState()
    }
  }

  const openDeleteProjectModal = (targetProj?: ShowProject) => {
    const cur = targetProj ?? (hasActiveProjectRef.current ? projectRef.current : null)
    if (!cur || !cur.id || cur.id === EMPTY_PROJECT_ID) return
    const resolved = resolveProjectStage(cur, stageIndexRef.current)
    const remoteStageId = resolved.stageId || stageRef.current
    const remote =
      connected && remoteStageId
        ? snapshot?.shows?.find((s) => s.stageId === remoteStageId && s.id === cur.id)
        : undefined
    setDeleteModal({
      id: cur.id,
      name: cur.name || '未命名演出',
      stageId: remote?.stageId ?? '',
      hasServerShow: !!remote && connected,
      deleteServer: false,
      busy: false,
    })
  }

  const confirmDeleteProject = async () => {
    if (!deleteModal || deleteModal.busy) return
    const target = deleteModal
    setDeleteModal((prev) => (prev ? { ...prev, busy: true } : null))
    await autosave.cancel(target.id)
    try {
      if (target.deleteServer && target.hasServerShow && connected && hasBridge()) {
        const remote = snapshot?.shows?.find((s) => s.id === target.id && s.stageId === target.stageId)
        if (remote && remote.status !== 'stopped') {
          await ConsoleAPI.sendOp('show.stop', { stageId: target.stageId, id: target.id })
        }
        const res = await ConsoleAPI.sendOp('show.delete', { stageId: target.stageId, id: target.id })
        if (!res.ok) {
          onToast(res.message || COPY.show.serverError)
          setDeleteModal((prev) => (prev ? { ...prev, busy: false } : null))
          return
        }
      }
      if (hasBridge()) {
        await ShowAPI.deleteProject(target.id)
      }
      const remaining = projects.filter((p) => p.id !== target.id)
      setProjects(remaining)
      switchAwayFromDeletedProject(target.id, remaining)
      setDeleteModal(null)
      onToast(`已删除工程：${target.name}`)
    } catch (err) {
      onToast(err instanceof Error ? err.message : '删除工程失败')
      setDeleteModal((prev) => (prev ? { ...prev, busy: false } : null))
    }
  }

  useEffect(() => {
    if (!deleteModal) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !deleteModal.busy) {
        e.preventDefault()
        setDeleteModal(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [deleteModal])

  useEffect(() => {
    if (!allProjectsOpen || deleteModal) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        setAllProjectsOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [allProjectsOpen, deleteModal])

  const groupedAllProjects = useMemo(() => {
    type ProjectEntry = {
      proj: ShowProject
      resolved: ResolvedProjectStage
      hasServerShow: boolean
      offlineSceneName: string
    }
    const current: ProjectEntry[] = []
    const otherOnline: ProjectEntry[] = []
    const unknownOrOffline: ProjectEntry[] = []
    const unassigned: ProjectEntry[] = []

    for (const proj of projects) {
      const resolved = projectStageById.get(proj.id) ?? {
        stageId: '',
        inferred: false,
        stageName: '',
        onlineStage: false,
      }
      const hasServerShow = Boolean(
        connected &&
          resolved.stageId &&
          snapshot?.shows?.some((s) => s.stageId === resolved.stageId && s.id === proj.id),
      )
      const matchedScene = !connected && resolved.stageId
        ? scenes.find((s) => s.name === proj.sceneName) ??
          scenes.find((s) => s.stageIds?.includes(resolved.stageId))
        : undefined
      const entry: ProjectEntry = {
        proj,
        resolved,
        hasServerShow,
        offlineSceneName: matchedScene?.name ?? '',
      }
      if (effectiveStageId && resolved.stageId === effectiveStageId) {
        current.push(entry)
      } else if (connected && resolved.stageId && resolved.onlineStage) {
        otherOnline.push(entry)
      } else if (resolved.stageId) {
        unknownOrOffline.push(entry)
      } else {
        unassigned.push(entry)
      }
    }

    return [
      { key: 'current', title: COPY.show.stageGroupCurrent, items: current },
      { key: 'other', title: COPY.show.stageGroupOther, items: otherOnline },
      { key: 'unknown', title: COPY.show.stageGroupUnknown, items: unknownOrOffline },
      { key: 'unassigned', title: COPY.show.stageGroupUnassigned, items: unassigned },
    ].filter((g) => g.items.length > 0)
  }, [projects, projectStageById, effectiveStageId, connected, snapshot?.shows, scenes])

  const handleOpenProjectFromModal = (
    proj: ShowProject,
    resolved: ResolvedProjectStage,
    offlineSceneName: string,
  ) => {
    if (effectiveStageId && resolved.stageId === effectiveStageId) {
      if (!hasActiveProjectRef.current || projectRef.current.id !== proj.id) {
        activateProject(proj)
      }
      setAllProjectsOpen(false)
      return
    }
    if (connected && resolved.stageId && resolved.onlineStage) {
      setPendingOpenProjectId(proj.id)
      onStageIdChange(resolved.stageId)
      setAllProjectsOpen(false)
      return
    }
    if (!connected && resolved.stageId) {
      if (offlineStages.some((s) => s.id === resolved.stageId)) {
        setPendingOpenProjectId(proj.id)
        setOfflineStageId(resolved.stageId)
        setAllProjectsOpen(false)
        return
      }
      if (offlineSceneName) {
        setPendingOpenProjectId(proj.id)
        onSelectScene(offlineSceneName)
        setAllProjectsOpen(false)
      }
    }
  }

  useEffect(() => {
    if (!deletedShowSignal || deletedShowSignal.seq === appliedDeletedSeqRef.current) return
    appliedDeletedSeqRef.current = deletedShowSignal.seq
    const deletedId = deletedShowSignal.id
    setProjects((prev) => {
      const remaining = prev.filter((p) => p.id !== deletedId)
      if (hasActiveProjectRef.current && projectRef.current.id === deletedId) {
        queueMicrotask(() => switchAwayFromDeletedProject(deletedId, remaining))
      }
      return remaining
    })
  }, [deletedShowSignal])

  const handleImportProject = async () => {
    if (!hasBridge()) {
      onToast('当前环境不支持导入')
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
    if (playBusyRef.current || !hasBridge() || !hasActiveProjectRef.current) return
    setPreviewMode('timeline')
    const remote = serverRef.current
    if (remote) {
      if (!connected) return onToast(COPY.show.serverOffline)
      playBusyRef.current = true
      setPlayBusy(true)
      try {
        if (remote.status === 'playing') {
          await sendServer('pause')
        } else if (remote.status === 'stopped') {
          const startMs = playheadRef.current >= remote.durationMs ? 0 : Math.round(playheadRef.current)
          await sendServer('play', startMs > 0 ? { timeMs: startMs } : {})
        } else {
          await sendServer('play')
        }
      } finally {
        playBusyRef.current = false
        setPlayBusy(false)
      }
      return
    }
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
      const curProj = projectRef.current
      const resumeMs = playheadRef.current >= curProj.durationMs ? 0 : playheadRef.current
      if (autoSyncTimerRef.current !== null) {
        window.clearTimeout(autoSyncTimerRef.current)
        autoSyncTimerRef.current = null
      }
      pendingLiveSyncProjRef.current = null
      await ShowAPI.syncProject(buildLiveSyncPayload(curProj))
      if (resumeMs > 0 || (playback?.timeMs ?? 0) !== resumeMs) {
        await ShowAPI.seek(resumeMs)
      }
      await ShowAPI.play()
      if (audioRef.current && curProj.audio?.mediaKey) {
        audioRef.current.currentTime = Math.max(0, resumeMs - (curProj.audio.offsetMs || 0)) / 1000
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
    if (!hasActiveProjectRef.current) return
    if (serverRef.current) {
      if (serverRef.current.status !== 'stopped') void sendServer('stop')
      return
    }
    if (audioRef.current) {
      audioRef.current.pause()
      audioRef.current.currentTime = 0
    }
    setPlayheadMs(0)
    applyPlayheadDOM(0)
    scrollPlayheadIntoView(0, 'follow')
    if (!hasBridge()) return
    void ShowAPI.stop().catch((err) => {
      onToast(err instanceof Error ? err.message : '停止失败')
    })
  }

  const handlePickAudio = async () => {
    if (!hasActiveProjectRef.current) return
    const id = projectRef.current.id
    try {
      const meta = await ShowAPI.pickAudio()
      if (!meta) return
      const buffer = await decodeAudio(meta.mediaKey)
      const current = projectRef.current
      if (id !== current.id) return
      const durationMs = Math.round(buffer.duration * 1000)
      pushHistory()
      commitProject({
        ...current,
        durationMs: Math.max(current.durationMs, durationMs),
        audio: { ...meta, durationMs, volume: current.audio?.volume ?? 1 },
      })
      onToast(`已导入配乐：${meta.fileName}`)
    } catch (err) {
      onToast(err instanceof Error ? err.message : '配乐导入失败')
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
      commitProject(nextProj)
    },
    captureLaneGeometry,
    collectSnapTargets,
    startRenameTrack,
    commitTrackRename,
    cancelTrackRename,
  }

  const trackRowActionsRef = useRef<TimelineTrackActions>({
    onTrackClick: () => {},
    onTrackContextMenu: () => {},
    onRenameDraftChange: () => {},
    onCommitTrackRename: () => {},
    onCancelTrackRename: () => {},
    onStartRenameTrack: () => {},
    onSelectTrackTargets: () => {},
    onBindSelectedToTrack: () => {},
    onAddSceneClipToTrack: () => {},
    onToggleTrackMute: () => {},
    onDeleteTrack: () => {},
    onLaneMouseDown: () => {},
    onLaneContextMenu: () => {},
  })

  trackRowActionsRef.current = {
    onTrackClick: (trackId) => {
      setActiveTrackId(trackId)
      const track = project.tracks.find((tr) => tr.id === trackId)
      if (track?.kind === 'pyro') {
        selectPyro(track.targetIds?.length ? track.targetIds : activePyro.targetIds)
      } else if (track?.kind === 'fixture') {
        switchDomain(false)
      }
    },
    onTrackContextMenu: (e, trackId) => {
      e.preventDefault()
      e.stopPropagation()
      setActiveTrackId(trackId)
      setCtxMenu({
        x: e.clientX,
        y: e.clientY,
        kind: 'track',
        trackId,
        clickMs: playheadRef.current,
      })
    },
    onRenameDraftChange: setTrackNameDraft,
    onCommitTrackRename: commitTrackRename,
    onCancelTrackRename: cancelTrackRename,
    onStartRenameTrack: startRenameTrack,
    onSelectTrackTargets: (track) => {
      if (!track.targetIds?.length) return
      setActiveTrackId(track.id)
      if (track.kind === 'pyro') selectPyro(track.targetIds)
      else {
        switchDomain(false)
        onSelectedIdsChange([...track.targetIds])
      }
    },
    onBindSelectedToTrack: bindSelectedToTrack,
    onAddSceneClipToTrack: (trackId) => addSceneClipToTrack(trackId),
    onToggleTrackMute: (trackId) => timelineActionsRef.current.toggleTrackMute(trackId),
    onDeleteTrack: deleteTrack,
    onLaneMouseDown: (e: ReactMouseEvent<HTMLDivElement>, trackId: string) => {
      if (e.button !== 0) return
      const target = e.target as HTMLElement | null
      const kfEl = target?.closest<HTMLElement>('[data-kf-id]')
      const clipEl = target?.closest<HTMLElement>('[data-clip-id]')
      if (kfEl && clipEl) {
        const clipId = clipEl.dataset.clipId
        const kfId = kfEl.dataset.kfId
        const c = clipId ? clipByIdRef.current.get(clipId) : undefined
        const kf = c?.keyframes?.find((k) => k.id === kfId)
        if (c && kf) {
          e.stopPropagation()
          setSelectedClipIds([c.id])
          setActiveTrackId(c.trackId)
          setPreviewMode('timeline')
          lastPointerRef.current = { x: e.clientX, y: e.clientY }
          kfEl.classList.add('is-dragging')
          dragKeyframeRef.current = {
            clipId: c.id,
            kfId: kf.id,
            el: kfEl,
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
          return
        }
      }

      if (clipEl) {
        const clipId = clipEl.dataset.clipId
        const c = clipId ? clipByIdRef.current.get(clipId) : undefined
        if (c) {
          e.stopPropagation()
          const handleEl = target?.closest<HTMLElement>('[data-clip-handle]')
          const handleSide = handleEl?.dataset.clipHandle
          if (handleSide === 'left' || handleSide === 'right') {
            setSelectedClipIds([c.id])
            lastPointerRef.current = { x: e.clientX, y: e.clientY }
            dragClipRef.current = {
              primaryId: c.id,
              kind: c.kind,
              mode: handleSide === 'left' ? 'resize-left' : 'resize',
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
                  el: clipEl,
                },
              ],
              minStart: c.startMs,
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
            return
          }

          let nextIds = selectedClipIdsRef.current
          if (e.ctrlKey || e.metaKey || e.shiftKey) {
            nextIds = nextIds.includes(c.id) ? nextIds.filter((x) => x !== c.id) : [...nextIds, c.id]
            setSelectedClipIds(nextIds)
          } else if (!nextIds.includes(c.id)) {
            nextIds = [c.id]
            setSelectedClipIds(nextIds)
          }
          setActiveTrackId(c.trackId)
          setPreviewMode('timeline')
          const dragIds = nextIds.includes(c.id) ? nextIds : [c.id]
          const dragIdSet = new Set(dragIds)
          const dragClips: TimelineClip[] = []
          let minStart = Infinity
          for (let i = 0; i < dragIds.length; i++) {
            const cl = clipByIdRef.current.get(dragIds[i])
            if (cl) {
              dragClips.push(cl)
              if (cl.startMs < minStart) minStart = cl.startMs
            }
          }
          if (!Number.isFinite(minStart)) minStart = c.startMs
          const canSwitchTrack = dragClips.length > 0 && dragClips.every((cl) => cl.trackId === c.trackId)
          lastPointerRef.current = { x: e.clientX, y: e.clientY }
          const { scrollerRect, bodyOriginY, lanes } = timelineActionsRef.current.captureLaneGeometry()
          const originLane = lanes.find((l) => l.id === c.trackId)
          const originRowEl = clipEl.closest<HTMLElement>('.mk-track-row')
          if (canSwitchTrack && originRowEl) {
            originRowEl.classList.add('has-dragging-clip')
          }
          let elById: Map<string, HTMLElement> | null = null
          if (dragClips.length > 1 && tracksScrollRef.current) {
            elById = new Map()
            const domClips = tracksScrollRef.current.querySelectorAll<HTMLElement>('[data-clip-id]')
            for (let i = 0; i < domClips.length; i++) {
              const id = domClips[i].dataset.clipId
              if (id && dragIdSet.has(id)) elById.set(id, domClips[i])
            }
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
              el: cl.id === c.id ? clipEl : elById?.get(cl.id) ?? null,
            })),
            minStart,
            lastDtMs: 0,
            lastTargetTrackId: c.trackId,
            lastStartMs: c.startMs,
            lastDurationMs: c.durationMs,
            rafPending: false,
            snapTargets: timelineActionsRef.current.collectSnapTargets(dragIdSet),
            originRowEl: canSwitchTrack ? originRowEl : null,
            scrollerRect,
            bodyOriginY,
            originLaneTop: originLane ? originLane.top : 0,
            lanes,
            canSwitchTrack,
            ghostTrack: 'none',
            appliedGhostTrack: 'none',
          }
          return
        }
      }

      setActiveTrackId(trackId)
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
      const clipElMap = new Map<string, HTMLElement>()
      if (scroller) {
        const domClips = scroller.querySelectorAll<HTMLElement>('[data-clip-id]')
        for (let i = 0; i < domClips.length; i++) {
          const id = domClips[i].dataset.clipId
          if (id) clipElMap.set(id, domClips[i])
        }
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
        clipElMap,
      }
    },
    onLaneContextMenu: (e: ReactMouseEvent<HTMLDivElement>, trackId: string) => {
      e.preventDefault()
      e.stopPropagation()
      const target = e.target as HTMLElement | null
      const clipEl = target?.closest<HTMLElement>('[data-clip-id]')
      if (clipEl) {
        const clipId = clipEl.dataset.clipId
        const c = clipId ? clipByIdRef.current.get(clipId) : undefined
        if (c) {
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
          return
        }
      }
      const rect = e.currentTarget.getBoundingClientRect()
      const clickMs = Math.max(0, Math.round((((e.clientX - rect.left) / pxPerSecRef.current) * 1000) / 10) * 10)
      setActiveTrackId(trackId)
      setCtxMenu({
        x: e.clientX,
        y: e.clientY,
        kind: 'lane',
        trackId,
        clickMs,
      })
    },
  }

  const hasSelectedFixtures = selectedIds.length > 0
  const hasSelectedPyro = showPyro && activePyro.targetIds.length > 0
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
              style={{ width: timelineWidth, '--mk-ruler-step': `${(pxPerSec * stepSec) / 5}px` } as React.CSSProperties}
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
                  title={`节拍 ${formatMs(b.ms)}`}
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

          <div
            ref={tracksBodyRef}
            className="mk-tracks-body"
            style={{ minWidth: timelineWidth + 216 }}
            onMouseDown={(e) => {
              if (e.button !== 0 || e.target !== e.currentTarget) return
              if (e.ctrlKey || e.metaKey || e.shiftKey) return
              if (selectedClipIdsRef.current.length > 0) {
                setSelectedClipIds([])
                timelineActionsRef.current.onSelectedIdsChange([])
              }
            }}
          >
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

          {project.tracks.map((tr) => (
            <TimelineTrackRow
              key={tr.id}
              track={tr}
              trackClips={clipsByTrack.get(tr.id) ?? EMPTY_INDEXED_CLIPS}
              selectedIds={selectedIdsByTrack.get(tr.id) ?? EMPTY_SELECTED_IDS}
              hasSelectedTargets={tr.kind === 'pyro' ? hasSelectedPyro : hasSelectedFixtures}
              isActiveTrack={activeTrackId === tr.id}
              isRenaming={renamingTrackId === tr.id}
              renameDraft={renamingTrackId === tr.id ? trackNameDraft : ''}
              timelineWidth={timelineWidth}
              pxPerSec={pxPerSec}
              viewStartPx={viewRange.startPx}
              viewEndPx={viewRange.endPx}
              actionsRef={trackRowActionsRef}
            />
          ))}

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
      stepSec,
      timelineWidth,
      pxPerSec,
      viewRange,
      selectedIdsByTrack,
      hasSelectedFixtures,
      hasSelectedPyro,
      activeTrackId,
      activeBeats,
      manualBeatSet,
      timelineMarkers,
      renamingTrackId,
      trackNameDraft,
    ],
  )

  const elementKeyframes = useMemo<ElementKeyframeControls | null>(() => {
    const target = selectedClip && selectedClip.kind === 'patch' ? selectedClip : null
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
  }, [selectedClip, playheadMs])

  return (
    <div ref={rootRef} className="mk-show-nle" onPointerDownCapture={autosave.beginGesture}>
      {audioUrl && <audio ref={audioRef} src={audioUrl} preload="auto" style={{ display: 'none' }} />}

      {/* Project & Preview Mode Header */}
      <div className="mk-bar mk-show-toolbar">
        <div className="mk-toolbar-group">
          {connected ? (
            <select
              className="mk-select mk-show-stage-select"
              aria-label="当前绑定舞台"
              title="当前绑定舞台"
              value={effectiveStageId}
              onChange={(e) => onStageIdChange(e.target.value)}
            >
              <option value="">{COPY.show.stageUnboundOption}</option>
              {(snapshot?.stages ?? []).map((st) => (
                <option key={st.id} value={st.id}>
                  {st.name} ({st.fixtures})
                </option>
              ))}
            </select>
          ) : offlineStages.length > 1 ? (
            <select
              className="mk-select mk-show-stage-select"
              aria-label="离线场馆舞台"
              title="从当前 3D 场馆识别的舞台"
              value={effectiveStageId}
              onChange={(e) => setOfflineStageId(e.target.value)}
            >
              {offlineStages.map((st) => (
                <option key={st.id} value={st.id}>
                  离线 · {st.name} ({st.fixtureCount})
                </option>
              ))}
            </select>
          ) : offlineStages.length === 1 ? (
            <span
              className="mk-pill mk-show-stage-pill"
              title={`离线场馆舞台：${offlineStages[0].name} (${offlineStages[0].id})`}
            >
              离线 · {offlineStages[0].name}
            </span>
          ) : (
            <span className="mk-pill mk-show-stage-pill is-unbound" title="未绑定舞台且未载入含舞台的 3D 场馆">
              {COPY.show.stageUnboundOption}
            </span>
          )}
        </div>
        <div className="mk-toolbar-group">
          {renamingProject ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <input
                className="mk-input"
                autoFocus
                value={projectNameDraft}
                placeholder="演出名称"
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
                aria-label="当前舞台演出工程"
                disabled={!effectiveStageId || stageProjects.length === 0}
                value={hasActiveProject ? project.id : ''}
                onChange={(e) => {
                  const found = stageProjects.find((p) => p.id === e.target.value)
                  if (found) {
                    activateProject(found)
                  }
                }}
                style={{ minWidth: 150 }}
              >
                {!effectiveStageId ? (
                  <option value="">{COPY.show.stageUnboundOption}</option>
                ) : stageProjects.length === 0 ? (
                  <option value="">当前舞台暂无工程</option>
                ) : (
                  <>
                    {hasActiveProject && !stageProjects.some((p) => p.id === project.id) && (
                      <option value={project.id}>{project.name}</option>
                    )}
                    {stageProjects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </>
                )}
              </select>
              <button
                type="button"
                className="mk-btn sm"
                title="重命名演出"
                disabled={!hasActiveProject}
                onClick={startRenameProject}
              >
                <Pencil size={12} strokeWidth={1.5} />
                {COPY.show.renameProject}
              </button>
              <button
                type="button"
                className="mk-btn sm danger"
                title="删除当前演出工程"
                disabled={!hasActiveProject}
                onClick={() => openDeleteProjectModal()}
              >
                <Trash2 size={12} strokeWidth={1.5} />
                {COPY.show.deleteProject}
              </button>
            </>
          )}
          <button
            type="button"
            className="mk-btn sm"
            disabled={!effectiveStageId}
            title={effectiveStageId ? '在当前舞台新建演出工程' : '请先绑定舞台'}
            onClick={handleCreateProject}
          >
            <Plus size={13} strokeWidth={1.5} />
            {COPY.show.newProject}
          </button>
          <button
            type="button"
            className="mk-btn sm"
            title="查看与清理本地全部演出工程（含其他舞台与未归属）"
            onClick={() => setAllProjectsOpen(true)}
          >
            <Layers size={13} strokeWidth={1.5} />
            {COPY.show.allProjects}
            {projects.length > 0 && (
              <span className="tabular" style={{ opacity: 0.72 }}>
                {projects.length}
              </span>
            )}
          </button>
        </div>
        <div className="mk-toolbar-group">
          <button
            type="button"
            className={`mk-btn sm${saveState === 'failed' ? ' danger' : ''}`}
            disabled={!hasActiveProject}
            onClick={handleSave}
            title={COPY.show.saveHint}
          >
            <Save size={13} strokeWidth={1.5} />
            {saveState === 'failed' ? '重试保存' : COPY.show.saveProject}
          </button>
          <span className={`mk-save-state tabular${saveState === 'failed' ? ' failed' : ''}`} role="status">
            {saveState && COPY.show.saveState[saveState]}
          </span>
        </div>
        <div className="mk-toolbar-group">
          <button type="button" className="mk-btn sm" onClick={() => void handleImportProject()}>
            <Upload size={13} strokeWidth={1.5} />
            {COPY.show.importProject}
          </button>
          <button
            type="button"
            className="mk-btn sm"
            disabled={!hasActiveProject || exportBusy}
            onClick={() => void handleExportProject()}
          >
            <Download size={13} strokeWidth={1.5} />
            {COPY.show.exportProject}
          </button>
          <button
            type="button"
            className="mk-btn sm"
            disabled={!hasActiveProject || !connected || !effectiveStageId || uploading || localPlayback?.playing || (!!uploaded && uploaded.status === 'playing')}
            title={!connected ? COPY.show.serverOffline : uploaded && uploaded.status === 'playing' ? COPY.show.stopFirst : COPY.show.uploadHint}
            onClick={() => void handleUpload()}
          >
            <Upload size={13} strokeWidth={1.5} />
            {uploading ? COPY.show.uploading : uploaded ? COPY.show.replace : COPY.show.upload}
          </button>
          <button type="button" className="mk-btn sm" disabled={!bridgeAvailable || !hasActiveProject} onClick={handlePickAudio}>
            <FileAudio size={13} strokeWidth={1.5} />
            {COPY.show.importAudio}
          </button>
        </div>
        <div className="mk-toolbar-group">
          <button
            type="button"
            className="mk-btn sm"
            disabled={!hasActiveProject || historyMeta.undo === 0}
            onClick={undo}
            title="撤销 (Ctrl+Z)"
          >
            <Undo2 size={13} strokeWidth={1.5} />
          </button>
          <button
            type="button"
            className="mk-btn sm"
            disabled={!hasActiveProject || historyMeta.redo === 0}
            onClick={redo}
            title="重做 (Ctrl+X)"
          >
            <Redo2 size={13} strokeWidth={1.5} />
          </button>
        </div>
        <div className="mk-toolbar-group">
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
              {showPyro ? '烟火预览' : '调灯预览'}
            </button>
          </div>
          {serverMode && <span className="mk-server-badge">服务器</span>}
        </div>
      </div>

      {/* Upper Split: Top-Left Fixture Selector + Staging Workbench | Top-Right 3D Stage Preview */}
      <div ref={upperRef} className="mk-show-upper" style={{ height: `${upperPct}%` }}>
        <div style={{ width: `${leftPct}%`, minWidth: 340, height: '100%' }}>
          <ShowStagingPanel
            pyroDomain={showPyro}
            onDomainChange={switchDomain}
            pyro={{
              targets: pyroTargets,
              draft: activePyro,
              editing: editingPyro,
              onChange: changePyroDraft,
              onNew: () => {
                setSelectedClipIds([])
                setPyroDomain(true)
                setPyroDraft(createPyroDraft(activePyro.deviceKind))
              },
              onInsert: () => insertPyroClip(activePyro, activeTrackId, playheadRef.current),
              onStartDrag: (e) => handleStartDragToTrack(e, activePyro),
            }}
            fixtures={availableFixtures}
            fixtureKinds={project.fixtureKinds}
            players={snapshot?.players ?? EMPTY_PLAYERS}
            selectedIds={selectedIds}
            onSelectedIdsChange={(ids) => {
              onSelectedIdsChange(ids)
              if (selectedClip?.kind === 'patch' && ids.length > 0) {
                autoSaveSelectedClip({ ids })
              }
              if (!playback?.playing) setPreviewMode('staging')
            }}
            draft={draft}
            onDraftChange={(patch) => {
              const next = { ...draftRef.current, ...patch }
              draftRef.current = next
              setDraft(next)
              if (selectedClip?.kind === 'patch') {
                const hasKfs = (selectedClip.keyframes?.length ?? 0) > 0
                const playheadInside =
                  playheadRef.current >= selectedClip.startMs &&
                  playheadRef.current <= selectedClip.startMs + selectedClip.durationMs
                let editedAnimatedKey = false
                if (hasKfs) {
                  const animatedSet = collectAnimatedPatchKeys(selectedClip.keyframes)
                  editedAnimatedKey = (Object.keys(patch) as CuePatchKey[]).some((k) => animatedSet.has(k))
                  if (editedAnimatedKey && !playheadInside) {
                    const clampedLocal = Math.max(
                      0,
                      Math.min(
                        selectedClip.durationMs,
                        Math.round((playheadRef.current - selectedClip.startMs) / 10) * 10,
                      ),
                    )
                    seekToMs(selectedClip.startMs + clampedLocal, true)
                  }
                }
                autoSaveSelectedClip({ patch: next, changedPatch: patch })
                if (!playback?.playing) {
                  setPreviewMode(hasKfs && (playheadInside || editedAnimatedKey) ? 'timeline' : 'staging')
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
              if (selectedClip?.kind === 'patch') {
                const hasKfs = (selectedClip.keyframes?.length ?? 0) > 0
                autoSaveSelectedClip({ patch: next })
                if (!playback?.playing) setPreviewMode(hasKfs ? 'timeline' : 'staging')
                return
              }
              if (!playback?.playing) setPreviewMode('staging')
            }}
            onPickFromLive={() => {
              const firstId = selectedIds[0]
              const f = availableFixtures.find((x) => x.id === firstId)
              if (!f) return
              const live = liveFrameBus.getLatestUdpState(f.id) ?? f.state
              const picked = cuePatchFromLightingState(live)
              draftRef.current = picked
              setDraft(picked)
              if (selectedClip?.kind === 'patch') {
                const hasKfs = (selectedClip.keyframes?.length ?? 0) > 0
                autoSaveSelectedClip({ patch: picked })
                setPreviewMode(hasKfs ? 'timeline' : 'staging')
                return
              }
              setPreviewMode('staging')
            }}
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
                    const fallbackKind = firstFixture?.kind ?? clipTargetIds.map((id) => project.fixtureKinds?.[id]).find(Boolean)
                    return {
                      id: selectedClip.id,
                      label: selectedClip.label,
                      targetKind: fallbackKind,
                    }
                  })()
                : null
            }
            elementKeyframes={elementKeyframes}
            draftDurationMs={draftDurationMs}
            onDraftDurationChange={(ms) => {
              setDraftDurationMs(ms)
              if (selectedClip?.kind === 'patch') {
                autoSaveSelectedClip({ durationMs: ms })
              }
            }}
            draftStaggerTicks={draftStaggerTicks}
            onDraftStaggerChange={handleStaggerTicksChange}
            draftLabel={draftLabel}
            onDraftLabelChange={(s) => {
              draftLabelRef.current = s
              setDraftLabel(s)
              if (selectedClip?.kind === 'patch') {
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
            boundStageId={connected && effectiveStageId ? effectiveStageId : ''}
            activeSceneName={activeSceneName}
            onSelectScene={onSelectScene}
            snapshot={snapshot}
            pyroStageId={effectiveStageId}
            pyroLayout={connected ? undefined : project.pyroLayout}
            selectedPyroIds={showPyro ? activePyro.targetIds : undefined}
            onSelectPyro={(id, additive) => {
              if (!pyroKindsRef.current[id]) return
              const ids = additive && showPyro && activePyro.deviceKind === targetKind(id) ? activePyro.targetIds : []
              selectPyro(ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id])
            }}
            selectedIds={showPyro ? EMPTY_IDS : selectedIds}
            onSelectFixture={(id, additive) => {
              switchDomain(false)
              onSelectFixtureFrom3D(id, additive)
              if (!playback?.playing) setPreviewMode('staging')
            }}
            onSelectFixtures={(ids, additive) => {
              switchDomain(false)
              onSelectFixturesFrom3D(ids, additive)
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
        {!hasActiveProject && (
          <div className="mk-show-empty-overlay">
            <div className="mk-show-empty-card">
              <div className="mk-show-empty-title">
                {effectiveStageId ? COPY.show.stageEmptyTitle : COPY.show.stageUnboundTitle}
              </div>
              <p className="mk-show-empty-desc">
                {effectiveStageId ? COPY.show.stageEmptyDesc : COPY.show.stageUnboundDesc}
              </p>
              <div className="mk-show-empty-actions">
                {effectiveStageId ? (
                  <>
                    <button type="button" className="mk-btn primary" onClick={handleCreateProject}>
                      <Plus size={14} strokeWidth={1.6} />
                      {COPY.show.newProject}
                    </button>
                    <button type="button" className="mk-btn" onClick={() => void handleImportProject()}>
                      <Upload size={14} strokeWidth={1.5} />
                      {COPY.show.importProject}
                    </button>
                  </>
                ) : (
                  onOpenConnection && (
                    <button type="button" className="mk-btn primary" onClick={onOpenConnection}>
                      {COPY.show.goBindStage}
                    </button>
                  )
                )}
                {projects.length > 0 && (
                  <button type="button" className="mk-btn" onClick={() => setAllProjectsOpen(true)}>
                    <Layers size={14} strokeWidth={1.5} />
                    {COPY.show.allProjects} ({projects.length})
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
        {/* Transport & Timecode */}
        <div className="mk-bar mk-transport">
          <button
            type="button"
            className="mk-play-disc"
            aria-label={playback?.playing ? COPY.show.pause : COPY.show.play}
            title={playback?.playing ? COPY.show.pause : COPY.show.play}
            disabled={!bridgeAvailable || playBusy || uploading || (serverMode && !connected)}
            onClick={() => void handleTogglePlay()}
          >
            {playback?.playing ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}
          </button>
          <button
            type="button"
            className="mk-stop-disc"
            aria-label={COPY.show.stop}
            title={COPY.show.stop}
            onClick={handleStop}
            disabled={serverMode && (!serverActive || !connected)}
          >
            <Square size={12} fill="currentColor" />
          </button>
          {uploaded ? (
            <select
              className="mk-select"
              title={COPY.show.serverHint}
              disabled={!bridgeAvailable || serverPlaying || !!localPlayback?.playing || uploading}
              value={serverMode ? 'server' : playback?.liveSync ? 'live' : 'preview'}
              onChange={(e) => {
                const mode = e.target.value
                if (mode !== 'server' && serverShow && serverShow.status === 'paused') {
                  void sendServer('stop')
                }
                setLocalProject(mode === 'server' ? '' : projectKey)
                void ShowAPI.setLiveSync(mode === 'live')
              }}
            >
              <option value="server">{COPY.show.server}</option>
              <option value="preview">{COPY.show.liveSyncOff}</option>
              <option value="live">{COPY.show.liveSyncOn}</option>
            </select>
          ) : (
            <button
              type="button"
              className={`mk-btn sm ${playback?.liveSync ? 'active' : ''}`}
              disabled={!bridgeAvailable}
              onClick={() => void ShowAPI.setLiveSync(!(playback?.liveSync ?? false))}
            >
              <Radio size={13} strokeWidth={1.5} />
              {playback?.liveSync ? COPY.show.liveSyncOn : COPY.show.liveSyncOff}
            </button>
          )}

          <span ref={timecodeRef} className="mk-timecode tabular" />

          <div className="mk-nudge-group" role="group" aria-label="现场同步微调">
            {([-100, -50, -10] as const).map((d) => (
              <button
                key={d}
                type="button"
                className="mk-nudge-btn tabular"
                title={`退后 ${Math.abs(d)} ms`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void handleNudgeMs(d)}
              >
                {d}
              </button>
            ))}
            <span className="mk-nudge-unit">ms</span>
            {([10, 50, 100] as const).map((d) => (
              <button
                key={d}
                type="button"
                className="mk-nudge-btn tabular"
                title={`前进 ${d} ms`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void handleNudgeMs(d)}
              >
                +{d}
              </button>
            ))}
          </div>

          <RulerSlider
            ref={scrubberRef}
            className="mk-scrubber"
            title="播放进度"
            compact
            min={0}
            max={Math.max(1000, serverDirty ? project.durationMs : serverShow?.durationMs ?? project.durationMs)}
            step={10}
            defaultValue={Math.min(playheadMs, Math.max(1000, project.durationMs))}
            onPointerDown={() => {
              scrubberDraggingRef.current = true
            }}
            onChange={(value) => seekToMs(value, false, 'center')}
            onPointerUp={(e) => {
              if (!scrubberDraggingRef.current) return
              scrubberDraggingRef.current = false
              seekToMs(Number(e.currentTarget.value), true, 'center')
            }}
            onMouseUp={(e) => {
              if (!scrubberDraggingRef.current) return
              scrubberDraggingRef.current = false
              seekToMs(Number(e.currentTarget.value), true, 'center')
            }}
            onKeyUp={(e) => {
              if (e.code === 'Space' || e.key === ' ') return
              seekToMs(Number(e.currentTarget.value), true, 'center')
            }}
          />

          {project.audio?.mediaKey && (
            <div className="mk-vol-box">
              <button
                type="button"
                className="mk-btn sm"
                aria-label="配乐静音"
                aria-pressed={audioMuted}
                onClick={() => setAudioMuted((v) => !v)}
              >
                {audioMuted || audioVolume <= 0.01 ? <VolumeX size={13} /> : <Volume2 size={13} />}
              </button>
              <RulerSlider
                className="mk-volume-ruler"
                title="配乐音量"
                ticks={15}
                compact
                min={0}
                max={100}
                step={1}
                value={audioMuted ? 0 : Math.round(audioVolume * 100)}
                onChange={(value) => {
                  const vol = Math.max(0, Math.min(1, value / 100))
                  if (audioMuted && vol > 0) setAudioMuted(false)
                  const current = projectRef.current
                  if (current.audio) commitProject({ ...current, audio: { ...current.audio, volume: vol } })
                }}
              />
              <span className="tabular" style={{ fontSize: 11, minWidth: 32, textAlign: 'right' }}>
                {audioMuted ? 0 : Math.round(audioVolume * 100)}%
              </span>
            </div>
          )}

          <div className="mk-transport-settings">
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
                commitProject(nextProj)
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
                commitProject({ ...projectRef.current, bpm: Number(e.target.value) || 120 })
              }}
            />
            <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>缩放</span>
            <RulerSlider
              className="mk-zoom-ruler"
              title="缩放 (Ctrl+滚轮)"
              ticks={15}
              compact
              min={20}
              max={400}
              step={1}
              value={pxPerSec}
              onChange={(value) => zoomTimeline(value)}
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
            height={48}
            style={{ width: '100%', height: '100%', display: 'block' }}
          />
          <div ref={wavePlayheadRef} className="mk-wave-playhead-track">
            <div className="mk-playhead" />
            <span ref={waveFlagRef} className="mk-wave-flag tabular" aria-hidden="true" />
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
              commitProject(nextProj)
              setActiveTrackId(id)
            }}
          >
            <Plus size={12} strokeWidth={1.75} />
            <span>{COPY.show.addFixtureTrack}</span>
            {selectedIds.length > 0 && (
              <span className="mk-group-count tabular">{selectedIds.length} 盏</span>
            )}
          </button>
          <button type="button" className="mk-btn sm" onClick={addPyroTrack}>
            <Plus size={12} strokeWidth={1.75} />
            烟火轨
            {hasSelectedPyro && <span className="mk-group-count tabular">{activePyro.targetIds.length} 台</span>}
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
              commitProject(nextProj)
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
                {COPY.show.stopBeat}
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

            {beatStatus !== 'idle' && beatStatus !== 'completed' ? (
              <span
                className={`mk-beat-status tabular ${
                  beatStatus === 'queued' || beatStatus === 'in_progress'
                    ? 'running'
                    : beatStatus === 'failed'
                      ? 'err'
                      : 'warn'
                }`}
              >
                {BEAT_STATUS_LABELS[beatStatus]}
                {(beatStatus === 'queued' || beatStatus === 'in_progress') && beatPercent > 0
                  ? ` ${beatPercent}%`
                  : ''}
              </span>
            ) : (
              activeBeats.length > 0 && (
                <span className="mk-beat-status tabular">{activeBeats.length} 拍</span>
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
        <div
          ref={tracksScrollRef}
          className="mk-tracks-scroll"
          onMouseDown={(e) => {
            if (e.button !== 0 || e.target !== e.currentTarget) return
            if (e.ctrlKey || e.metaKey || e.shiftKey) return
            if (selectedClipIdsRef.current.length > 0) {
              setSelectedClipIds([])
              timelineActionsRef.current.onSelectedIdsChange([])
            }
          }}
        >
          <div ref={marqueeBoxRef} className="mk-marquee-box" style={{ display: 'none' }} />
          <div ref={snapGuideRef} className="mk-snap-guide" style={{ display: 'none' }} />
          {timelineContent}
        </div>

        {selectedClipIds.length > 1 && (
          <div className="mk-clip-inspector">
            <span className="mk-pill tabular">{selectedClipIds.length} 个切片</span>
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
            <span style={{ fontWeight: 500, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <Lock size={12} strokeWidth={1.6} />
              {selectedClip.label}
            </span>

            {selectedClip.kind === 'pyro' && (
              <>
                <span className="mk-pill tabular">{pyroClipIds.length} 台</span>
                <span className="tabular">错峰 {activePyro.staggerTicks} t</span>
                {(['fire', 'hold'] as const).map((action) => (
                  <button key={action} type="button" className={`mk-btn sm ${activePyro.pyroAction === action ? 'active' : ''}`}
                    aria-pressed={activePyro.pyroAction === action}
                    onClick={() => changePyroDraft({ pyroAction: action, durationMs: selectedClip.durationMs || 2000 })}>
                    {COPY.pyro[action]}
                  </button>
                ))}
                <RingToggle label="静音" checked={!!selectedClip.muted} onChange={(muted) => updateSelectedClip({ muted })} />
              </>
            )}
            {selectedClip.kind === 'patch' && (
              <>
                <span className="mk-pill tabular">{clipTargets(selectedClip, project.tracks).length} 盏</span>
                <button
                  type="button"
                  className="mk-btn sm"
                  onClick={() => {
                    const ids = clipTargets(selectedClip, project.tracks)
                    if (ids.length > 0) {
                      onSelectedIdsChange([...ids])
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
                        {activeKf ? '删除关键帧' : '添加关键帧'}
                      </button>
                      <button
                        type="button"
                        className="mk-btn sm"
                        disabled={!hasNext}
                        onClick={() => handleStepKeyframe(selectedClip, 1)}
                      >
                        <ChevronRight size={12} strokeWidth={1.7} />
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
                            commitProject(nextProj)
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
                      {sortedKfs.length > 0 && <span className="mk-pill tabular">{sortedKfs.length} 帧</span>}
                    </div>
                  )
                })()}
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <span>{COPY.console.groupDelay}</span>
                  <input
                    className="mk-input tabular"
                    type="number"
                    min={0}
                    max={40}
                    step={1}
                    style={{ width: 54, height: 24, fontSize: 11.5 }}
                    value={draftStaggerTicks}
                    onChange={(e) => handleStaggerTicksChange(Number(e.target.value) || 0)}
                  />
                  <span className="tabular">tick</span>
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
                  if (selectedClip.kind !== 'patch') return
                  const nextDraft = isAutoSummaryLabel(v) ? '' : v
                  draftLabelRef.current = nextDraft
                  setDraftLabel(nextDraft)
                }}
              />
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <span>起点 (ms)</span>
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
              <span>时长 (ms)</span>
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
                  if (selectedClip.kind === 'patch') setDraftDurationMs(nextDur)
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
                    粘贴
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
                        {keyframeAtPlayhead(ctxClip).hit ? '删除关键帧' : '添加关键帧'}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="mk-ctx-item"
                      onClick={() => {
                        const ids = clipTargets(ctxClip, project.tracks)
                        if (ids.length > 0) {
                          onSelectedIdsChange([...ids])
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
                    粘贴
                  </span>
                  <span className="mk-ctx-kbd">Ctrl+V</span>
                </button>
                <button
                  type="button"
                  className="mk-ctx-item"
                  disabled={ctxTrack?.kind === 'pyro' ? !hasSelectedPyro : !hasSelectedFixtures || ctxTrack?.kind !== 'fixture'}
                  onClick={() => {
                    if (ctxTrack?.kind === 'pyro') insertPyroClip(activePyro, ctxMenu.trackId, ctxMenu.clickMs)
                    else handleInsertAtPlayhead(ctxMenu.trackId, ctxMenu.clickMs)
                    setCtxMenu(null)
                  }}
                >
                  <span className="mk-ctx-item-left">
                    <Plus size={13} strokeWidth={1.5} />
                    插入当前切片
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
                    commitProject(nextProj)
                    setActiveTrackId(id)
                    setCtxMenu(null)
                  }}
                >
                  <span className="mk-ctx-item-left">
                    <Plus size={13} strokeWidth={1.5} />
                    {COPY.show.addFixtureTrack}
                  </span>
                </button>
                <button type="button" className="mk-ctx-item" onClick={() => {
                  addPyroTrack()
                  setCtxMenu(null)
                }}>
                  <span className="mk-ctx-item-left"><Plus size={13} strokeWidth={1.5} />新增烟火轨</span>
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
                    commitProject(nextProj)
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
                {ctxTrack.kind !== 'scene' && (
                  <button
                    type="button"
                    className="mk-ctx-item"
                    disabled={ctxTrack.kind === 'pyro' ? !hasSelectedPyro : !hasSelectedFixtures}
                    onClick={() => {
                      bindSelectedToTrack(ctxTrack.id)
                      setCtxMenu(null)
                    }}
                  >
                    <span className="mk-ctx-item-left">
                      <Link2 size={13} strokeWidth={1.5} />
                      {ctxTrack.kind === 'pyro' ? '绑定已选烟火设备' : '绑定已选灯具'}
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
                    commitProject(nextProj)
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
          <Lock size={12} strokeWidth={1.7} />
          <span>{stagingDragMeta.label}</span>
          <span className="tabular" style={{ opacity: 0.72 }}>
            ({(stagingDragMeta.durationMs / 1000).toFixed(1)} s)
          </span>
        </div>
      )}

      {/* All Projects Manager Modal */}
      {allProjectsOpen && (
        <div
          className="mk-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="mk-all-projects-title"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setAllProjectsOpen(false)
          }}
        >
          <div className="mk-modal mk-modal-wide">
            <div className="mk-modal-header">
              <div className="mk-modal-header-left">
                <h3 id="mk-all-projects-title" className="mk-modal-title">
                  {COPY.show.allProjectsTitle}
                </h3>
                <span className="mk-pill tabular">{projects.length} 个工程</span>
              </div>
              <button
                type="button"
                className="mk-btn sm"
                aria-label="关闭"
                onClick={() => setAllProjectsOpen(false)}
              >
                <X size={14} strokeWidth={1.75} />
              </button>
            </div>
            <div className="mk-all-projects-list">
              {groupedAllProjects.length === 0 ? (
                <div className="mk-all-projects-empty">{COPY.show.allProjectsEmpty}</div>
              ) : (
                groupedAllProjects.map((group) => (
                  <div key={group.key} className="mk-all-projects-group">
                    <div className="mk-all-projects-group-title">
                      <span>{group.title}</span>
                      <span className="tabular">{group.items.length}</span>
                    </div>
                    {group.items.map(({ proj, resolved, hasServerShow, offlineSceneName }) => {
                      const isCurrent = hasActiveProject && project.id === proj.id
                      const stageLabel = formatStageDisplayName(resolved.stageId, resolved.stageName)
                      const canOpenCurrent = Boolean(effectiveStageId && resolved.stageId === effectiveStageId)
                      const canSwitchOnline = Boolean(connected && resolved.stageId && resolved.onlineStage && !canOpenCurrent)
                      const canSwitchOffline = Boolean(
                        !connected &&
                          resolved.stageId &&
                          !canOpenCurrent &&
                          (offlineStages.some((s) => s.id === resolved.stageId) || Boolean(offlineSceneName)),
                      )
                      const updatedText = proj.updatedAt
                        ? new Date(proj.updatedAt).toLocaleString('zh-CN', {
                            month: '2-digit',
                            day: '2-digit',
                            hour: '2-digit',
                            minute: '2-digit',
                            hour12: false,
                          })
                        : ''
                      return (
                        <div key={proj.id} className={`mk-project-row ${isCurrent ? 'active' : ''}`}>
                          <div className="mk-project-row-info">
                            <div className="mk-project-row-head">
                              <span className="mk-project-row-name">{proj.name || '未命名演出'}</span>
                              {isCurrent && <span className="mk-project-tag ok">当前</span>}
                              {hasServerShow && <span className="mk-project-tag">已上传服务器</span>}
                            </div>
                            <div className="mk-project-row-meta tabular">
                              <span>
                                {stageLabel}
                                {resolved.inferred ? '（自动识别）' : ''}
                              </span>
                              <span>·</span>
                              <span>{proj.tracks?.length ?? 0} 轨 / {proj.clips?.length ?? 0} 切片</span>
                              <span>·</span>
                              <span>{formatMs(proj.durationMs || 0)}</span>
                              {updatedText && (
                                <>
                                  <span>·</span>
                                  <span>{updatedText}</span>
                                </>
                              )}
                            </div>
                          </div>
                          <div className="mk-project-row-actions">
                            {canOpenCurrent && (
                              <button
                                type="button"
                                className="mk-btn sm"
                                disabled={isCurrent}
                                onClick={() => handleOpenProjectFromModal(proj, resolved, offlineSceneName)}
                              >
                                <FolderOpen size={12} strokeWidth={1.5} />
                                {COPY.show.openProject}
                              </button>
                            )}
                            {(canSwitchOnline || canSwitchOffline) && (
                              <button
                                type="button"
                                className="mk-btn sm"
                                onClick={() => handleOpenProjectFromModal(proj, resolved, offlineSceneName)}
                              >
                                <FolderOpen size={12} strokeWidth={1.5} />
                                {COPY.show.switchAndOpen}
                              </button>
                            )}
                            <button
                              type="button"
                              className="mk-btn sm danger"
                              title={`删除工程 ${proj.name}`}
                              onClick={() => openDeleteProjectModal(proj)}
                            >
                              <Trash2 size={12} strokeWidth={1.5} />
                              {COPY.show.deleteProject}
                            </button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Delete Project Confirmation Modal */}
      {deleteModal && (
        <div
          className="mk-modal-backdrop is-top"
          role="dialog"
          aria-modal="true"
          aria-labelledby="mk-delete-project-title"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !deleteModal.busy) setDeleteModal(null)
          }}
        >
          <div className="mk-modal">
            <h3 id="mk-delete-project-title" className="mk-modal-title">
              {COPY.show.deleteConfirmTitle}
            </h3>
            <p className="mk-modal-body">
              确定删除本地工程 <strong>{deleteModal.name}</strong>？此操作无法撤销，未被引用的配乐缓存将一并清理。
            </p>
            {deleteModal.hasServerShow && (
              <label className="mk-modal-check">
                <input
                  type="checkbox"
                  checked={deleteModal.deleteServer}
                  disabled={deleteModal.busy}
                  onChange={(e) =>
                    setDeleteModal((prev) => (prev ? { ...prev, deleteServer: e.target.checked } : null))
                  }
                />
                <span>{COPY.show.deleteServerToo}</span>
              </label>
            )}
            <div className="mk-modal-actions">
              <button
                type="button"
                className="mk-btn sm"
                disabled={deleteModal.busy}
                onClick={() => setDeleteModal(null)}
              >
                {COPY.show.deleteConfirmCancel}
              </button>
              <button
                type="button"
                className="mk-btn sm danger confirm"
                disabled={deleteModal.busy}
                onClick={() => void confirmDeleteProject()}
              >
                <Trash2 size={12} strokeWidth={1.6} />
                {deleteModal.busy ? '删除中…' : COPY.show.deleteConfirmAction}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
})

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronRight, Plus, RotateCcw, Save, X, Zap } from 'lucide-react'
import { COPY } from '../copy/strings'
import { ConsoleAPI, hasBridge } from '../bridge/mygo'
import { liveFrameBus } from '../engine/liveFrameBus'
import type { CameraPreset, RenderMode } from '../engine/stageRenderer'
import {
  UNBOUND_PYRO_STAGE,
  type ConnectionStatus,
  type ExportedSceneSummary,
  type Fixture,
  type LightingState,
  type SceneDocument,
  type Snapshot,
} from '../types/monokit'
import { ColorSquarePicker } from './ColorSquarePicker'
import { PyroBinder } from './PyroBinder'
import { PyroConsole, usePyroSelection } from './PyroConsole'
import { RulerSlider } from './RulerSlider'
import { ViewportPanel } from './ViewportPanel'
import { VirtualizedFixtureList } from './VirtualizedFixtureList'

const EMPTY_IDS: string[] = []

type ConsoleSidebarItem =
  | {
      type: 'group'
      name: string
      members: Fixture[]
      collapsed: boolean
      allIn: boolean
      someIn: boolean
    }
  | {
      type: 'fixture'
      fixture: Fixture
    }

interface ConsoleWorkspaceProps {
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
  renderMode: RenderMode
  onRenderModeChange: (m: RenderMode) => void
  onDetachPreview?: () => void
  cameraPresetSignal?: { preset: CameraPreset; seq: number }
  onCameraPreset?: (p: CameraPreset) => void
  onToast: (msg: string) => void
}

function hasBeam(kind: string): boolean {
  return kind === 'profile' || kind === 'follow' || kind === 'laser'
}

function sameArray(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function mergePatch(dst: Record<string, unknown>, src: Record<string, unknown>) {
  for (const [k, v] of Object.entries(src)) {
    if (
      k === 'effect' &&
      v &&
      typeof v === 'object' &&
      dst.effect &&
      typeof dst.effect === 'object'
    ) {
      Object.assign(dst.effect as Record<string, unknown>, v as Record<string, unknown>)
    } else {
      dst[k] = v
    }
  }
}

function applyLightingPatch(base: LightingState, patch: Record<string, unknown>): LightingState {
  const next: LightingState = {
    ...base,
    effect: { ...base.effect },
  }
  const rec = next as unknown as Record<string, unknown>
  for (const [k, v] of Object.entries(patch)) {
    if (k === 'instant') continue
    if (k === 'effect' && v && typeof v === 'object') {
      Object.assign(next.effect, v as Record<string, unknown>)
    } else {
      rec[k] = v
    }
  }
  return next
}

export const ConsoleWorkspace = memo(function ConsoleWorkspace({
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
  renderMode,
  onRenderModeChange,
  onDetachPreview,
  cameraPresetSignal,
  onCameraPreset,
  onToast,
}: ConsoleWorkspaceProps) {
  const [splitPct, setSplitPct] = useState(52)
  const [activeKind, setActiveKind] = useState<string>('profile')
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({})
  const [sceneNameInput, setSceneNameInput] = useState('')
  const [creatingStage, setCreatingStage] = useState(false)
  const [newStageName, setNewStageName] = useState('')
  const [groupInput, setGroupInput] = useState('')
  const [renameInput, setRenameInput] = useState('')
  const [optimisticTick, setOptimisticTick] = useState(0)
  const [liveVersion, setLiveVersion] = useState(() => liveFrameBus.getUdpStateVersion())
  const lastLiveVersionRef = useRef(liveVersion)

  useEffect(() => {
    if (!active) return
    let timer: number | undefined
    let lastRefreshAt = 0
    const flush = () => {
      timer = undefined
      const version = liveFrameBus.getUdpStateVersion()
      if (version === lastLiveVersionRef.current) return
      lastLiveVersionRef.current = version
      lastRefreshAt = performance.now()
      setLiveVersion(version)
    }
    flush()
    const unsubscribe = liveFrameBus.subscribeUdp(() => {
      if (timer !== undefined || liveFrameBus.getUdpStateVersion() === lastLiveVersionRef.current) return
      const delay = 150 - (performance.now() - lastRefreshAt)
      if (delay <= 0) {
        flush()
      } else {
        timer = window.setTimeout(flush, delay)
      }
    })
    return () => {
      unsubscribe()
      window.clearTimeout(timer)
    }
  }, [active])
  const splitRef = useRef<HTMLDivElement | null>(null)
  const [resizing, setResizing] = useState(false)
  const optimisticRef = useRef<Map<string, { patch: Record<string, unknown>; expiresAt: number }>>(
    new Map(),
  )
  const optimisticCleanTimerRef = useRef<number | null>(null)
  const optimisticCtrlRef = useRef<
    Map<string, { groupDelay?: number; carouselTicks?: number; carouselEnabled?: boolean; expiresAt: number }>
  >(new Map())
  const pendingCtrlRef = useRef<{
    stageId: string
    kind: string
    groupDelay?: number
    carouselTicks?: number
  } | null>(null)
  const ctrlTimerRef = useRef<number | null>(null)
  const lastCtrlDispatchAtRef = useRef(0)
  const lastDispatchAtRef = useRef(0)

  // Per-kind selection memory (mirrors monokit-console.js tabStates)
  const tabSelectedRef = useRef<Record<string, string[]>>({
    profile: [],
    laser: [],
    q7: [],
    line: [],
    follow: [],
  })

  const fixtureById = useMemo(() => {
    const m = new Map<string, Fixture>()
    const list = snapshot?.fixtures ?? []
    for (let i = 0; i < list.length; i++) {
      const f = list[i]
      m.set(f.id, f)
    }
    return m
  }, [snapshot?.fixtures])

  // Synchronize external selection changes (e.g., picking a fixture in 3D)
  useEffect(() => {
    const currentTabSel = tabSelectedRef.current[activeKind] ?? []
    if (sameArray(selectedIds, currentTabSel)) return

    if (selectedIds.length === 0) {
      tabSelectedRef.current[activeKind] = []
      return
    }
    const first = fixtureById.get(selectedIds[0])
    if (first && first.kind !== activeKind && tabSelectedRef.current[first.kind] !== undefined) {
      tabSelectedRef.current[first.kind] = selectedIds
      setActiveKind(first.kind)
    } else {
      tabSelectedRef.current[activeKind] = selectedIds
    }
  }, [selectedIds, activeKind, fixtureById])

  const switchKind = (nextKind: string) => {
    if (nextKind === activeKind) return
    tabSelectedRef.current[activeKind] = selectedIds
    setActiveKind(nextKind)
    const restored = tabSelectedRef.current[nextKind] ?? []
    onSelectedIdsChange(restored)
  }

  const updateKindSelection = useCallback((ids: string[]) => {
    tabSelectedRef.current[activeKind] = ids
    onSelectedIdsChange(ids)
  }, [activeKind, onSelectedIdsChange])

  const stages = snapshot?.stages ?? []
  const effectiveStageId = stageId
  const pyro = usePyroSelection(snapshot, effectiveStageId)
  const connected = status?.wsState === 'connected'

  const inStageFixtures = useMemo(() => {
    const all = snapshot?.fixtures ?? []
    return effectiveStageId ? all.filter((f) => f.stageId === effectiveStageId) : all
  }, [snapshot?.fixtures, effectiveStageId])

  const countsByKind = useMemo(() => {
    const counts: Record<string, number> = { profile: 0, laser: 0, q7: 0, line: 0, follow: 0 }
    for (const f of inStageFixtures) {
      if (counts[f.kind] !== undefined) counts[f.kind]++
    }
    return counts
  }, [inStageFixtures])

  const kindFixtures = useMemo(
    () => inStageFixtures.filter((f) => f.kind === activeKind),
    [inStageFixtures, activeKind],
  )

  const groupedSidebar = useMemo(() => {
    const groupsMap = new Map<string, Fixture[]>()
    const ungrouped: Fixture[] = []
    for (const f of kindFixtures) {
      const g = (f.group || '').trim()
      if (!g) {
        ungrouped.push(f)
      } else {
        const arr = groupsMap.get(g) ?? []
        arr.push(f)
        groupsMap.set(g, arr)
      }
    }
    const groupNames = Array.from(groupsMap.keys()).sort()
    return { groupNames, groupsMap, ungrouped }
  }, [kindFixtures])

  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds])
  const selectedInKind = useMemo(
    () => kindFixtures.filter((f) => selectedIdSet.has(f.id)),
    [kindFixtures, selectedIdSet],
  )
  const toggleFixtureSelection = useCallback((id: string) => {
    updateKindSelection(selectedIdSet.has(id) ? selectedIds.filter((value) => value !== id) : [...selectedIds, id])
  }, [selectedIds, selectedIdSet, updateKindSelection])
  const focusFixture = useCallback((id: string) => updateKindSelection([id]), [updateKindSelection])

  const scheduleOptimisticCleanup = () => {
    if (optimisticCleanTimerRef.current !== null) {
      window.clearTimeout(optimisticCleanTimerRef.current)
    }
    optimisticCleanTimerRef.current = window.setTimeout(() => {
      optimisticCleanTimerRef.current = null
      const now = Date.now()
      let changed = false
      for (const [id, entry] of optimisticRef.current.entries()) {
        if (now >= entry.expiresAt) {
          optimisticRef.current.delete(id)
          changed = true
        }
      }
      for (const [k, entry] of optimisticCtrlRef.current.entries()) {
        if (now >= entry.expiresAt) {
          optimisticCtrlRef.current.delete(k)
          changed = true
        }
      }
      if (changed) setOptimisticTick((t) => t + 1)
    }, 1050)
  }

  const setPyroEnabled = pyro.setEnabled
  const handleViewportSelectFixture = useCallback(
    (id: string, additive: boolean) => {
      setPyroEnabled(false)
      onSelectFixtureFrom3D(id, additive)
    },
    [setPyroEnabled, onSelectFixtureFrom3D],
  )
  const handleViewportSelectFixtures = useCallback(
    (ids: string[], additive: boolean) => {
      if (ids.length) setPyroEnabled(false)
      onSelectFixturesFrom3D(ids, additive)
    },
    [setPyroEnabled, onSelectFixturesFrom3D],
  )

  const getServerState = (f: Fixture): LightingState => {
    const udp = liveFrameBus.getLatestUdpState(f.id)
    const base = udp && udp.revision >= f.state.revision ? udp : f.state
    if (base.followTarget === undefined && f.state.followTarget !== undefined) {
      return { ...base, followTarget: f.state.followTarget }
    }
    return base
  }

  const getLiveState = (f: Fixture): LightingState => {
    const base = getServerState(f)
    const opt = optimisticRef.current.get(f.id)
    if (opt && Date.now() < opt.expiresAt) {
      return applyLightingPatch(base, opt.patch)
    }
    return base
  }

  const primaryFixture: Fixture | null = selectedInKind[0] ?? null

  const primaryLiveState: LightingState | null = useMemo(() => {
    if (!primaryFixture) return null
    return getLiveState(primaryFixture)
  }, [primaryFixture, liveVersion, optimisticTick])

  const optimisticOverrides: Record<string, LightingState> | null = useMemo(() => {
    const now = Date.now()
    if (optimisticRef.current.size === 0) return null
    const out: Record<string, LightingState> = {}
    let count = 0
    for (const [id, entry] of optimisticRef.current.entries()) {
      if (now >= entry.expiresAt) continue
      const fix = fixtureById.get(id)
      if (!fix) continue
      out[id] = applyLightingPatch(getServerState(fix), entry.patch)
      count++
    }
    return count > 0 ? out : null
  }, [optimisticTick, fixtureById, liveVersion])

  const stageScenes = useMemo(() => {
    const all = snapshot?.scenes ?? []
    return effectiveStageId ? all.filter((s) => s.stageId === effectiveStageId) : all
  }, [snapshot?.scenes, effectiveStageId])

  const baseCtrl =
    (effectiveStageId && snapshot?.stageControllers?.[effectiveStageId]?.[activeKind]) ||
    snapshot?.controllers?.[activeKind]
  const ctrlKey = `${effectiveStageId}:${activeKind}`
  const ctrlOpt = optimisticCtrlRef.current.get(ctrlKey)
  const ctrl =
    baseCtrl && ctrlOpt && Date.now() < ctrlOpt.expiresAt
      ? {
          ...baseCtrl,
          groupDelay: ctrlOpt.groupDelay ?? baseCtrl.groupDelay,
          carouselTicks: ctrlOpt.carouselTicks ?? baseCtrl.carouselTicks,
          carouselEnabled: ctrlOpt.carouselEnabled ?? baseCtrl.carouselEnabled,
        }
      : baseCtrl

  const unboundPatchRejectedRef = useRef<string>('')
  const dispatchOp = async (op: string, data: Record<string, unknown>) => {
    if (!hasBridge()) return onToast('未连接服务端')
    const isUnboundPyroOp = op.startsWith('pyro.') && (data.stageId === '' || data.stageId == null)
    const sessionKey = status?.sessionId || ''
    if (isUnboundPyroOp && op === 'pyro.patch' && unboundPatchRejectedRef.current === sessionKey && sessionKey !== '') {
      return
    }
    try {
      const res = await ConsoleAPI.sendOp(op, data)
      if (!res.ok) {
        if (isUnboundPyroOp) {
          if (op === 'pyro.patch') unboundPatchRejectedRef.current = sessionKey
          onToast(COPY.pyro.unboundRejected)
        } else {
          onToast(res.message || '操作失败')
        }
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : '未连接服务端')
    }
  }

  // Optimistic client update + leading/trailing 33ms upload throttle (~30 req/s max)
  const pendingPatchRef = useRef<{ ids: string[]; patch: Record<string, unknown> } | null>(null)
  const flushTimerRef = useRef<number | null>(null)
  const patchInFlightRef = useRef(false)

  const flushPatch = () => {
    if (flushTimerRef.current !== null) {
      window.clearTimeout(flushTimerRef.current)
      flushTimerRef.current = null
    }
    if (patchInFlightRef.current) {
      return
    }
    const cur = pendingPatchRef.current
    pendingPatchRef.current = null
    if (!cur || cur.ids.length === 0) return
    lastDispatchAtRef.current = performance.now()
    patchInFlightRef.current = true
    void dispatchOp('fixture.patch', {
      stageId: effectiveStageId,
      ids: cur.ids,
      patch: cur.patch,
    }).finally(() => {
      patchInFlightRef.current = false
      if (pendingPatchRef.current && flushTimerRef.current === null) {
        flushTimerRef.current = window.setTimeout(flushPatch, Math.max(4, 33 - (performance.now() - lastDispatchAtRef.current)))
      }
    })
  }

  const targetIds = useMemo(() => selectedInKind.map((f) => f.id), [selectedInKind])

  const patchTargets = (patch: Record<string, unknown>, immediate = false) => {
    if (targetIds.length === 0) return
    const expiresAt = Date.now() + 1000
    for (const id of targetIds) {
      const existing = optimisticRef.current.get(id)
      const nextPatch = existing && Date.now() < existing.expiresAt ? existing.patch : {}
      mergePatch(nextPatch, patch)
      optimisticRef.current.set(id, { patch: nextPatch, expiresAt })
    }
    scheduleOptimisticCleanup()
    setOptimisticTick((t) => t + 1)

    if (immediate) {
      if (flushTimerRef.current !== null) {
        window.clearTimeout(flushTimerRef.current)
        flushTimerRef.current = null
      }
      const combined: Record<string, unknown> = {}
      if (pendingPatchRef.current && sameArray(pendingPatchRef.current.ids, targetIds)) {
        mergePatch(combined, pendingPatchRef.current.patch)
      }
      mergePatch(combined, patch)
      pendingPatchRef.current = null
      lastDispatchAtRef.current = performance.now()
      void dispatchOp('fixture.patch', {
        stageId: effectiveStageId,
        ids: targetIds,
        patch: combined,
      })
      return
    }

    if (!pendingPatchRef.current || !sameArray(pendingPatchRef.current.ids, targetIds)) {
      pendingPatchRef.current = { ids: targetIds, patch: {} }
    }
    mergePatch(pendingPatchRef.current.patch, patch)

    const elapsed = performance.now() - lastDispatchAtRef.current
    if (elapsed >= 33) {
      flushPatch()
    } else if (flushTimerRef.current === null) {
      flushTimerRef.current = window.setTimeout(flushPatch, Math.max(4, 33 - elapsed))
    }
  }

  const flushCtrl = () => {
    if (ctrlTimerRef.current !== null) {
      window.clearTimeout(ctrlTimerRef.current)
      ctrlTimerRef.current = null
    }
    const cur = pendingCtrlRef.current
    pendingCtrlRef.current = null
    if (!cur) return
    lastCtrlDispatchAtRef.current = performance.now()
    if (cur.groupDelay !== undefined) {
      void dispatchOp('controller.groupDelay', {
        stageId: cur.stageId,
        kind: cur.kind,
        ticks: cur.groupDelay,
      })
    }
    if (cur.carouselTicks !== undefined) {
      void dispatchOp('controller.carousel', {
        stageId: cur.stageId,
        kind: cur.kind,
        ticks: cur.carouselTicks,
      })
    }
  }

  const patchCtrlSlider = (which: 'groupDelay' | 'carouselTicks', ticks: number) => {
    if (!effectiveStageId) return
    const existing = optimisticCtrlRef.current.get(ctrlKey)
    const next = existing && Date.now() < existing.expiresAt ? { ...existing } : { expiresAt: 0 }
    next[which] = ticks
    next.expiresAt = Date.now() + 1000
    optimisticCtrlRef.current.set(ctrlKey, next)
    scheduleOptimisticCleanup()
    setOptimisticTick((t) => t + 1)

    if (
      !pendingCtrlRef.current ||
      pendingCtrlRef.current.stageId !== effectiveStageId ||
      pendingCtrlRef.current.kind !== activeKind
    ) {
      pendingCtrlRef.current = { stageId: effectiveStageId, kind: activeKind }
    }
    pendingCtrlRef.current[which] = ticks

    const elapsed = performance.now() - lastCtrlDispatchAtRef.current
    if (elapsed >= 33) {
      flushCtrl()
    } else if (ctrlTimerRef.current === null) {
      ctrlTimerRef.current = window.setTimeout(flushCtrl, Math.max(4, 33 - elapsed))
    }
  }

  useEffect(() => {
    if (!resizing) return
    const onMove = (e: MouseEvent) => {
      const el = splitRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      const pct = ((e.clientX - rect.left) / rect.width) * 100
      setSplitPct(Math.max(28, Math.min(72, pct)))
    }
    const onUp = () => setResizing(false)
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [resizing])

  const st = primaryLiveState
  const eff = st?.effect
  const showBeamControls = hasBeam(activeKind)
  const isLaser = activeKind === 'laser'
  const batchMode = targetIds.length > 1
  const allSelected = kindFixtures.length > 0 && selectedInKind.length === kindFixtures.length

  const brightnessMode = eff?.strobe
    ? 'STROBE'
    : eff?.breathe
      ? 'BREATHE'
      : eff?.flow
        ? 'FLOW'
        : 'STEADY'

  const sidebarItems = useMemo<ConsoleSidebarItem[]>(() => {
    const out: ConsoleSidebarItem[] = []
    for (let i = 0; i < groupedSidebar.groupNames.length; i++) {
      const gName = groupedSidebar.groupNames[i]
      const members = groupedSidebar.groupsMap.get(gName) ?? []
      const collapsed = !!collapsedGroups[gName]
      let selectedCount = 0
      for (let j = 0; j < members.length; j++) {
        if (selectedIdSet.has(members[j].id)) selectedCount++
      }
      const allIn = members.length > 0 && selectedCount === members.length
      const someIn = selectedCount > 0 && selectedCount < members.length
      out.push({ type: 'group', name: gName, members, collapsed, allIn, someIn })
      if (!collapsed) {
        for (let j = 0; j < members.length; j++) {
          out.push({ type: 'fixture', fixture: members[j] })
        }
      }
    }
    for (let i = 0; i < groupedSidebar.ungrouped.length; i++) {
      out.push({ type: 'fixture', fixture: groupedSidebar.ungrouped[i] })
    }
    return out
  }, [groupedSidebar, collapsedGroups, selectedIdSet])

  const renderSidebarItem = (item: ConsoleSidebarItem) => {
    if (item.type === 'group') {
      const { name: gName, members, collapsed, allIn, someIn } = item
      const toggleGroupSelection = () => {
        const next = new Set(selectedIds)
        if (allIn) {
          for (let i = 0; i < members.length; i++) next.delete(members[i].id)
        } else {
          for (let i = 0; i < members.length; i++) next.add(members[i].id)
        }
        updateKindSelection(Array.from(next))
      }
      return (
        <div className={`mk-group-header ${allIn ? 'all-selected' : ''}`}>
          <input
            ref={(el) => {
              if (el) el.indeterminate = someIn
            }}
            type="checkbox"
            aria-label={gName}
            checked={allIn}
            onChange={toggleGroupSelection}
          />
          <button
            type="button"
            className="mk-group-toggle"
            aria-label={collapsed ? '展开分组' : '收起分组'}
            onClick={() =>
              setCollapsedGroups((prev) => ({ ...prev, [gName]: !prev[gName] }))
            }
          >
            <ChevronRight size={13} strokeWidth={1.75} className={`mk-chevron ${collapsed ? '' : 'open'}`} />
          </button>
          <button
            type="button"
            className="mk-group-label"
            onClick={toggleGroupSelection}
          >
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {gName}
            </span>
            <span className="mk-group-count tabular">{members.length}</span>
          </button>
        </div>
      )
    }
    const fixture = item.fixture
    const live = getLiveState(fixture)
    return (
      <FixtureRow
        id={fixture.id}
        name={fixture.name}
        enabled={live.enabled}
        color={live.enabled ? live.color : 0}
        checked={selectedIdSet.has(fixture.id)}
        onToggleCheck={toggleFixtureSelection}
        onFocus={focusFixture}
      />
    )
  }

  const stagePicker = (
    <select
      className="mk-select"
      aria-label="舞台"
      value={pyro.enabled && pyro.viewingUnbound ? UNBOUND_PYRO_STAGE : effectiveStageId}
      onChange={(event) => {
        const val = event.target.value
        if (val === UNBOUND_PYRO_STAGE) {
          pyro.setViewingUnbound(true)
        } else {
          pyro.setViewingUnbound(false)
          onStageIdChange(val)
        }
      }}
      style={{ minWidth: 132 }}
    >
      {!pyro.enabled && <option value="">{COPY.console.stageAll}</option>}
      {pyro.enabled && !effectiveStageId && !pyro.viewingUnbound && (
        <option value="">{COPY.show.stageUnboundOption}</option>
      )}
      {stages.map((stage) => (
        <option key={stage.id} value={stage.id}>
          {stage.name} ({pyro.enabled ? stage.pyroDevices ?? 0 : stage.fixtures})
        </option>
      ))}
      {pyro.enabled && pyro.unboundCount > 0 && (
        <option value={UNBOUND_PYRO_STAGE}>
          {COPY.pyro.unboundStage} ({pyro.unboundCount})
        </option>
      )}
    </select>
  )

  return (
    <div ref={splitRef} className="mk-split">
      <div style={{ width: `${splitPct}%`, minWidth: 280, height: '100%' }}>
        <ViewportPanel
          active={active}
          onReady={onViewportReady}
          sceneDoc={sceneDoc}
          scenes={scenes}
          boundStageId={connected && effectiveStageId ? effectiveStageId : ''}
          activeSceneName={activeSceneName}
          onSelectScene={onSelectScene}
          snapshot={snapshot}
          showOverrides={null}
          optimisticOverrides={optimisticOverrides}
          selectedIds={pyro.enabled ? EMPTY_IDS : selectedIds}
          selectedPyroIds={pyro.enabled ? pyro.ids : undefined}
          pyroStageId={pyro.enabled && pyro.viewingUnbound ? UNBOUND_PYRO_STAGE : effectiveStageId}
          onSelectPyro={pyro.selectFromViewport}
          onSelectFixture={handleViewportSelectFixture}
          onSelectFixtures={handleViewportSelectFixtures}
          renderMode={renderMode}
          onRenderModeChange={onRenderModeChange}
          status={status}
          onDetachPreview={onDetachPreview}
          cameraPresetSignal={cameraPresetSignal}
          onCameraPreset={onCameraPreset}
        />
      </div>

      <div
        className={`mk-resizer ${resizing ? 'dragging' : ''}`}
        onMouseDown={() => setResizing(true)}
      />

      <div className="mk-console-pane">
        {snapshot?.pyroAvailable && (
          <div className="mk-bar mk-pyro-domains">
            <div className="mk-segmented">
              <button
                type="button"
                className={`mk-btn sm${!pyro.enabled ? ' active' : ''}`}
                aria-pressed={!pyro.enabled}
                onClick={() => pyro.setEnabled(false)}
              >
                {COPY.pyro.lighting}
                <span className="tabular">{inStageFixtures.length}</span>
              </button>
              <button
                type="button"
                className={`mk-btn sm${pyro.enabled ? ' active' : ''}`}
                aria-pressed={pyro.enabled}
                onClick={() => pyro.setEnabled(true)}
              >
                {COPY.pyro.domain}
                <span className="tabular">{pyro.totalVisibleCount}</span>
              </button>
            </div>
            {pyro.enabled && stagePicker}
            {pyro.enabled && connected && effectiveStageId && !pyro.viewingUnbound && (
              <PyroBinder key={effectiveStageId} stageId={effectiveStageId} players={snapshot.players ?? []} onToast={onToast} />
            )}
          </div>
        )}
        {pyro.enabled ? (
          <PyroConsole
            key={pyro.viewingUnbound ? UNBOUND_PYRO_STAGE : effectiveStageId}
            selection={pyro}
            stageId={pyro.viewingUnbound ? '' : effectiveStageId}
            channel={snapshot?.pyroChannels?.[pyro.viewingUnbound ? '' : effectiveStageId]?.[pyro.kind]}
            online={active && connected && (pyro.viewingUnbound || !!effectiveStageId)}
            send={dispatchOp}
          />
        ) : (
        <>
        <div className="mk-bar">
          {stagePicker}
          {!creatingStage ? (
            <button
              type="button"
              className="mk-btn sm"
              onClick={() => {
                setNewStageName(`Stage ${stages.length + 1}`)
                setCreatingStage(true)
              }}
            >
              <Plus size={14} strokeWidth={1.5} />
              {COPY.console.createStage}
            </button>
          ) : (
            <div className="mk-inline-create">
              <input
                autoFocus
                className="mk-input"
                placeholder="舞台名称"
                value={newStageName}
                onChange={(e) => setNewStageName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && newStageName.trim()) {
                    void dispatchOp('stage.create', { name: newStageName.trim() })
                    setCreatingStage(false)
                  } else if (e.key === 'Escape') {
                    setCreatingStage(false)
                  }
                }}
                style={{ width: 120, height: 24, border: 'none', background: 'transparent' }}
              />
              <button
                type="button"
                className="mk-btn sm primary"
                style={{ height: 24, padding: '0 6px' }}
                disabled={!newStageName.trim()}
                aria-label="确认创建舞台"
                onClick={() => {
                  if (!newStageName.trim()) return
                  void dispatchOp('stage.create', { name: newStageName.trim() })
                  setCreatingStage(false)
                }}
              >
                <Check size={12} strokeWidth={2} />
              </button>
              <button
                type="button"
                className="mk-btn sm"
                style={{ height: 24, padding: '0 6px' }}
                aria-label="取消创建舞台"
                onClick={() => setCreatingStage(false)}
              >
                <X size={12} strokeWidth={1.75} />
              </button>
            </div>
          )}

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginLeft: 'auto' }}>
            <input
              className="mk-input"
              placeholder={COPY.console.scenePlaceholder}
              value={sceneNameInput}
              onChange={(e) => setSceneNameInput(e.target.value)}
              style={{ width: 120 }}
            />
            <button
              type="button"
              className="mk-btn sm"
              disabled={!effectiveStageId || !sceneNameInput.trim()}
              onClick={() => {
                void dispatchOp('scene.save', { stageId: effectiveStageId, name: sceneNameInput.trim() })
                setSceneNameInput('')
              }}
            >
              <Save size={13} strokeWidth={1.5} />
              {COPY.console.saveScene}
            </button>
            <button
              type="button"
              className="mk-btn sm danger"
              disabled={!effectiveStageId}
              onClick={() =>
                void dispatchOp('controller.resetType', { stageId: effectiveStageId, kind: activeKind })
              }
            >
              <RotateCcw size={12} strokeWidth={1.5} />
              {COPY.console.resetType}
            </button>
          </div>
        </div>

        {/* 5 Exact MC Kind Tabs + Stage Scenes */}
        <div className="mk-bar" style={{ justifyContent: 'space-between' }}>
          <div className="mk-chip-row">
            {COPY.console.kinds.map((k) => (
              <button
                key={k.id}
                type="button"
                className={`mk-btn sm ${activeKind === k.id ? 'active' : ''}`}
                onClick={() => switchKind(k.id)}
              >
                <span>{k.label}</span>
                <span className="tabular" style={{ opacity: 0.72 }}>
                  {countsByKind[k.id] ?? 0}
                </span>
              </button>
            ))}
          </div>

          <div className="mk-chip-row">
            {stageScenes.map((sc) => (
              <div key={sc.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                <button
                  type="button"
                  className="mk-btn sm"
                  onClick={() =>
                    void dispatchOp('scene.apply', { id: sc.id, stageId: effectiveStageId })
                  }
                >
                  {sc.name}
                </button>
                <button
                  type="button"
                  className="mk-btn sm danger"
                  style={{ padding: '0 5px' }}
                  aria-label="删除场景"
                  title="删除场景"
                  onClick={() =>
                    void dispatchOp('scene.delete', { id: sc.id, stageId: effectiveStageId })
                  }
                >
                  <X size={12} strokeWidth={1.75} />
                </button>
              </div>
            ))}
          </div>
        </div>

        {effectiveStageId && ctrl && (
          <div className="mk-stagger-strip">
            <span className="mk-stagger-label">{COPY.console.groupDelay}</span>
            <RulerSlider
              compact
              title={COPY.console.groupDelay}
              min={0}
              max={40}
              step={1}
              value={ctrl.groupDelay}
              onChange={(ticks) => patchCtrlSlider('groupDelay', ticks)}
            />
            <span className="tabular mk-stagger-val">{ctrl.groupDelay} tick</span>
          </div>
        )}

        <div className="mk-console-body">
          {/* Left Sidebar: All/None + Grouped Fixture Checklist */}
          <div className="mk-fixture-sidebar">
            <div className="mk-bar" style={{ padding: '6px 8px', justifyContent: 'space-between' }}>
              <button
                type="button"
                className={`mk-btn sm ${allSelected ? 'active' : ''}`}
                disabled={kindFixtures.length === 0}
                onClick={() =>
                  updateKindSelection(allSelected ? [] : kindFixtures.map((f) => f.id))
                }
              >
                {allSelected ? COPY.console.unselectAll : COPY.console.selectAll}
              </button>
              <span className="tabular" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                {kindFixtures.length} 盏
              </span>
            </div>

            <VirtualizedFixtureList
              className="mk-list-scroll"
              items={sidebarItems}
              rowHeight={36}
              getKey={(item) => (item.type === 'group' ? `grp:${item.name}` : item.fixture.id)}
              renderItem={renderSidebarItem}
            />
          </div>

          {/* Right Control Deck (1:1 MC Console Layout) */}
          <div className="mk-deck-scroll">
            {!st || !eff ? null : (
              <>
                {/* Top Fixture Action Bar */}
                <div className="mk-section">
                  <div className="mk-section-title">
                    <span>
                      {batchMode ? (
                        <>已选 <span className="tabular">{targetIds.length}</span> 盏</>
                      ) : (
                        <>
                          {primaryFixture?.name}{' '}
                          <span className="tabular">({primaryFixture?.x}, {primaryFixture?.y}, {primaryFixture?.z})</span>
                        </>
                      )}
                    </span>
                    <div className="mk-section-actions">
                      <button
                        type="button"
                        className={`mk-btn sm ${st.enabled ? 'active' : ''}`}
                        onClick={() => patchTargets({ enabled: true, instant: true }, true)}
                      >
                        {COPY.console.switchOn}
                      </button>
                      <button
                        type="button"
                        className={`mk-btn sm ${!st.enabled ? 'active' : ''}`}
                        onClick={() => patchTargets({ enabled: false, instant: true }, true)}
                      >
                        {COPY.console.switchOff}
                      </button>
                      <button
                        type="button"
                        className="mk-btn sm"
                        onClick={() => patchTargets({ enabled: true, instant: false }, true)}
                      >
                        {COPY.console.fadeOn}
                      </button>
                      <button
                        type="button"
                        className="mk-btn sm"
                        onClick={() => patchTargets({ enabled: false, instant: false }, true)}
                      >
                        {COPY.console.fadeOff}
                      </button>
                    </div>
                  </div>

                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                    {!batchMode && primaryFixture && (
                      <>
                        <input
                          className="mk-input"
                          placeholder={primaryFixture.name}
                          value={renameInput}
                          onChange={(e) => setRenameInput(e.target.value)}
                          style={{ width: 150, height: 26 }}
                        />
                        <button
                          type="button"
                          className="mk-btn sm"
                          disabled={!renameInput.trim()}
                          onClick={() => {
                            void dispatchOp('fixture.rename', {
                              stageId: effectiveStageId,
                              id: primaryFixture.id,
                              name: renameInput.trim(),
                            })
                            setRenameInput('')
                          }}
                        >
                          {COPY.console.renameFixture}
                        </button>
                      </>
                    )}
                    <span style={{ fontSize: 12, color: 'var(--text-secondary)', marginLeft: 4 }}>
                      {COPY.console.groupsTitle}
                    </span>
                    <input
                      className="mk-input"
                      placeholder={primaryFixture?.group || COPY.console.groupPlaceholder}
                      value={groupInput}
                      onChange={(e) => setGroupInput(e.target.value)}
                      style={{ width: 140, height: 26 }}
                    />
                    <button
                      type="button"
                      className="mk-btn sm"
                      onClick={() => {
                        void dispatchOp('fixture.setGroup', {
                          stageId: effectiveStageId,
                          ids: targetIds,
                          group: groupInput.trim(),
                        })
                      }}
                    >
                      {COPY.console.applyGroup}
                    </button>
                  </div>
                </div>

                {/* Follow Card (Follow Only) */}
                {activeKind === 'follow' && (
                  <div className="mk-section">
                    <div className="mk-section-title">
                      <span>{COPY.console.followSection}</span>
                      <div className="mk-section-actions">
                        <span
                          className={`mk-pill ${st.followTarget ? (primaryFixture?.followSuppressed ? 'warn' : 'ok') : ''}`}
                        >
                          {!st.followTarget
                            ? '未跟随'
                            : primaryFixture?.followSuppressed
                              ? `超出 64 格 · ${st.followTarget}`
                              : `跟随中 · ${st.followTarget}`}
                        </span>
                        <button
                          type="button"
                          className={`mk-btn sm ${!st.followTarget ? 'active' : ''}`}
                          onClick={() => patchTargets({ followTarget: '' }, true)}
                        >
                          {COPY.console.followClear}
                        </button>
                      </div>
                    </div>
                    <div className="mk-chip-row">
                      {(snapshot?.players ?? []).map((p) => {
                        const isTracking =
                          (st.followTarget ?? '').toLowerCase() === p.id.toLowerCase()
                        return (
                          <button
                            key={p.id}
                            type="button"
                            className={`mk-btn sm ${isTracking ? 'active' : ''}`}
                            onClick={() => patchTargets({ followTarget: p.id }, true)}
                          >
                            {p.id}
                          </button>
                        )
                      })}
                      {(snapshot?.players?.length ?? 0) === 0 && (
                        <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>无在线玩家</span>
                      )}
                    </div>
                  </div>
                )}

                {/* Motion Card (profile / laser / follow only) */}
                {showBeamControls && (
                  <div className="mk-section">
                    <div className="mk-section-title">
                      <span>{COPY.console.motionSection}</span>
                      <div className="mk-section-actions">
                        <div className="mk-chip-row">
                          {COPY.console.movements.map((mv) => (
                            <button
                              key={mv.id}
                              type="button"
                              className={`mk-btn sm ${eff.movement === mv.id ? 'active' : ''}`}
                              onClick={() => patchTargets({ effect: { movement: mv.id } }, true)}
                            >
                              {mv.label}
                            </button>
                          ))}
                        </div>
                        <button
                          type="button"
                          className="mk-btn sm"
                          onClick={() => patchTargets({ pan: 0, tilt: 0 }, true)}
                        >
                          {COPY.console.centerAxis}
                        </button>
                      </div>
                    </div>

                    <div className="mk-field-grid">
                      <RulerSlider
                        label={COPY.console.pan}
                        valueText={`${Math.round(st.pan)}°`}
                        min={-180}
                        max={180}
                        step={1}
                        value={st.pan}
                        onChange={(pan) => patchTargets({ pan })}
                      />
                      <RulerSlider
                        label={COPY.console.tilt}
                        valueText={`${Math.round(st.tilt)}°`}
                        min={-90}
                        max={90}
                        step={1}
                        value={st.tilt}
                        onChange={(tilt) => patchTargets({ tilt })}
                      />
                      <RulerSlider
                        label={COPY.console.amplitude}
                        valueText={`${Math.round(eff.amplitude)}°`}
                        min={0}
                        max={180}
                        step={1}
                        value={eff.amplitude}
                        onChange={(amplitude) => patchTargets({ effect: { amplitude } })}
                      />
                      <RulerSlider
                        label={COPY.console.freq}
                        valueText={eff.freq.toFixed(2)}
                        min={0}
                        max={1}
                        step={0.01}
                        value={eff.freq}
                        onChange={(freq) => patchTargets({ effect: { freq } })}
                      />
                      <RulerSlider
                        label={COPY.console.rotateSpeed}
                        valueText={eff.rotateSpeed.toFixed(1)}
                        min={-45}
                        max={45}
                        step={0.5}
                        value={eff.rotateSpeed}
                        onChange={(rotateSpeed) => patchTargets({ effect: { rotateSpeed } })}
                      />
                    </div>
                  </div>
                )}

                {/* Laser Card OR Beam Card (profile/follow) OR Brightness Mode Card (q7/line) */}
                {isLaser ? (
                  <div className="mk-section">
                    <div className="mk-section-title">
                      <span>{COPY.console.laserSection}</span>
                      <div className="mk-chip-row">
                        <button
                          type="button"
                          className={`mk-btn sm ${!st.laserSheet ? 'active' : ''}`}
                          onClick={() => patchTargets({ laserSheet: false }, true)}
                        >
                          {COPY.console.laserSeparate}
                        </button>
                        <button
                          type="button"
                          className={`mk-btn sm ${st.laserSheet ? 'active' : ''}`}
                          onClick={() => patchTargets({ laserSheet: true }, true)}
                        >
                          {COPY.console.laserSheet}
                        </button>
                      </div>
                    </div>
                    <div className="mk-field-grid">
                      <RulerSlider
                        label={COPY.console.beamLength}
                        valueText={`${st.length.toFixed(1)} 格`}
                        min={1}
                        max={64}
                        step={0.5}
                        value={st.length}
                        onChange={(length) => patchTargets({ length })}
                      />
                      <RulerSlider
                        label={COPY.console.beamCount}
                        valueText={st.beamCount}
                        min={1}
                        max={32}
                        step={1}
                        value={st.beamCount}
                        onChange={(beamCount) => patchTargets({ beamCount })}
                      />
                      <RulerSlider
                        label={COPY.console.fanAngle}
                        valueText={`${Math.round(st.fanAngle)}°`}
                        min={0}
                        max={180}
                        step={1}
                        value={st.fanAngle}
                        onChange={(fanAngle) => patchTargets({ fanAngle })}
                      />
                      <RulerSlider
                        label={COPY.console.fanRoll}
                        valueText={`${Math.round(st.fanRoll)}°`}
                        min={-180}
                        max={180}
                        step={1}
                        value={st.fanRoll}
                        onChange={(fanRoll) => patchTargets({ fanRoll })}
                      />
                      <RulerSlider
                        label={COPY.console.thickness}
                        valueText={st.thickness.toFixed(3)}
                        min={0.01}
                        max={0.5}
                        step={0.005}
                        value={st.thickness}
                        onChange={(thickness) => patchTargets({ thickness })}
                      />
                    </div>
                    <div className="mk-chip-row">
                      <button
                        type="button"
                        className={`mk-btn sm ${eff.strobe ? 'active' : ''}`}
                        aria-pressed={eff.strobe}
                        onClick={() => patchTargets({ effect: { strobe: !eff.strobe } }, true)}
                      >
                        频闪
                      </button>
                      <button
                        type="button"
                        className="mk-btn sm danger"
                        onPointerDown={() =>
                          void dispatchOp('fixture.holdStrobe', {
                            stageId: effectiveStageId,
                            ids: targetIds,
                            on: true,
                          })
                        }
                        onPointerUp={() =>
                          void dispatchOp('fixture.holdStrobe', {
                            stageId: effectiveStageId,
                            ids: targetIds,
                            on: false,
                          })
                        }
                        onPointerLeave={() =>
                          void dispatchOp('fixture.holdStrobe', {
                            stageId: effectiveStageId,
                            ids: targetIds,
                            on: false,
                          })
                        }
                      >
                        <Zap size={13} strokeWidth={1.5} />
                        {COPY.console.holdStrobe}
                      </button>
                    </div>
                    <RulerSlider
                      label={COPY.console.strobeTicks}
                      valueText={`${eff.strobeTicks} tick`}
                      min={1}
                      max={40}
                      step={1}
                      value={eff.strobeTicks}
                      onChange={(strobeTicks) => patchTargets({ effect: { strobeTicks } })}
                    />
                  </div>
                ) : (
                  <div className="mk-section">
                    <div className="mk-section-title">
                      <span>{showBeamControls ? COPY.console.beamSection : COPY.console.brightnessModeSection}</span>
                      <div className="mk-section-actions">
                        <div className="mk-chip-row">
                          {COPY.console.brightnessEffects.map((b) => (
                            <button
                              key={b.id}
                              type="button"
                              className={`mk-btn sm ${brightnessMode === b.id ? 'active' : ''}`}
                              onClick={() =>
                                patchTargets(
                                  {
                                    effect: {
                                      strobe: b.id === 'STROBE',
                                      breathe: b.id === 'BREATHE',
                                      flow: b.id === 'FLOW',
                                    },
                                  },
                                  true,
                                )
                              }
                            >
                              {b.label}
                            </button>
                          ))}
                        </div>
                        <button
                          type="button"
                          className="mk-btn sm danger"
                          onPointerDown={() =>
                            void dispatchOp('fixture.holdStrobe', {
                              stageId: effectiveStageId,
                              ids: targetIds,
                              on: true,
                            })
                          }
                          onPointerUp={() =>
                            void dispatchOp('fixture.holdStrobe', {
                              stageId: effectiveStageId,
                              ids: targetIds,
                              on: false,
                            })
                          }
                          onPointerLeave={() =>
                            void dispatchOp('fixture.holdStrobe', {
                              stageId: effectiveStageId,
                              ids: targetIds,
                              on: false,
                            })
                          }
                        >
                          <Zap size={13} strokeWidth={1.5} />
                          {COPY.console.holdStrobe}
                        </button>
                      </div>
                    </div>

                    {showBeamControls && (
                      <div className="mk-field-grid">
                        <RulerSlider
                          label={COPY.console.beamLength}
                          valueText={`${st.length.toFixed(1)} 格`}
                          min={1}
                          max={64}
                          step={0.5}
                          value={st.length}
                          onChange={(length) => patchTargets({ length })}
                        />
                        <RulerSlider
                          label={COPY.console.beamAngle}
                          valueText={`${st.angle.toFixed(0)}°`}
                          min={0.5}
                          max={90}
                          step={0.5}
                          value={st.angle}
                          onChange={(angle) => patchTargets({ angle })}
                        />
                      </div>
                    )}

                    {brightnessMode === 'BREATHE' && (
                      <RulerSlider
                        label={COPY.console.breathePeriod}
                        valueText={`${eff.breathePeriod.toFixed(1)} s`}
                        min={0.5}
                        max={12}
                        step={0.1}
                        value={eff.breathePeriod}
                        onChange={(breathePeriod) => patchTargets({ effect: { breathePeriod } })}
                      />
                    )}

                    {brightnessMode === 'STROBE' && (
                      <RulerSlider
                        label={COPY.console.strobeTicks}
                        valueText={`${eff.strobeTicks} tick`}
                        min={1}
                        max={40}
                        step={1}
                        value={eff.strobeTicks}
                        onChange={(strobeTicks) => patchTargets({ effect: { strobeTicks } })}
                      />
                    )}

                    {brightnessMode === 'FLOW' && (
                      <>
                        <div className="mk-chip-row" style={{ alignItems: 'center' }}>
                          <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                            {COPY.console.flowDirLabel}
                          </span>
                          {COPY.console.flowDirs.map((d) => (
                            <button
                              key={d.id}
                              type="button"
                              className={`mk-btn sm ${eff.flowDirection === d.id ? 'active' : ''}`}
                              onClick={() => patchTargets({ effect: { flowDirection: d.id } }, true)}
                            >
                              {d.label}
                            </button>
                          ))}
                        </div>
                        <div className="mk-field-grid">
                          <RulerSlider
                            label={COPY.console.flowSpeed}
                            valueText={`${eff.flowSpeed.toFixed(1)} 盏/秒`}
                            min={0.5}
                            max={20}
                            step={0.5}
                            value={eff.flowSpeed}
                            onChange={(flowSpeed) => patchTargets({ effect: { flowSpeed } })}
                          />
                          <RulerSlider
                            label={COPY.console.flowWidth}
                            valueText={`${eff.flowWidth.toFixed(2)} 盏`}
                            min={1}
                            max={12}
                            step={0.25}
                            value={eff.flowWidth}
                            onChange={(flowWidth) => patchTargets({ effect: { flowWidth } })}
                          />
                          <RulerSlider
                            label={COPY.console.flowGap}
                            valueText={`${eff.flowGap.toFixed(2)} 盏`}
                            min={0.5}
                            max={12}
                            step={0.25}
                            value={eff.flowGap}
                            onChange={(flowGap) => patchTargets({ effect: { flowGap } })}
                          />
                        </div>
                      </>
                    )}
                  </div>
                )}

                {/* Color Card */}
                <div className="mk-section">
                  <div className="mk-section-title">
                    <span>{COPY.console.colorSection}</span>
                    <div className="mk-chip-row">
                      {COPY.console.colorModes.map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          className={`mk-btn sm ${eff.colorMode === m.id ? 'active' : ''}`}
                          onClick={() => patchTargets({ effect: { colorMode: m.id } }, true)}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <ColorSquarePicker color={st.color} onChange={(c) => patchTargets({ color: c })} />

                  <RulerSlider
                    label={COPY.console.intensity}
                    valueText={Math.round(st.intensity * 255)}
                    min={0}
                    max={1}
                    step={0.01}
                    value={st.intensity}
                    onChange={(intensity) => patchTargets({ intensity })}
                  />
                  {eff.colorMode === 'HSV_GRADIENT' && (
                    <div className="mk-field-grid">
                      <RulerSlider
                        label={COPY.console.hsvSpeed}
                        valueText={eff.hsvSpeed.toFixed(1)}
                        min={0}
                        max={30}
                        step={0.5}
                        value={eff.hsvSpeed}
                        onChange={(hsvSpeed) => patchTargets({ effect: { hsvSpeed } })}
                      />
                      <RulerSlider
                        label={COPY.console.hsvPhase}
                        valueText={`${Math.round(eff.phase)}°`}
                        min={0}
                        max={360}
                        step={5}
                        value={eff.phase}
                        onChange={(phase) => patchTargets({ effect: { phase } })}
                      />
                      <RulerSlider
                        label={COPY.console.hsvSat}
                        valueText={eff.saturation.toFixed(2)}
                        min={0}
                        max={1}
                        step={0.01}
                        value={eff.saturation}
                        onChange={(saturation) => patchTargets({ effect: { saturation } })}
                      />
                      <RulerSlider
                        label={COPY.console.hsvVal}
                        valueText={eff.value.toFixed(2)}
                        min={0}
                        max={1}
                        step={0.01}
                        value={eff.value}
                        onChange={(value) => patchTargets({ effect: { value } })}
                      />
                    </div>
                  )}
                </div>

                {/* Placement & Cluster Controllers */}
                <div className="mk-section">
                  <div className="mk-section-title">
                    <span>{COPY.console.placementSection}</span>
                  </div>
                  <div className="mk-chip-row">
                    {COPY.console.mounts.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        className={`mk-btn sm ${primaryFixture?.mount === m.id ? 'active' : ''}`}
                        onClick={() =>
                          void dispatchOp('fixture.setPlacement', {
                            stageId: effectiveStageId,
                            ids: targetIds,
                            mount: m.id,
                            slot: primaryFixture?.slot ?? 'bottom',
                          })
                        }
                      >
                        {m.label}
                      </button>
                    ))}
                    {activeKind === 'line' &&
                      COPY.console.slots.map((sl) => (
                        <button
                          key={sl.id}
                          type="button"
                          className={`mk-btn sm ${primaryFixture?.slot === sl.id ? 'active' : ''}`}
                          onClick={() =>
                            void dispatchOp('fixture.setPlacement', {
                              stageId: effectiveStageId,
                              ids: targetIds,
                              mount: primaryFixture?.mount ?? 'floor',
                              slot: sl.id,
                            })
                          }
                        >
                          {sl.label}
                        </button>
                      ))}
                    {(activeKind === 'q7' || activeKind === 'line') && (
                      <button
                        type="button"
                        className={`mk-btn sm ${primaryFixture?.vertical ? 'active' : ''}`}
                        onClick={() =>
                          void dispatchOp('fixture.setVertical', {
                            stageId: effectiveStageId,
                            ids: targetIds,
                            vertical: !primaryFixture?.vertical,
                          })
                        }
                      >
                        {COPY.console.verticalMode}
                      </button>
                    )}
                  </div>

                  {effectiveStageId && ctrl && (
                    <RulerSlider
                      label={COPY.console.carouselTicks}
                      valueText={`${ctrl.carouselTicks} tick`}
                      min={1}
                      max={40}
                      step={1}
                      value={ctrl.carouselTicks}
                      onChange={(ticks) => patchCtrlSlider('carouselTicks', ticks)}
                      rightSlot={
                        <button
                          type="button"
                          className={`mk-btn sm ${ctrl.carouselEnabled ? 'active' : ''}`}
                          aria-pressed={ctrl.carouselEnabled}
                          onClick={() =>
                            void dispatchOp('controller.carousel', {
                              stageId: effectiveStageId,
                              kind: activeKind,
                              enabled: !ctrl.carouselEnabled,
                              ids: targetIds,
                            })
                          }
                        >
                          {COPY.console.carousel}
                        </button>
                      }
                    />
                  )}
                </div>
              </>
            )}
          </div>
        </div>
        </>
        )}
      </div>
    </div>
  )
})

const FixtureRow = memo(function FixtureRow({
  id,
  name,
  enabled,
  color,
  checked,
  onToggleCheck,
  onFocus,
}: {
  id: string
  name: string
  enabled: boolean
  color: number
  checked: boolean
  onToggleCheck: (id: string) => void
  onFocus: (id: string) => void
}) {
  const hex = `#${(color & 0xffffff).toString(16).padStart(6, '0')}`
  return (
    <div className={`mk-fixture-item ${checked ? 'selected' : ''}`}>
      <input
        type="checkbox"
        aria-label={name}
        checked={checked}
        onChange={() => onToggleCheck(id)}
      />
      <button
        type="button"
        className="mk-fixture-main"
        onClick={() => onFocus(id)}
      >
        <span className="mk-swatch-dot" style={{ background: enabled ? hex : 'var(--mk-key)' }} />
        <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {name}
        </span>
        <span className={`mk-fixture-state tabular ${enabled ? 'on' : ''}`}>
          {enabled ? 'ON' : 'OFF'}
        </span>
      </button>
    </div>
  )
})

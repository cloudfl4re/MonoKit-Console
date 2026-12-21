import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { CopyPlus, ExternalLink, Eye, EyeOff, LassoSelect, Layers, RotateCcw } from 'lucide-react'
import { COPY } from '../copy/strings'
import { liveFrameBus } from '../engine/liveFrameBus'
import {
  formatSceneOptionLabel,
  sceneMatchesStage,
} from '../engine/projectStage'
import {
  StageRenderer,
  type CameraPreset,
  type RenderMode,
  type SelectionOverlay,
  type TelemetryStats,
} from '../engine/stageRenderer'
import { ViewportSkeleton } from './TransitionLoader'
import {
  UNBOUND_PYRO_STAGE,
  type ConnectionStatus,
  type ExportedSceneSummary,
  type LightingState,
  type PyroPlacement,
  type SceneDocument,
  type Snapshot,
} from '../types/monokit'

interface ViewportPanelProps {
  active?: boolean
  useShowBus?: boolean
  onReady?: () => void
  sceneDoc: SceneDocument | null
  scenes: ExportedSceneSummary[]
  boundStageId?: string
  activeSceneName: string
  onSelectScene: (name: string) => void
  snapshot: Snapshot | null
  showOverrides?: Record<string, LightingState> | null
  optimisticOverrides?: Record<string, LightingState> | null
  selectedIds: string[]
  selectedPyroIds?: string[]
  pyroStageId?: string
  pyroLayout?: PyroPlacement[]
  onSelectPyro?: (id: string, additive: boolean) => void
  onSelectFixture: (id: string, additive: boolean) => void
  onSelectFixtures?: (ids: string[], additive: boolean) => void
  renderMode?: RenderMode
  onRenderModeChange?: (mode: RenderMode) => void
  status: ConnectionStatus | null
  standalone?: boolean
  onDetachPreview?: () => void
  cameraPresetSignal?: { preset: CameraPreset; seq: number }
  onCameraPreset?: (preset: CameraPreset) => void
}

const UNLOADED_DOC = Symbol('unloaded')

export const ViewportPanel = memo(function ViewportPanel({
  active = true,
  useShowBus = false,
  onReady,
  sceneDoc,
  scenes,
  boundStageId = '',
  activeSceneName,
  onSelectScene,
  snapshot,
  showOverrides = null,
  optimisticOverrides = null,
  selectedIds,
  selectedPyroIds,
  pyroStageId,
  pyroLayout,
  onSelectPyro,
  onSelectFixture,
  onSelectFixtures,
  renderMode = 'vanilla',
  status,
  standalone = false,
  onDetachPreview,
  cameraPresetSignal,
  onCameraPreset,
}: ViewportPanelProps) {
  const mountRef = useRef<HTMLDivElement | null>(null)
  const rendererRef = useRef<StageRenderer | null>(null)
  const onSelectFixtureRef = useRef(onSelectFixture)
  const onSelectPyroRef = useRef(onSelectPyro)
  onSelectPyroRef.current = onSelectPyro
  onSelectFixtureRef.current = onSelectFixture
  const onSelectFixturesRef = useRef(onSelectFixtures)
  onSelectFixturesRef.current = onSelectFixtures
  const onReadyRef = useRef(onReady)
  onReadyRef.current = onReady
  const loadedDocRef = useRef<SceneDocument | null | typeof UNLOADED_DOC>(UNLOADED_DOC)
  const loadGenRef = useRef(0)
  const disposedRef = useRef(false)
  const [sceneLoading, setSceneLoading] = useState(true)
  const [beamsVisible, setBeamsVisible] = useState(true)
  const [multiSelectMode, setMultiSelectMode] = useState(false)
  const [lassoMode, setLassoMode] = useState(false)
  const [selectionOverlay, setSelectionOverlay] = useState<SelectionOverlay | null>(null)
  const onlineStageById = useMemo(() => {
    const map = new Map<string, string>()
    for (const st of snapshot?.stages ?? []) {
      if (st.id && st.name) map.set(st.id, st.name)
    }
    return map
  }, [snapshot?.stages])
  const visibleScenes = useMemo(() => {
    if (!boundStageId) return scenes
    return scenes.filter((s) => sceneMatchesStage(s, boundStageId))
  }, [scenes, boundStageId])
  const noBoundStageScene = Boolean(boundStageId && visibleScenes.length === 0)
  const boundStageName = boundStageId ? onlineStageById.get(boundStageId) || '' : ''
  const [hasFixtures, setHasFixtures] = useState(false)
  const fpsRef = useRef<HTMLSpanElement | null>(null)
  const beamsRef = useRef<HTMLSpanElement | null>(null)
  const hasFixturesRef = useRef(false)
  const latestRef = useRef({
    active,
    useShowBus,
    sceneDoc,
    snapshot,
    showOverrides,
    optimisticOverrides,
    selectedIds,
    selectedPyroIds,
    pyroStageId,
    pyroLayout,
    renderMode,
    beamsVisible,
    multiSelectMode,
    lassoMode,
    serverTimeMs: status?.serverTimeMs,
  })
  latestRef.current = {
    active,
    useShowBus,
    sceneDoc,
    snapshot,
    showOverrides,
    optimisticOverrides,
    selectedIds,
    selectedPyroIds,
    pyroStageId,
    pyroLayout,
    renderMode,
    beamsVisible,
    multiSelectMode,
    lassoMode,
    serverTimeMs: status?.serverTimeMs,
  }

  const runLoad = async (renderer: StageRenderer, doc: SceneDocument | null) => {
    const gen = ++loadGenRef.current
    setSceneLoading(true)
    await new Promise<void>((r) => requestAnimationFrame(() => r()))
    if (disposedRef.current || gen !== loadGenRef.current) return
    try {
      loadedDocRef.current = doc
      await renderer.loadScene(doc)
    } catch {
      // Keep viewport interactive if scene asset loading fails
    }
    if (disposedRef.current || gen !== loadGenRef.current) return
    await new Promise<void>((r) => requestAnimationFrame(() => r()))
    if (disposedRef.current || gen !== loadGenRef.current) return
    setSceneLoading(false)
    onReadyRef.current?.()
  }

  useEffect(() => {
    const el = mountRef.current
    if (!el) return
    disposedRef.current = false
    const rafId = requestAnimationFrame(() => {
      if (disposedRef.current) return
      let renderer: StageRenderer
      try {
        renderer = new StageRenderer(el, {
          onSelectFixture: (id, additive) => onSelectFixtureRef.current(id, additive),
          onSelectPyro: (id, additive) => onSelectPyroRef.current?.(id, additive),
          onSelectFixtures: (ids, additive) => onSelectFixturesRef.current?.(ids, additive),
          onSelectionOverlay: (overlay) => setSelectionOverlay(overlay),
          onTelemetry: (s: TelemetryStats) => {
            if (fpsRef.current) fpsRef.current.textContent = `${s.fps} FPS`
            if (beamsRef.current) beamsRef.current.textContent = `${s.activeBeams} / ${s.fixtureCount} 光束`
            const nextHas = s.fixtureCount > 0
            if (nextHas !== hasFixturesRef.current) {
              hasFixturesRef.current = nextHas
              setHasFixtures(nextHas)
            }
          },
        })
      } catch {
        setSceneLoading(false)
        onReadyRef.current?.()
        return
      }
      rendererRef.current = renderer
      const cur = latestRef.current
      renderer.setRenderMode(cur.renderMode)
      renderer.setBeamsVisible(cur.beamsVisible)
      renderer.setMultiSelectMode(cur.multiSelectMode)
      renderer.setLassoMode(cur.lassoMode)
      renderer.setSelectedIds(cur.selectedIds)
      renderer.setSelectedPyroIds(cur.selectedPyroIds ?? [])
      if (cur.useShowBus) {
        const snapShow = liveFrameBus.getShowSnapshot()
        renderer.applyShowFrameEvent({
          reset: true,
          playing: snapShow.playing,
          timeMs: snapShow.timeMs,
          changes: snapShow.states,
          pyroActive: snapShow.pyroActive,
          pyroCues: snapShow.pyroCues,
        })
      } else {
        renderer.setShowOverrides(cur.showOverrides)
      }
      renderer.setOptimisticOverrides(cur.optimisticOverrides ?? null)
      if (cur.serverTimeMs) renderer.setServerTimeMs(cur.serverTimeMs)
      renderer.updateSnapshot(cur.snapshot, cur.pyroStageId, cur.pyroLayout)
      const udpSnap = liveFrameBus.getUdpSnapshot()
      if (udpSnap.map.size > 0 || udpSnap.serverTimeMs > 0) {
        renderer.seedUdpStates(udpSnap.map, udpSnap.serverTimeMs)
      }
      renderer.setPaused(!cur.active)
      if (cur.active) {
        void runLoad(renderer, cur.sceneDoc)
      }
    })
    return () => {
      disposedRef.current = true
      cancelAnimationFrame(rafId)
      loadGenRef.current++
      loadedDocRef.current = UNLOADED_DOC
      if (rendererRef.current) {
        rendererRef.current.dispose()
        rendererRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    const r = rendererRef.current
    if (!r) return
    r.setPaused(!active)
    if (!active) return
    if (loadedDocRef.current !== sceneDoc) {
      void runLoad(r, sceneDoc)
    }
  }, [active, sceneDoc])

  useEffect(() => {
    if (!active) return
    rendererRef.current?.updateSnapshot(snapshot, pyroStageId, pyroLayout)
  }, [active, snapshot, pyroStageId, pyroLayout])

  useEffect(() => {
    if (!active) return
    const udpSnap = liveFrameBus.getUdpSnapshot()
    if (udpSnap.map.size > 0 || udpSnap.serverTimeMs > 0) {
      rendererRef.current?.seedUdpStates(udpSnap.map, udpSnap.serverTimeMs)
    } else {
      rendererRef.current?.clearUdpStates()
    }
    return liveFrameBus.subscribeUdp((frame) => {
      rendererRef.current?.applyUdpFrame(frame)
    })
  }, [active])

  useEffect(() => {
    if (!active) return
    return liveFrameBus.subscribeLocalPyro((ids, mode, isActive, patch) => {
      rendererRef.current?.triggerLivePyro(ids, mode, isActive, patch)
    })
  }, [active])

  useEffect(() => {
    if (!active || !useShowBus) return
    const snapShow = liveFrameBus.getShowSnapshot()
    rendererRef.current?.applyShowFrameEvent({
      reset: true,
      playing: snapShow.playing,
      timeMs: snapShow.timeMs,
      changes: snapShow.states,
      pyroActive: snapShow.pyroActive,
      pyroCues: snapShow.pyroCues,
    })
    return liveFrameBus.subscribeShowFrame((ev) => {
      rendererRef.current?.applyShowFrameEvent(ev)
    })
  }, [active, useShowBus])

  useEffect(() => {
    if (!active || useShowBus) return
    rendererRef.current?.setShowOverrides(showOverrides)
  }, [active, useShowBus, showOverrides])

  useEffect(() => {
    if (!active) return
    rendererRef.current?.setOptimisticOverrides(optimisticOverrides)
  }, [active, optimisticOverrides])

  useEffect(() => {
    if (!active) return
    rendererRef.current?.setSelectedIds(selectedIds)
  }, [active, selectedIds])

  useEffect(() => {
    if (!active) return
    rendererRef.current?.setSelectedPyroIds(selectedPyroIds ?? [])
  }, [active, selectedPyroIds])

  useEffect(() => {
    rendererRef.current?.setRenderMode(renderMode)
  }, [renderMode])

  useEffect(() => {
    rendererRef.current?.setBeamsVisible(beamsVisible)
  }, [beamsVisible])

  useEffect(() => {
    rendererRef.current?.setMultiSelectMode(multiSelectMode)
  }, [multiSelectMode])

  useEffect(() => {
    rendererRef.current?.setLassoMode(lassoMode)
  }, [lassoMode])

  useEffect(() => {
    if (cameraPresetSignal) {
      rendererRef.current?.setCameraPreset(cameraPresetSignal.preset)
    }
  }, [cameraPresetSignal])

  const triggerPreset = (preset: CameraPreset) => {
    rendererRef.current?.setCameraPreset(preset)
    onCameraPreset?.(preset)
  }

  return (
    <div className="mk-viewport">
      <div ref={mountRef} style={{ width: '100%', height: '100%' }} />
      {selectionOverlay && (
        <svg className="mk-viewport-select-overlay" aria-hidden="true">
          {selectionOverlay.kind === 'box' ? (
            <rect
              className="mk-select-box"
              x={Math.min(selectionOverlay.x1, selectionOverlay.x2)}
              y={Math.min(selectionOverlay.y1, selectionOverlay.y2)}
              width={Math.abs(selectionOverlay.x2 - selectionOverlay.x1)}
              height={Math.abs(selectionOverlay.y2 - selectionOverlay.y1)}
            />
          ) : (
            selectionOverlay.points.length >= 2 && (() => {
              const pts = selectionOverlay.points.map((p) => `${p.x},${p.y}`).join(' ')
              const first = selectionOverlay.points[0]
              const last = selectionOverlay.points[selectionOverlay.points.length - 1]
              return (
                <>
                  <polygon className="mk-select-lasso-fill" points={pts} />
                  <polyline className="mk-select-lasso-path" points={pts} />
                  <line
                    className="mk-select-lasso-close"
                    x1={last.x}
                    y1={last.y}
                    x2={first.x}
                    y2={first.y}
                  />
                </>
              )
            })()
          )}
        </svg>
      )}
      <ViewportSkeleton
        visible={sceneLoading}
        label={activeSceneName ? `载入 ${activeSceneName}` : '准备舞台'}
      />

      <div className="mk-viewport-hud">
        <div className="mk-hud-group mk-hud-scene">
          {standalone && (
            <img src="/monoprism.png" alt="MonoPrism" className="mk-brand-logo sm" style={{ marginLeft: 2 }} />
          )}
          <Layers size={13} strokeWidth={1.5} style={{ marginLeft: 3, color: 'var(--text-secondary)', flexShrink: 0 }} />
          <select
            className="mk-select"
            aria-label={COPY.viewport.selectScene}
            disabled={noBoundStageScene}
            value={noBoundStageScene ? '' : activeSceneName}
            onChange={(e) => onSelectScene(e.target.value)}
          >
            {noBoundStageScene ? (
              <option value="">{COPY.viewport.noStageScene}</option>
            ) : (
              <>
                <option value="">{COPY.viewport.selectScene}</option>
                {visibleScenes.map((s) => (
                  <option key={s.name} value={s.name}>
                    {formatSceneOptionLabel(s, onlineStageById)}
                  </option>
                ))}
              </>
            )}
          </select>

          <button
            type="button"
            aria-pressed={beamsVisible}
            className={`mk-btn sm ${beamsVisible ? 'active' : ''}`}
            onClick={() => setBeamsVisible((v) => !v)}
          >
            {beamsVisible ? <Eye size={14} strokeWidth={1.5} /> : <EyeOff size={14} strokeWidth={1.5} />}
            {beamsVisible ? COPY.viewport.beamsOn : COPY.viewport.beamsOff}
          </button>
        </div>

        <div className="mk-hud-group">
          {COPY.viewport.cameras.map((cam) => (
            <button
              key={cam.id}
              type="button"
              className="mk-btn sm"
              onClick={() => triggerPreset(cam.id)}
            >
              {cam.id === 'reset' && <RotateCcw size={13} strokeWidth={1.5} />}
              {cam.label}
            </button>
          ))}
        </div>

        <div className="mk-hud-group mk-telemetry tabular">
          <span ref={fpsRef}>0 FPS</span>
          <span ref={beamsRef}>0 / 0 光束</span>
          <span>
            {status?.udpState === 'active'
              ? `UDP ${status.udpRttMs} ms`
              : status?.udpState === 'ws_fallback'
                ? 'WS 回退'
                : '离线'}
          </span>
          {!standalone && onDetachPreview && (
            <button type="button" className="mk-btn sm" onClick={onDetachPreview}>
              <ExternalLink size={13} strokeWidth={1.5} />
              {COPY.nav.detachPreview}
            </button>
          )}
        </div>
      </div>

      {noBoundStageScene && !sceneLoading && (
        <div className="mk-viewport-notice" role="status">
          <span className="mk-viewport-notice-title">
            {boundStageName ? `舞台「${boundStageName}」暂无导出的 3D 场馆` : COPY.viewport.noStageScene}
          </span>
          <span className="mk-viewport-notice-sub">{COPY.viewport.noStageSceneHint}</span>
        </div>
      )}

      <div className="mk-viewport-hud-bl">
        <div className="mk-hud-group">
          <button
            type="button"
            aria-pressed={multiSelectMode}
            className={`mk-btn sm ${multiSelectMode ? 'active' : ''}`}
            title={COPY.viewport.multiSelectHint}
            onClick={() => setMultiSelectMode((v) => !v)}
          >
            <CopyPlus size={13} strokeWidth={1.5} />
            {COPY.viewport.multiSelect}
          </button>
          <button
            type="button"
            aria-pressed={lassoMode}
            className={`mk-btn sm ${lassoMode ? 'active' : ''}`}
            title={COPY.viewport.lassoHint}
            onClick={() => setLassoMode((v) => !v)}
          >
            <LassoSelect size={13} strokeWidth={1.5} />
            {COPY.viewport.lassoSelect}
          </button>
        </div>
      </div>

      {!sceneLoading && !sceneDoc && !hasFixtures &&
        !(snapshot?.pyroDevices ?? pyroLayout)?.some((d) =>
          pyroStageId === UNBOUND_PYRO_STAGE
            ? !d.stageId
            : !pyroStageId || d.stageId === pyroStageId || !d.stageId,
        ) && (
        <div className="mk-viewport-empty">
          <Layers size={18} strokeWidth={1.5} />
          {COPY.viewport.noSceneLoaded}
        </div>
      )}
    </div>
  )
})

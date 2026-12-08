import { memo, useEffect, useMemo, useState } from 'react'
import { ChevronRight, Copy, Diamond, GripVertical, Plus, RotateCcw } from 'lucide-react'
import { COPY } from '../copy/strings'
import {
  summarizePatchLabel,
  type CuePatchKey,
  type ShowFixtureItem,
} from '../engine/showEvaluator'
import type { CuePatch, PlayerPos } from '../types/monokit'
import { ColorSquarePicker } from './ColorSquarePicker'

export interface ElementKeyframeControls {
  clipId: string
  activeKeys: Set<CuePatchKey>
  animatedKeys: Set<CuePatchKey>
  onToggleElementKeyframe: (keys: readonly CuePatchKey[]) => void
}

interface ShowStagingPanelProps {
  fixtures: ShowFixtureItem[]
  players: PlayerPos[]
  selectedIds: string[]
  onSelectedIdsChange: (ids: string[]) => void
  draft: CuePatch
  onDraftChange: (patch: Partial<CuePatch>) => void
  onResetDraft: () => void
  onPickFromLive: () => void
  draftDurationMs: number
  onDraftDurationChange: (ms: number) => void
  draftStaggerTicks: number
  onDraftStaggerChange: (ticks: number) => void
  draftLabel: string
  onDraftLabelChange: (s: string) => void
  onStartDragToTrack: (e: React.MouseEvent) => void
  onInsertAtPlayhead: () => void
  keyframeEdit?: {
    clipLabel: string
    offsetMs: number
    onExit: () => void
  } | null
  editingClip?: {
    id: string
    label: string
    targetKind?: string
  } | null
  elementKeyframes?: ElementKeyframeControls | null
}

type StagingSubTab = 'basic' | 'motion' | 'fx'

function supportsMotion(kind: string): boolean {
  return kind === 'profile' || kind === 'follow' || kind === 'laser'
}

export const ShowStagingPanel = memo(function ShowStagingPanel({
  fixtures,
  players,
  selectedIds,
  onSelectedIdsChange,
  draft,
  onDraftChange,
  onResetDraft,
  onPickFromLive,
  draftDurationMs,
  onDraftDurationChange,
  draftStaggerTicks,
  onDraftStaggerChange,
  draftLabel,
  onDraftLabelChange,
  onStartDragToTrack,
  onInsertAtPlayhead,
  keyframeEdit,
  editingClip,
  elementKeyframes,
}: ShowStagingPanelProps) {
  const [kindTab, setKindTab] = useState<string>('profile')
  const [subTab, setSubTab] = useState<StagingSubTab>('basic')
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({})

  useEffect(() => {
    if (editingClip?.id && editingClip.targetKind) {
      setKindTab(editingClip.targetKind)
    }
  }, [editingClip?.id])

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds])

  const fixtureKindById = useMemo(() => {
    const m = new Map<string, string>()
    for (const f of fixtures) m.set(f.id, f.kind)
    return m
  }, [fixtures])

  const hasMotion = useMemo(() => {
    if (selectedIds.length > 0) {
      return selectedIds.some((id) => {
        const k = fixtureKindById.get(id)
        return k ? supportsMotion(k) : false
      })
    }
    return supportsMotion(kindTab)
  }, [selectedIds, fixtureKindById, kindTab])

  useEffect(() => {
    if (!hasMotion && subTab === 'motion') {
      setSubTab('basic')
    }
  }, [hasMotion, subTab])

  const countsByKind = useMemo(() => {
    const counts: Record<string, { total: number; selected: number }> = {
      profile: { total: 0, selected: 0 },
      laser: { total: 0, selected: 0 },
      q7: { total: 0, selected: 0 },
      line: { total: 0, selected: 0 },
      follow: { total: 0, selected: 0 },
    }
    for (const f of fixtures) {
      if (counts[f.kind]) {
        counts[f.kind].total++
        if (selectedSet.has(f.id)) counts[f.kind].selected++
      }
    }
    return counts
  }, [fixtures, selectedSet])

  const kindFixtures = useMemo(
    () => fixtures.filter((f) => f.kind === kindTab),
    [fixtures, kindTab],
  )

  const grouped = useMemo(() => {
    const groupsMap = new Map<string, ShowFixtureItem[]>()
    const ungrouped: ShowFixtureItem[] = []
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
    return {
      groupNames: Array.from(groupsMap.keys()).sort(),
      groupsMap,
      ungrouped,
    }
  }, [kindFixtures])

  const toggleOne = (id: string) => {
    if (selectedSet.has(id)) {
      onSelectedIdsChange(selectedIds.filter((x) => x !== id))
    } else {
      onSelectedIdsChange([...selectedIds, id])
    }
  }

  const toggleAllKind = () => {
    const kindIds = kindFixtures.map((f) => f.id)
    const allIn = kindIds.length > 0 && kindIds.every((id) => selectedSet.has(id))
    if (allIn) {
      const rm = new Set(kindIds)
      onSelectedIdsChange(selectedIds.filter((id) => !rm.has(id)))
    } else {
      const next = new Set(selectedIds)
      for (const id of kindIds) next.add(id)
      onSelectedIdsChange(Array.from(next))
    }
  }

  const invertKind = () => {
    const next = new Set(selectedIds)
    for (const f of kindFixtures) {
      if (next.has(f.id)) next.delete(f.id)
      else next.add(f.id)
    }
    onSelectedIdsChange(Array.from(next))
  }

  const brightnessMode = draft.strobe
    ? 'STROBE'
    : draft.breathe
      ? 'BREATHE'
      : draft.flow
        ? 'FLOW'
        : 'STEADY'

  const summary = summarizePatchLabel(draft, selectedIds.length, hasMotion)
  const hexColor = `#${((draft.color ?? 0xe59a3c) & 0xffffff).toString(16).padStart(6, '0')}`
  const isLaserActive =
    kindTab === 'laser' ||
    selectedIds.some((id) => fixtureKindById.get(id) === 'laser')
  const cardSwatchStyle =
    draft.colorMode === 'HSV_GRADIENT'
      ? { background: 'linear-gradient(135deg, #ff4e50, #f9d423, #22d3ee, #a855f7)' }
      : { background: draft.enabled === false ? '#2c303a' : hexColor }

  const renderKfBtn = (keys: readonly CuePatchKey[], label: string) => {
    const enabled = !!elementKeyframes
    const isActive = enabled && keys.some((k) => elementKeyframes.activeKeys.has(k))
    const isAnimated = enabled && !isActive && keys.some((k) => elementKeyframes.animatedKeys.has(k))
    const title = !enabled
      ? '先选中切片'
      : isActive
        ? `移除「${label}」关键帧`
        : `添加「${label}」关键帧`
    return (
      <button
        type="button"
        className={`mk-kf-prop-btn ${isActive ? 'is-active' : isAnimated ? 'is-animated' : ''}`}
        disabled={!enabled}
        title={title}
        aria-label={title}
        aria-pressed={isActive}
        onClick={(e) => {
          e.stopPropagation()
          elementKeyframes?.onToggleElementKeyframe(keys)
        }}
      >
        <Diamond size={10} strokeWidth={2} fill={isActive ? 'currentColor' : 'none'} />
      </button>
    )
  }

  return (
    <div className="mk-show-staging">
      {/* Left: Fixture Picker */}
      <div className="mk-staging-selector">
        <div className="mk-bar" style={{ padding: '5px 8px', gap: 4 }}>
          {COPY.console.kinds.map((k) => {
            const c = countsByKind[k.id] ?? { total: 0, selected: 0 }
            return (
              <button
                key={k.id}
                type="button"
                className={`mk-btn sm ${kindTab === k.id ? 'active' : ''}`}
                style={{ padding: '0 6px', fontSize: 11 }}
                onClick={() => setKindTab(k.id)}
              >
                <span>{k.label}</span>
                <span className="tabular" style={{ opacity: 0.72 }}>
                  {c.selected > 0 ? `${c.selected}/${c.total}` : c.total}
                </span>
              </button>
            )
          })}
        </div>

        <div className="mk-bar" style={{ padding: '4px 8px', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', gap: 4 }}>
            <button type="button" className="mk-btn sm" onClick={toggleAllKind}>
              全选本类
            </button>
            <button type="button" className="mk-btn sm" onClick={invertKind}>
              反选
            </button>
            <button
              type="button"
              className="mk-btn sm"
              disabled={selectedIds.length === 0}
              onClick={() => onSelectedIdsChange([])}
            >
              清空
            </button>
          </div>
          <span className="tabular" style={{ fontSize: 11, color: 'var(--accent)' }}>
            已选 {selectedIds.length} 盏
          </span>
        </div>

        <div className="mk-sidebar-scroll" style={{ padding: 5 }}>
          {fixtures.length === 0 && (
            <div style={{ padding: 10, fontSize: 11.5, color: 'var(--text-muted)' }}>
              暂无灯具
            </div>
          )}

          {grouped.groupNames.map((gName) => {
            const members = grouped.groupsMap.get(gName) ?? []
            const collapsed = !!collapsedGroups[gName]
            const selectedCount = members.filter((f) => selectedSet.has(f.id)).length
            const allGrp = members.length > 0 && selectedCount === members.length
            const someGrp = selectedCount > 0 && selectedCount < members.length
            const toggleGroup = () => {
              const next = new Set(selectedIds)
              if (allGrp) members.forEach((m) => next.delete(m.id))
              else members.forEach((m) => next.add(m.id))
              onSelectedIdsChange(Array.from(next))
            }
            return (
              <div key={gName} className="mk-group-block">
                <div className={`mk-group-header ${allGrp ? 'all-selected' : ''}`}>
                  <input
                    ref={(el) => {
                      if (el) el.indeterminate = someGrp
                    }}
                    type="checkbox"
                    checked={allGrp}
                    onChange={toggleGroup}
                  />
                  <button
                    type="button"
                    className="mk-group-toggle"
                    aria-label={collapsed ? '展开分组' : '收起分组'}
                    onClick={() =>
                      setCollapsedGroups((p) => ({ ...p, [gName]: !p[gName] }))
                    }
                  >
                    <ChevronRight size={13} strokeWidth={1.75} className={`mk-chevron ${collapsed ? '' : 'open'}`} />
                  </button>
                  <button
                    type="button"
                    className="mk-group-label"
                    onClick={toggleGroup}
                  >
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {gName}
                    </span>
                    <span className="mk-group-count tabular">{members.length}</span>
                  </button>
                </div>
                <div className={`mk-accordion ${collapsed ? 'collapsed' : ''}`}>
                  <div className="mk-accordion-inner">
                    {members.map((f) => (
                      <label
                        key={f.id}
                        className={`mk-fixture-item ${selectedSet.has(f.id) ? 'selected' : ''}`}
                        style={{ padding: '4px 6px', fontSize: 11.5 }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                          <input
                            type="checkbox"
                            checked={selectedSet.has(f.id)}
                            onChange={() => toggleOne(f.id)}
                          />
                          <span
                            style={{
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {f.name}
                          </span>
                        </div>
                        <span className="tabular" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                          {f.x}, {f.y}, {f.z}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              </div>
            )
          })}

          {grouped.ungrouped.map((f) => (
            <label
              key={f.id}
              className={`mk-fixture-item ${selectedSet.has(f.id) ? 'selected' : ''}`}
              style={{ padding: '4px 6px', fontSize: 11.5 }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                <input
                  type="checkbox"
                  checked={selectedSet.has(f.id)}
                  onChange={() => toggleOne(f.id)}
                />
                <span
                  style={{
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {f.name}
                </span>
              </div>
              <span className="tabular" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                {f.x},{f.y},{f.z}
              </span>
            </label>
          ))}
        </div>
      </div>

      {/* Right: Staging State Editor + Drag Card */}
      <div className="mk-staging-editor">
        <div className="mk-bar" style={{ padding: '5px 10px', justifyContent: 'space-between' }}>
          <div className="mk-segmented">
            <button
              type="button"
              className={`mk-btn sm ${subTab === 'basic' ? 'active' : ''}`}
              onClick={() => setSubTab('basic')}
            >
              基础 / 颜色
            </button>
            {hasMotion && (
              <button
                type="button"
                className={`mk-btn sm ${subTab === 'motion' ? 'active' : ''}`}
                onClick={() => setSubTab('motion')}
              >
                运动 / 光束
              </button>
            )}
            <button
              type="button"
              className={`mk-btn sm ${subTab === 'fx' ? 'active' : ''}`}
              onClick={() => setSubTab('fx')}
            >
              亮度 / 流动
            </button>
          </div>
          <div style={{ display: 'flex', gap: 4 }}>
            <button
              type="button"
              className="mk-btn sm"
              onClick={onPickFromLive}
            >
              <Copy size={12} strokeWidth={1.5} />
              吸取实机
            </button>
            <button type="button" className="mk-btn sm" onClick={onResetDraft}>
              <RotateCcw size={12} strokeWidth={1.5} />
              重置
            </button>
          </div>
        </div>

        <div className="mk-stagger-strip">
          <span className="mk-stagger-label">{COPY.console.groupDelay}</span>
          <input
            className="mk-range"
            type="range"
            min={0}
            max={40}
            step={1}
            value={draftStaggerTicks}
            onChange={(e) => onDraftStaggerChange(Number(e.target.value))}
            style={{ flex: 1 }}
          />
          <span className="tabular mk-stagger-val">{draftStaggerTicks} tick</span>
        </div>

        {keyframeEdit && (
          <div className="mk-kf-banner">
            <span className="mk-kf-dot" />
            <span className="tabular" style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              关键帧编辑 · {keyframeEdit.clipLabel} · +{keyframeEdit.offsetMs}ms
            </span>
            <button type="button" className="mk-btn sm" onClick={keyframeEdit.onExit}>
              完成
            </button>
          </div>
        )}

        {!keyframeEdit && editingClip && (
          <div className="mk-clip-edit-banner">
            <span className="mk-clip-dot" />
            <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              编辑切片 · {editingClip.label}
            </span>
          </div>
        )}

        <div className="mk-deck-scroll" style={{ padding: 10, gap: 8, flex: 1 }}>
          {subTab === 'basic' && (
            <>
              <div className="mk-card" style={{ padding: 8, gap: 8 }}>
                <div className="mk-card-head">
                  <span>开关</span>
                  <div className="mk-card-head-actions">
                    <div className="mk-chip-row">
                      <button
                        type="button"
                        className={`mk-btn sm ${draft.enabled !== false ? 'primary' : ''}`}
                        onClick={() => onDraftChange({ enabled: true })}
                      >
                        {COPY.console.switchOn}
                      </button>
                      <button
                        type="button"
                        className={`mk-btn sm ${draft.enabled === false ? 'active' : ''}`}
                        onClick={() => onDraftChange({ enabled: false })}
                      >
                        {COPY.console.switchOff}
                      </button>
                    </div>
                    {renderKfBtn(['enabled'], '开关')}
                  </div>
                </div>
                <div className="mk-slider-row">
                  <div className="mk-slider-label">
                    <span>{COPY.console.intensity}</span>
                    <div className="mk-slider-label-right">
                      <span className="tabular">{Math.round((draft.intensity ?? 1) * 100)}%</span>
                      {renderKfBtn(['intensity'], COPY.console.intensity)}
                    </div>
                  </div>
                  <input
                    className="mk-range"
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={draft.intensity ?? 1}
                    onChange={(e) => onDraftChange({ intensity: Number(e.target.value) })}
                  />
                </div>
              </div>

              {isLaserActive && (
                <div className="mk-card" style={{ padding: 8, gap: 6 }}>
                  <div className="mk-card-head">
                    <span>{COPY.console.laserSection}</span>
                    <div className="mk-card-head-actions">
                      <div className="mk-chip-row">
                        <button
                          type="button"
                          className={`mk-btn sm ${!draft.laserSheet ? 'active' : ''}`}
                          onClick={() => onDraftChange({ laserSheet: false })}
                        >
                          {COPY.console.laserSeparate}
                        </button>
                        <button
                          type="button"
                          className={`mk-btn sm ${draft.laserSheet ? 'active' : ''}`}
                          onClick={() => onDraftChange({ laserSheet: true })}
                        >
                          {COPY.console.laserSheet}
                        </button>
                      </div>
                      {renderKfBtn(['laserSheet'], '激光模式')}
                    </div>
                  </div>
                </div>
              )}

              <div className="mk-card" style={{ padding: 8, gap: 8 }}>
                <div className="mk-card-head">
                  <span>颜色模式</span>
                  <div className="mk-card-head-actions">
                    <div className="mk-chip-row">
                      {COPY.console.colorModes.map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          className={`mk-btn sm ${(draft.colorMode ?? 'MANUAL') === m.id ? 'active' : ''}`}
                          onClick={() => onDraftChange({ colorMode: m.id })}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>
                    {renderKfBtn(['colorMode'], '颜色模式')}
                  </div>
                </div>
                <div className="mk-slider-label">
                  <span>{COPY.console.colorSection}</span>
                  <div className="mk-slider-label-right">
                    <span className="tabular">{hexColor.toUpperCase()}</span>
                    {renderKfBtn(['color'], COPY.console.colorSection)}
                  </div>
                </div>
                <ColorSquarePicker
                  compact
                  color={draft.color ?? 0xe59a3c}
                  onChange={(rgb) => onDraftChange({ color: rgb })}
                />
                {draft.colorMode === 'HSV_GRADIENT' && (
                  <div className="mk-field-grid">
                    <div className="mk-slider-row">
                      <div className="mk-slider-label">
                        <span>{COPY.console.hsvSpeed}</span>
                        <div className="mk-slider-label-right">
                          <span className="tabular">{(draft.hsvSpeed ?? 3).toFixed(1)}</span>
                          {renderKfBtn(['hsvSpeed'], COPY.console.hsvSpeed)}
                        </div>
                      </div>
                      <input
                        className="mk-range"
                        type="range"
                        min={0}
                        max={24}
                        step={0.5}
                        value={draft.hsvSpeed ?? 3}
                        onChange={(e) => onDraftChange({ hsvSpeed: Number(e.target.value) })}
                      />
                    </div>
                    <div className="mk-slider-row">
                      <div className="mk-slider-label">
                        <span>{COPY.console.hsvPhase}</span>
                        <div className="mk-slider-label-right">
                          <span className="tabular">{(draft.phase ?? 0).toFixed(0)}°</span>
                          {renderKfBtn(['phase'], COPY.console.hsvPhase)}
                        </div>
                      </div>
                      <input
                        className="mk-range"
                        type="range"
                        min={0}
                        max={360}
                        step={5}
                        value={draft.phase ?? 0}
                        onChange={(e) => onDraftChange({ phase: Number(e.target.value) })}
                      />
                    </div>
                    <div className="mk-slider-row">
                      <div className="mk-slider-label">
                        <span>{COPY.console.hsvSat}</span>
                        <div className="mk-slider-label-right">
                          <span className="tabular">{(draft.saturation ?? 1).toFixed(2)}</span>
                          {renderKfBtn(['saturation'], COPY.console.hsvSat)}
                        </div>
                      </div>
                      <input
                        className="mk-range"
                        type="range"
                        min={0}
                        max={1}
                        step={0.01}
                        value={draft.saturation ?? 1}
                        onChange={(e) => onDraftChange({ saturation: Number(e.target.value) })}
                      />
                    </div>
                    <div className="mk-slider-row">
                      <div className="mk-slider-label">
                        <span>{COPY.console.hsvVal}</span>
                        <div className="mk-slider-label-right">
                          <span className="tabular">{(draft.value ?? 1).toFixed(2)}</span>
                          {renderKfBtn(['value'], COPY.console.hsvVal)}
                        </div>
                      </div>
                      <input
                        className="mk-range"
                        type="range"
                        min={0}
                        max={1}
                        step={0.01}
                        value={draft.value ?? 1}
                        onChange={(e) => onDraftChange({ value: Number(e.target.value) })}
                      />
                    </div>
                  </div>
                )}
              </div>
            </>
          )}

          {hasMotion && subTab === 'motion' && (
            <>
              <div className="mk-card" style={{ padding: 8, gap: 8 }}>
                <div className="mk-card-head">
                  <span>{COPY.console.motionSection}</span>
                  <div className="mk-card-head-actions">
                    <div className="mk-chip-row">
                      {COPY.console.movements.map((mv) => (
                        <button
                          key={mv.id}
                          type="button"
                          className={`mk-btn sm ${(draft.movement ?? 'STATIC') === mv.id ? 'active' : ''}`}
                          onClick={() => onDraftChange({ movement: mv.id })}
                        >
                          {mv.label}
                        </button>
                      ))}
                    </div>
                    {renderKfBtn(['movement'], COPY.console.motionSection)}
                  </div>
                </div>
                <div className="mk-field-grid">
                  <div className="mk-slider-row">
                    <div className="mk-slider-label">
                      <span>{COPY.console.pan}</span>
                      <div className="mk-slider-label-right">
                        <span className="tabular">{(draft.pan ?? 0).toFixed(0)}°</span>
                        {renderKfBtn(['pan'], COPY.console.pan)}
                      </div>
                    </div>
                    <input
                      className="mk-range"
                      type="range"
                      min={-180}
                      max={180}
                      step={1}
                      value={draft.pan ?? 0}
                      onChange={(e) => onDraftChange({ pan: Number(e.target.value) })}
                    />
                  </div>
                  <div className="mk-slider-row">
                    <div className="mk-slider-label">
                      <span>{COPY.console.tilt}</span>
                      <div className="mk-slider-label-right">
                        <span className="tabular">{(draft.tilt ?? 0).toFixed(0)}°</span>
                        {renderKfBtn(['tilt'], COPY.console.tilt)}
                      </div>
                    </div>
                    <input
                      className="mk-range"
                      type="range"
                      min={-90}
                      max={90}
                      step={1}
                      value={draft.tilt ?? 0}
                      onChange={(e) => onDraftChange({ tilt: Number(e.target.value) })}
                    />
                  </div>
                  {(draft.movement ?? 'STATIC') !== 'STATIC' && (
                    <div className="mk-slider-row">
                      <div className="mk-slider-label">
                        <span>{COPY.console.amplitude}</span>
                        <div className="mk-slider-label-right">
                          <span className="tabular">{(draft.amplitude ?? 35).toFixed(0)}°</span>
                          {renderKfBtn(['amplitude'], COPY.console.amplitude)}
                        </div>
                      </div>
                      <input
                        className="mk-range"
                        type="range"
                        min={0}
                        max={90}
                        step={1}
                        value={draft.amplitude ?? 35}
                        onChange={(e) => onDraftChange({ amplitude: Number(e.target.value) })}
                      />
                    </div>
                  )}
                  {(draft.movement === 'SWING_YAW' || draft.movement === 'SWING_PITCH') && (
                    <div className="mk-slider-row">
                      <div className="mk-slider-label">
                        <span>{COPY.console.freq}</span>
                        <div className="mk-slider-label-right">
                          <span className="tabular">{(draft.freq ?? 0.15).toFixed(2)}</span>
                          {renderKfBtn(['freq'], COPY.console.freq)}
                        </div>
                      </div>
                      <input
                        className="mk-range"
                        type="range"
                        min={0.01}
                        max={1}
                        step={0.01}
                        value={draft.freq ?? 0.15}
                        onChange={(e) => onDraftChange({ freq: Number(e.target.value) })}
                      />
                    </div>
                  )}
                  {draft.movement === 'ROTATE' && (
                    <div className="mk-slider-row">
                      <div className="mk-slider-label">
                        <span>{COPY.console.rotateSpeed}</span>
                        <div className="mk-slider-label-right">
                          <span className="tabular">{(draft.rotateSpeed ?? 4).toFixed(1)}</span>
                          {renderKfBtn(['rotateSpeed'], COPY.console.rotateSpeed)}
                        </div>
                      </div>
                      <input
                        className="mk-range"
                        type="range"
                        min={-30}
                        max={30}
                        step={0.5}
                        value={draft.rotateSpeed ?? 4}
                        onChange={(e) => onDraftChange({ rotateSpeed: Number(e.target.value) })}
                      />
                    </div>
                  )}
                  <div className="mk-slider-row">
                    <div className="mk-slider-label">
                      <span>{COPY.console.beamLength}</span>
                      <div className="mk-slider-label-right">
                        <span className="tabular">{(draft.length ?? 28).toFixed(0)} 格</span>
                        {renderKfBtn(['length'], COPY.console.beamLength)}
                      </div>
                    </div>
                    <input
                      className="mk-range"
                      type="range"
                      min={1}
                      max={64}
                      step={1}
                      value={draft.length ?? 28}
                      onChange={(e) => onDraftChange({ length: Number(e.target.value) })}
                    />
                  </div>
                  <div className="mk-slider-row">
                    <div className="mk-slider-label">
                      <span>{COPY.console.beamAngle}</span>
                      <div className="mk-slider-label-right">
                        <span className="tabular">{(draft.angle ?? 16).toFixed(0)}°</span>
                        {renderKfBtn(['angle'], COPY.console.beamAngle)}
                      </div>
                    </div>
                    <input
                      className="mk-range"
                      type="range"
                      min={1}
                      max={60}
                      step={1}
                      value={draft.angle ?? 16}
                      onChange={(e) => onDraftChange({ angle: Number(e.target.value) })}
                    />
                  </div>
                </div>
              </div>

              {isLaserActive && (
                <div className="mk-card" style={{ padding: 8, gap: 8 }}>
                  <div className="mk-card-head">
                    <span>{COPY.console.laserSection}</span>
                    <div className="mk-card-head-actions">
                      <div className="mk-chip-row">
                        <button
                          type="button"
                          className={`mk-btn sm ${!draft.laserSheet ? 'active' : ''}`}
                          onClick={() => onDraftChange({ laserSheet: false })}
                        >
                          {COPY.console.laserSeparate}
                        </button>
                        <button
                          type="button"
                          className={`mk-btn sm ${draft.laserSheet ? 'active' : ''}`}
                          onClick={() => onDraftChange({ laserSheet: true })}
                        >
                          {COPY.console.laserSheet}
                        </button>
                      </div>
                      {renderKfBtn(['laserSheet'], '激光模式')}
                    </div>
                  </div>
                  <div className="mk-field-grid">
                    <div className="mk-slider-row">
                      <div className="mk-slider-label">
                        <span>{COPY.console.beamCount}</span>
                        <div className="mk-slider-label-right">
                          <span className="tabular">{draft.beamCount ?? 7}</span>
                          {renderKfBtn(['beamCount'], COPY.console.beamCount)}
                        </div>
                      </div>
                      <input
                        className="mk-range"
                        type="range"
                        min={1}
                        max={32}
                        step={1}
                        value={draft.beamCount ?? 7}
                        onChange={(e) => onDraftChange({ beamCount: Number(e.target.value) })}
                      />
                    </div>
                    <div className="mk-slider-row">
                      <div className="mk-slider-label">
                        <span>{COPY.console.fanAngle}</span>
                        <div className="mk-slider-label-right">
                          <span className="tabular">{(draft.fanAngle ?? 60).toFixed(0)}°</span>
                          {renderKfBtn(['fanAngle'], COPY.console.fanAngle)}
                        </div>
                      </div>
                      <input
                        className="mk-range"
                        type="range"
                        min={0}
                        max={180}
                        step={1}
                        value={draft.fanAngle ?? 60}
                        onChange={(e) => onDraftChange({ fanAngle: Number(e.target.value) })}
                      />
                    </div>
                    <div className="mk-slider-row">
                      <div className="mk-slider-label">
                        <span>{COPY.console.fanRoll}</span>
                        <div className="mk-slider-label-right">
                          <span className="tabular">{(draft.fanRoll ?? 0).toFixed(0)}°</span>
                          {renderKfBtn(['fanRoll'], COPY.console.fanRoll)}
                        </div>
                      </div>
                      <input
                        className="mk-range"
                        type="range"
                        min={-180}
                        max={180}
                        step={1}
                        value={draft.fanRoll ?? 0}
                        onChange={(e) => onDraftChange({ fanRoll: Number(e.target.value) })}
                      />
                    </div>
                    <div className="mk-slider-row">
                      <div className="mk-slider-label">
                        <span>{COPY.console.thickness}</span>
                        <div className="mk-slider-label-right">
                          <span className="tabular">{(draft.thickness ?? 0.0625).toFixed(3)}</span>
                          {renderKfBtn(['thickness'], COPY.console.thickness)}
                        </div>
                      </div>
                      <input
                        className="mk-range"
                        type="range"
                        min={0.01}
                        max={0.5}
                        step={0.005}
                        value={draft.thickness ?? 0.0625}
                        onChange={(e) => onDraftChange({ thickness: Number(e.target.value) })}
                      />
                    </div>
                  </div>
                </div>
              )}

              {(kindTab === 'follow' || players.length > 0) && (
                <div className="mk-card" style={{ padding: 8, gap: 6 }}>
                  <div className="mk-card-head">
                    <span>{COPY.console.followSection}</span>
                    <div className="mk-card-head-actions">
                      <button
                        type="button"
                        className={`mk-btn sm ${!draft.followTarget ? 'active' : ''}`}
                        onClick={() => onDraftChange({ followTarget: '' })}
                      >
                        {COPY.console.followClear}
                      </button>
                      {renderKfBtn(['followTarget'], COPY.console.followSection)}
                    </div>
                  </div>
                  <div className="mk-chip-row">
                    {players.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        className={`mk-btn sm ${draft.followTarget === p.id ? 'active' : ''}`}
                        onClick={() => onDraftChange({ followTarget: p.id })}
                      >
                        {p.id}
                      </button>
                    ))}
                    {players.length === 0 && (
                      <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>暂无在线玩家</span>
                    )}
                  </div>
                </div>
              )}
            </>
          )}

          {subTab === 'fx' && (
            <div className="mk-card" style={{ padding: 8, gap: 8 }}>
              <div className="mk-card-head">
                <span>{COPY.console.brightnessModeSection}</span>
                <div className="mk-card-head-actions">
                  <div className="mk-chip-row">
                    {COPY.console.brightnessEffects.map((b) => (
                      <button
                        key={b.id}
                        type="button"
                        className={`mk-btn sm ${brightnessMode === b.id ? 'active' : ''}`}
                        onClick={() =>
                          onDraftChange({
                            strobe: b.id === 'STROBE',
                            breathe: b.id === 'BREATHE',
                            flow: b.id === 'FLOW',
                          })
                        }
                      >
                        {b.label}
                      </button>
                    ))}
                  </div>
                  {renderKfBtn(['strobe', 'breathe', 'flow'], COPY.console.brightnessModeSection)}
                </div>
              </div>

              {brightnessMode === 'BREATHE' && (
                <div className="mk-slider-row">
                  <div className="mk-slider-label">
                    <span>{COPY.console.breathePeriod}</span>
                    <div className="mk-slider-label-right">
                      <span className="tabular">{(draft.breathePeriod ?? 3).toFixed(1)} s</span>
                      {renderKfBtn(['breathePeriod'], COPY.console.breathePeriod)}
                    </div>
                  </div>
                  <input
                    className="mk-range"
                    type="range"
                    min={0.5}
                    max={15}
                    step={0.5}
                    value={draft.breathePeriod ?? 3}
                    onChange={(e) => onDraftChange({ breathePeriod: Number(e.target.value) })}
                  />
                </div>
              )}

              {brightnessMode === 'STROBE' && (
                <div className="mk-slider-row">
                  <div className="mk-slider-label">
                    <span>{COPY.console.strobeTicks}</span>
                    <div className="mk-slider-label-right">
                      <span className="tabular">{draft.strobeTicks ?? 4} tick</span>
                      {renderKfBtn(['strobeTicks'], COPY.console.strobeTicks)}
                    </div>
                  </div>
                  <input
                    className="mk-range"
                    type="range"
                    min={1}
                    max={40}
                    step={1}
                    value={draft.strobeTicks ?? 4}
                    onChange={(e) => onDraftChange({ strobeTicks: Number(e.target.value) })}
                  />
                </div>
              )}

              {brightnessMode === 'FLOW' && (
                <>
                  <div className="mk-chip-row" style={{ alignItems: 'center' }}>
                    <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                      {COPY.console.flowDirLabel}
                    </span>
                    {COPY.console.flowDirs.map((d) => (
                      <button
                        key={d.id}
                        type="button"
                        className={`mk-btn sm ${(draft.flowDirection ?? 'FORWARD') === d.id ? 'active' : ''}`}
                        onClick={() => onDraftChange({ flowDirection: d.id })}
                      >
                        {d.label}
                      </button>
                    ))}
                    {renderKfBtn(['flowDirection'], '流动方向')}
                  </div>
                  <div className="mk-field-grid">
                    <div className="mk-slider-row">
                      <div className="mk-slider-label">
                        <span>{COPY.console.flowSpeed}</span>
                        <div className="mk-slider-label-right">
                          <span className="tabular">{(draft.flowSpeed ?? 6).toFixed(1)}</span>
                          {renderKfBtn(['flowSpeed'], COPY.console.flowSpeed)}
                        </div>
                      </div>
                      <input
                        className="mk-range"
                        type="range"
                        min={0.5}
                        max={20}
                        step={0.5}
                        value={draft.flowSpeed ?? 6}
                        onChange={(e) => onDraftChange({ flowSpeed: Number(e.target.value) })}
                      />
                    </div>
                    <div className="mk-slider-row">
                      <div className="mk-slider-label">
                        <span>{COPY.console.flowWidth}</span>
                        <div className="mk-slider-label-right">
                          <span className="tabular">{(draft.flowWidth ?? 3).toFixed(1)}</span>
                          {renderKfBtn(['flowWidth'], COPY.console.flowWidth)}
                        </div>
                      </div>
                      <input
                        className="mk-range"
                        type="range"
                        min={1}
                        max={12}
                        step={0.25}
                        value={draft.flowWidth ?? 3}
                        onChange={(e) => onDraftChange({ flowWidth: Number(e.target.value) })}
                      />
                    </div>
                    <div className="mk-slider-row">
                      <div className="mk-slider-label">
                        <span>{COPY.console.flowGap}</span>
                        <div className="mk-slider-label-right">
                          <span className="tabular">{(draft.flowGap ?? 2).toFixed(1)}</span>
                          {renderKfBtn(['flowGap'], COPY.console.flowGap)}
                        </div>
                      </div>
                      <input
                        className="mk-range"
                        type="range"
                        min={0.5}
                        max={12}
                        step={0.25}
                        value={draft.flowGap ?? 2}
                        onChange={(e) => onDraftChange({ flowGap: Number(e.target.value) })}
                      />
                    </div>
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        {/* Bottom Dock: Draggable Locked Snapshot Card */}
        <div className="mk-drag-dock">
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input
              className="mk-input"
              placeholder={selectedIds.length > 0 ? summary : '切片名称（留空自动）'}
              value={draftLabel}
              onChange={(e) => onDraftLabelChange(e.target.value)}
              style={{ flex: 1, height: 26, fontSize: 11.5 }}
            />
            <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>时长（秒）</span>
            <input
              className="mk-input tabular"
              type="number"
              min={0.01}
              max={120}
              step={0.05}
              value={Number((draftDurationMs / 1000).toFixed(2))}
              onChange={(e) => {
                const v = parseFloat(e.target.value)
                if (Number.isFinite(v)) {
                  onDraftDurationChange(Math.max(10, Math.round(v * 1000)))
                }
              }}
              style={{ width: 64, height: 26, fontSize: 11.5 }}
            />
          </div>

          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <div
              className={`mk-drag-card ${selectedIds.length === 0 ? 'disabled' : ''}`}
              onMouseDown={(e) => {
                if (e.button === 0) onStartDragToTrack(e)
              }}
            >
              <GripVertical size={14} strokeWidth={1.5} style={{ color: 'var(--accent)', flexShrink: 0 }} />
              <span className="mk-swatch-dot" style={cardSwatchStyle} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                {selectedIds.length === 0 ? '拖入轨道' : `拖进轨道 · ${draftLabel.trim() || summary}`}
              </span>
            </div>

            <button
              type="button"
              className="mk-btn sm primary"
              disabled={selectedIds.length === 0}
              onClick={onInsertAtPlayhead}
            >
              <Plus size={13} strokeWidth={1.5} />
              放入播放头
            </button>
          </div>
        </div>
      </div>
    </div>
  )
})

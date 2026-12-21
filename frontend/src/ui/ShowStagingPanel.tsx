import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, Copy, Diamond, GripVertical, Plus, RotateCcw } from 'lucide-react'
import { COPY } from '../copy/strings'
import {
  supportsMotion,
  summarizePatchLabel,
  type CuePatchKey,
  type ShowFixtureItem,
} from '../engine/showEvaluator'
import type { CuePatch, PlayerPos } from '../types/monokit'
import { ColorSquarePicker } from './ColorSquarePicker'
import { RulerSlider } from './RulerSlider'
import { PyroStagingPanel, type PyroStagingProps } from './PyroStagingPanel'
import { VirtualizedFixtureList } from './VirtualizedFixtureList'

type StagingSidebarItem =
  | {
      type: 'group'
      name: string
      members: ShowFixtureItem[]
      collapsed: boolean
      allGrp: boolean
      someGrp: boolean
    }
  | {
      type: 'fixture'
      fixture: ShowFixtureItem
    }

const StagingFixtureRow = memo(function StagingFixtureRow({
  fixture,
  selected,
  onToggle,
}: {
  fixture: ShowFixtureItem
  selected: boolean
  onToggle: (id: string) => void
}) {
  return (
    <label className={`mk-fixture-item ${selected ? 'selected' : ''}`}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
        <input type="checkbox" checked={selected} onChange={() => onToggle(fixture.id)} />
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {fixture.name}
        </span>
      </div>
      <span className="tabular" style={{ fontSize: 11, color: 'var(--mk-secondary)', whiteSpace: 'nowrap' }}>
        {fixture.x}, {fixture.y}, {fixture.z}
      </span>
    </label>
  )
})

export interface ElementKeyframeControls {
  clipId: string
  activeKeys: Set<CuePatchKey>
  animatedKeys: Set<CuePatchKey>
  onToggleElementKeyframe: (keys: readonly CuePatchKey[]) => void
}

interface ShowStagingPanelProps {
  fixtures: ShowFixtureItem[]
  fixtureKinds?: Record<string, string>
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
  editingClip?: {
    id: string
    label: string
    targetKind?: string
  } | null
  elementKeyframes?: ElementKeyframeControls | null
}

type StagingSubTab = 'basic' | 'motion' | 'fx'

interface StagingDomainProps {
  pyro: PyroStagingProps
  pyroDomain: boolean
  onDomainChange: (isPyro: boolean) => void
}

export const ShowStagingPanel = memo(function ShowStagingPanel({
  pyro, pyroDomain, onDomainChange, ...lighting
}: ShowStagingPanelProps & StagingDomainProps) {
  return (
    <div className="mk-show-domain">
      <div className="mk-bar">
        <button type="button" className={`mk-btn sm ${!pyroDomain ? 'active' : ''}`}
          aria-pressed={!pyroDomain} onClick={() => onDomainChange(false)}>灯光设备</button>
        <button type="button" className={`mk-btn sm ${pyroDomain ? 'active' : ''}`}
          aria-pressed={pyroDomain} onClick={() => onDomainChange(true)}>
          {COPY.pyro.devices}
          <span className="tabular">{pyro.targets.length}</span>
        </button>
      </div>
      {pyroDomain ? <PyroStagingPanel {...pyro} /> : <LightingStagingPanel {...lighting} />}
    </div>
  )
})

const LightingStagingPanel = memo(function LightingStagingPanel({
  fixtures,
  fixtureKinds,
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
        const k = fixtureKindById.get(id) ?? fixtureKinds?.[id]
        return k ? supportsMotion(k) : true
      })
    }
    return supportsMotion(kindTab)
  }, [selectedIds, fixtureKindById, fixtureKinds, kindTab])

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

  const selectedIdsRef = useRef(selectedIds)
  selectedIdsRef.current = selectedIds
  const onSelectedIdsChangeRef = useRef(onSelectedIdsChange)
  onSelectedIdsChangeRef.current = onSelectedIdsChange

  const toggleOne = useCallback((id: string) => {
    const cur = selectedIdsRef.current
    if (cur.includes(id)) {
      onSelectedIdsChangeRef.current(cur.filter((x) => x !== id))
    } else {
      onSelectedIdsChangeRef.current([...cur, id])
    }
  }, [])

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
    selectedIds.some((id) => (fixtureKindById.get(id) ?? fixtureKinds?.[id]) === 'laser')
  const dragSwatchStyle =
    draft.colorMode === 'HSV_GRADIENT'
      ? { background: 'linear-gradient(135deg, #ff4e50, #f9d423, #22d3ee, #a855f7)' }
      : { background: draft.enabled === false ? 'var(--mk-key)' : hexColor }

  const sidebarItems = useMemo<StagingSidebarItem[]>(() => {
    const out: StagingSidebarItem[] = []
    for (let i = 0; i < grouped.groupNames.length; i++) {
      const gName = grouped.groupNames[i]
      const members = grouped.groupsMap.get(gName) ?? []
      const collapsed = !!collapsedGroups[gName]
      let selectedCount = 0
      for (let j = 0; j < members.length; j++) {
        if (selectedSet.has(members[j].id)) selectedCount++
      }
      const allGrp = members.length > 0 && selectedCount === members.length
      const someGrp = selectedCount > 0 && selectedCount < members.length
      out.push({ type: 'group', name: gName, members, collapsed, allGrp, someGrp })
      if (!collapsed) {
        for (let j = 0; j < members.length; j++) {
          out.push({ type: 'fixture', fixture: members[j] })
        }
      }
    }
    for (let i = 0; i < grouped.ungrouped.length; i++) {
      out.push({ type: 'fixture', fixture: grouped.ungrouped[i] })
    }
    return out
  }, [grouped, collapsedGroups, selectedSet])

  const renderSidebarItem = (item: StagingSidebarItem) => {
    if (item.type === 'group') {
      const { name: gName, members, collapsed, allGrp, someGrp } = item
      const toggleGroup = () => {
        const next = new Set(selectedIdsRef.current)
        if (allGrp) members.forEach((m) => next.delete(m.id))
        else members.forEach((m) => next.add(m.id))
        onSelectedIdsChangeRef.current(Array.from(next))
      }
      return (
        <div className={`mk-group-header ${allGrp ? 'all-selected' : ''}`}>
          <input
            ref={(el) => {
              if (el) el.indeterminate = someGrp
            }}
            type="checkbox"
            aria-label={gName}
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
      )
    }
    return (
      <StagingFixtureRow
        fixture={item.fixture}
        selected={selectedSet.has(item.fixture.id)}
        onToggle={toggleOne}
      />
    )
  }

  const renderKfBtn = (keys: readonly CuePatchKey[], label: string) => {
    if (!elementKeyframes) return null
    const isActive = keys.some((k) => elementKeyframes.activeKeys.has(k))
    const isAnimated = !isActive && keys.some((k) => elementKeyframes.animatedKeys.has(k))
    const title = isActive ? `删除「${label}」关键帧` : `添加「${label}」关键帧`
    return (
      <button
        type="button"
        className={`mk-kf-prop-btn ${isActive ? 'is-active' : isAnimated ? 'is-animated' : ''}`}
        title={title}
        aria-label={title}
        aria-pressed={isActive}
        onClick={(e) => {
          e.stopPropagation()
          elementKeyframes.onToggleElementKeyframe(keys)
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
          <span className="tabular" style={{ fontSize: 11.5, color: 'var(--mk-secondary)' }}>
            已选 {selectedIds.length} 盏
          </span>
        </div>

        <VirtualizedFixtureList
          className="mk-sidebar-scroll"
          items={sidebarItems}
          rowHeight={36}
          getKey={(item) => (item.type === 'group' ? `grp:${item.name}` : item.fixture.id)}
          emptyState={
            <div style={{ padding: 10, fontSize: 11.5, color: 'var(--text-muted)' }}>
              无灯具
            </div>
          }
          renderItem={renderSidebarItem}
        />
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
              disabled={selectedIds.length === 0}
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
          <RulerSlider
            compact
            title={COPY.console.groupDelay}
            min={0}
            max={40}
            step={1}
            value={draftStaggerTicks}
            onChange={onDraftStaggerChange}
          />
          <span className="tabular mk-stagger-val">{draftStaggerTicks} tick</span>
          {renderKfBtn(['staggerTicks'], COPY.console.groupDelay)}
        </div>

        {editingClip && (
          <div className="mk-clip-edit-banner">
            <span className="mk-clip-dot" />
            <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              编辑中 · {editingClip.label}
            </span>
          </div>
        )}

        <div className="mk-deck-scroll" style={{ flex: 1 }}>
          {subTab === 'basic' && (
            <>
              <div className="mk-section">
                <div className="mk-section-title">
                  <span>开关</span>
                  <div className="mk-section-actions">
                    <div className="mk-chip-row">
                      <button
                        type="button"
                        className={`mk-btn sm ${draft.enabled !== false ? 'active' : ''}`}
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
                <RulerSlider
                  label={COPY.console.intensity}
                  valueText={`${Math.round((draft.intensity ?? 1) * 100)}%`}
                  min={0}
                  max={1}
                  step={0.01}
                  value={draft.intensity ?? 1}
                  onChange={(intensity) => onDraftChange({ intensity })}
                  rightSlot={renderKfBtn(['intensity'], COPY.console.intensity)}
                />
              </div>

              {isLaserActive && (
                <div className="mk-section">
                  <div className="mk-section-title">
                    <span>{COPY.console.laserSection}</span>
                    <div className="mk-section-actions">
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

              <div className="mk-section">
                <div className="mk-section-title">
                  <span>颜色模式</span>
                  <div className="mk-section-actions">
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
                    <RulerSlider
                      label={COPY.console.hsvSpeed}
                      valueText={(draft.hsvSpeed ?? 3).toFixed(1)}
                      min={0}
                      max={24}
                      step={0.5}
                      value={draft.hsvSpeed ?? 3}
                      onChange={(hsvSpeed) => onDraftChange({ hsvSpeed })}
                      rightSlot={renderKfBtn(['hsvSpeed'], COPY.console.hsvSpeed)}
                    />
                    <RulerSlider
                      label={COPY.console.hsvPhase}
                      valueText={`${(draft.phase ?? 0).toFixed(0)}°`}
                      min={0}
                      max={360}
                      step={5}
                      value={draft.phase ?? 0}
                      onChange={(phase) => onDraftChange({ phase })}
                      rightSlot={renderKfBtn(['phase'], COPY.console.hsvPhase)}
                    />
                    <RulerSlider
                      label={COPY.console.hsvSat}
                      valueText={(draft.saturation ?? 1).toFixed(2)}
                      min={0}
                      max={1}
                      step={0.01}
                      value={draft.saturation ?? 1}
                      onChange={(saturation) => onDraftChange({ saturation })}
                      rightSlot={renderKfBtn(['saturation'], COPY.console.hsvSat)}
                    />
                    <RulerSlider
                      label={COPY.console.hsvVal}
                      valueText={(draft.value ?? 1).toFixed(2)}
                      min={0}
                      max={1}
                      step={0.01}
                      value={draft.value ?? 1}
                      onChange={(value) => onDraftChange({ value })}
                      rightSlot={renderKfBtn(['value'], COPY.console.hsvVal)}
                    />
                  </div>
                )}
              </div>
            </>
          )}

          {hasMotion && subTab === 'motion' && (
            <>
              <div className="mk-section">
                <div className="mk-section-title">
                  <span>{COPY.console.motionSection}</span>
                  <div className="mk-section-actions">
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
                  <RulerSlider
                    label={COPY.console.pan}
                    valueText={`${(draft.pan ?? 0).toFixed(0)}°`}
                    min={-180}
                    max={180}
                    step={1}
                    value={draft.pan ?? 0}
                    onChange={(pan) => onDraftChange({ pan })}
                    rightSlot={renderKfBtn(['pan'], COPY.console.pan)}
                  />
                  <RulerSlider
                    label={COPY.console.tilt}
                    valueText={`${(draft.tilt ?? 0).toFixed(0)}°`}
                    min={-90}
                    max={90}
                    step={1}
                    value={draft.tilt ?? 0}
                    onChange={(tilt) => onDraftChange({ tilt })}
                    rightSlot={renderKfBtn(['tilt'], COPY.console.tilt)}
                  />
                  {(draft.movement ?? 'STATIC') !== 'STATIC' && (
                    <RulerSlider
                      label={COPY.console.amplitude}
                      valueText={`${(draft.amplitude ?? 35).toFixed(0)}°`}
                      min={0}
                      max={90}
                      step={1}
                      value={draft.amplitude ?? 35}
                      onChange={(amplitude) => onDraftChange({ amplitude })}
                      rightSlot={renderKfBtn(['amplitude'], COPY.console.amplitude)}
                    />
                  )}
                  {(draft.movement === 'SWING_YAW' || draft.movement === 'SWING_PITCH') && (
                    <RulerSlider
                      label={COPY.console.freq}
                      valueText={(draft.freq ?? 0.15).toFixed(2)}
                      min={0.01}
                      max={1}
                      step={0.01}
                      value={draft.freq ?? 0.15}
                      onChange={(freq) => onDraftChange({ freq })}
                      rightSlot={renderKfBtn(['freq'], COPY.console.freq)}
                    />
                  )}
                  {draft.movement === 'ROTATE' && (
                    <RulerSlider
                      label={COPY.console.rotateSpeed}
                      valueText={(draft.rotateSpeed ?? 4).toFixed(1)}
                      min={-30}
                      max={30}
                      step={0.5}
                      value={draft.rotateSpeed ?? 4}
                      onChange={(rotateSpeed) => onDraftChange({ rotateSpeed })}
                      rightSlot={renderKfBtn(['rotateSpeed'], COPY.console.rotateSpeed)}
                    />
                  )}
                  <RulerSlider
                    label={COPY.console.beamLength}
                    valueText={`${(draft.length ?? 28).toFixed(0)} 格`}
                    min={1}
                    max={64}
                    step={1}
                    value={draft.length ?? 28}
                    onChange={(length) => onDraftChange({ length })}
                    rightSlot={renderKfBtn(['length'], COPY.console.beamLength)}
                  />
                  <RulerSlider
                    label={COPY.console.beamAngle}
                    valueText={`${(draft.angle ?? 16).toFixed(0)}°`}
                    min={1}
                    max={60}
                    step={1}
                    value={draft.angle ?? 16}
                    onChange={(angle) => onDraftChange({ angle })}
                    rightSlot={renderKfBtn(['angle'], COPY.console.beamAngle)}
                  />
                </div>
              </div>

              {isLaserActive && (
                <div className="mk-section">
                  <div className="mk-section-title">
                    <span>{COPY.console.laserSection}</span>
                    <div className="mk-section-actions">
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
                    <RulerSlider
                      label={COPY.console.beamCount}
                      valueText={draft.beamCount ?? 7}
                      min={1}
                      max={32}
                      step={1}
                      value={draft.beamCount ?? 7}
                      onChange={(beamCount) => onDraftChange({ beamCount })}
                      rightSlot={renderKfBtn(['beamCount'], COPY.console.beamCount)}
                    />
                    <RulerSlider
                      label={COPY.console.fanAngle}
                      valueText={`${(draft.fanAngle ?? 60).toFixed(0)}°`}
                      min={0}
                      max={180}
                      step={1}
                      value={draft.fanAngle ?? 60}
                      onChange={(fanAngle) => onDraftChange({ fanAngle })}
                      rightSlot={renderKfBtn(['fanAngle'], COPY.console.fanAngle)}
                    />
                    <RulerSlider
                      label={COPY.console.fanRoll}
                      valueText={`${(draft.fanRoll ?? 0).toFixed(0)}°`}
                      min={-180}
                      max={180}
                      step={1}
                      value={draft.fanRoll ?? 0}
                      onChange={(fanRoll) => onDraftChange({ fanRoll })}
                      rightSlot={renderKfBtn(['fanRoll'], COPY.console.fanRoll)}
                    />
                    <RulerSlider
                      label={COPY.console.thickness}
                      valueText={(draft.thickness ?? 0.0625).toFixed(3)}
                      min={0.01}
                      max={0.5}
                      step={0.005}
                      value={draft.thickness ?? 0.0625}
                      onChange={(thickness) => onDraftChange({ thickness })}
                      rightSlot={renderKfBtn(['thickness'], COPY.console.thickness)}
                    />
                  </div>
                </div>
              )}

              {(kindTab === 'follow' || players.length > 0) && (
                <div className="mk-section">
                  <div className="mk-section-title">
                    <span>{COPY.console.followSection}</span>
                    <div className="mk-section-actions">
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
                      <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>无在线玩家</span>
                    )}
                  </div>
                </div>
              )}
            </>
          )}

          {subTab === 'fx' && (
            <div className="mk-section">
              <div className="mk-section-title">
                <span>{COPY.console.brightnessModeSection}</span>
                <div className="mk-section-actions">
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
                <RulerSlider
                  label={COPY.console.breathePeriod}
                  valueText={`${(draft.breathePeriod ?? 3).toFixed(1)} s`}
                  min={0.5}
                  max={15}
                  step={0.5}
                  value={draft.breathePeriod ?? 3}
                  onChange={(breathePeriod) => onDraftChange({ breathePeriod })}
                  rightSlot={renderKfBtn(['breathePeriod'], COPY.console.breathePeriod)}
                />
              )}

              {brightnessMode === 'STROBE' && (
                <RulerSlider
                  label={COPY.console.strobeTicks}
                  valueText={`${draft.strobeTicks ?? 4} tick`}
                  min={1}
                  max={40}
                  step={1}
                  value={draft.strobeTicks ?? 4}
                  onChange={(strobeTicks) => onDraftChange({ strobeTicks })}
                  rightSlot={renderKfBtn(['strobeTicks'], COPY.console.strobeTicks)}
                />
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
                    <RulerSlider
                      label={COPY.console.flowSpeed}
                      valueText={`${(draft.flowSpeed ?? 6).toFixed(1)} 盏/秒`}
                      min={0.5}
                      max={20}
                      step={0.5}
                      value={draft.flowSpeed ?? 6}
                      onChange={(flowSpeed) => onDraftChange({ flowSpeed })}
                      rightSlot={renderKfBtn(['flowSpeed'], COPY.console.flowSpeed)}
                    />
                    <RulerSlider
                      label={COPY.console.flowWidth}
                      valueText={`${(draft.flowWidth ?? 3).toFixed(2)} 盏`}
                      min={1}
                      max={12}
                      step={0.25}
                      value={draft.flowWidth ?? 3}
                      onChange={(flowWidth) => onDraftChange({ flowWidth })}
                      rightSlot={renderKfBtn(['flowWidth'], COPY.console.flowWidth)}
                    />
                    <RulerSlider
                      label={COPY.console.flowGap}
                      valueText={`${(draft.flowGap ?? 2).toFixed(2)} 盏`}
                      min={0.5}
                      max={12}
                      step={0.25}
                      value={draft.flowGap ?? 2}
                      onChange={(flowGap) => onDraftChange({ flowGap })}
                      rightSlot={renderKfBtn(['flowGap'], COPY.console.flowGap)}
                    />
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
              placeholder={selectedIds.length > 0 ? summary : '切片名称'}
              aria-label="切片名称"
              value={draftLabel}
              onChange={(e) => onDraftLabelChange(e.target.value)}
              style={{ flex: 1, height: 26, fontSize: 11.5 }}
            />
            <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>时长（秒）</span>
            <input
              className="mk-input tabular"
              type="number"
              aria-label="时长（秒）"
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
              <GripVertical size={14} strokeWidth={1.5} style={{ color: 'var(--mk-secondary)', flexShrink: 0 }} />
              <span className="mk-swatch-dot" style={dragSwatchStyle} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                {selectedIds.length === 0 ? '先选灯具' : draftLabel.trim() || summary}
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

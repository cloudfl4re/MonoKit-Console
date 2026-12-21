import { useEffect, useMemo, useState } from 'react'
import { GripVertical, Plus } from 'lucide-react'
import { COPY } from '../copy/strings'
import { PYRO_KINDS, type PyroAction, type PyroDevice, type PyroKind, type PyroPatch } from '../types/monokit'
import { PyroParameters } from './PyroParameters'
import { RulerSlider } from './RulerSlider'
import './pyroTimeline.css'

export type PyroTarget = Pick<PyroDevice, 'id' | 'name' | 'kind' | 'groups'> &
  Partial<Pick<PyroDevice, 'settings'>> & { unbound?: boolean }

export interface PyroDraft {
  deviceKind: PyroKind
  targetIds: string[]
  pyroAction: PyroAction
  pyroPatch: PyroPatch
  durationMs: number
  staggerTicks: number
  label: string
}

export function createPyroDraft(deviceKind: PyroKind = 'flame_jet'): PyroDraft {
  return { deviceKind, targetIds: [], pyroAction: 'fire', pyroPatch: {}, durationMs: 2000, staggerTicks: 0, label: '' }
}

export interface PyroStagingProps {
  targets: PyroTarget[]
  draft: PyroDraft
  editing: boolean
  onChange: (changes: Partial<PyroDraft>) => void
  onNew: () => void
  onInsert: () => void
  onStartDrag: (e: React.MouseEvent) => void
}

export function PyroStagingPanel({
  targets, draft, editing, onChange, onNew, onInsert, onStartDrag,
}: PyroStagingProps) {
  const [tab, setTab] = useState(draft.deviceKind)
  useEffect(() => setTab(draft.deviceKind), [draft.deviceKind])
  const selected = new Set(draft.targetIds)
  const first = targets.find((d) => d.id === draft.targetIds[0])
  const { members, groups } = useMemo(() => {
    const members = targets.filter((d) => d.kind === tab)
    const groups = new Map<string, PyroTarget[]>()
    for (const d of members) {
      for (const name of d.groups?.length ? d.groups : ['未编组']) {
        if (!groups.has(name)) groups.set(name, [])
        groups.get(name)!.push(d)
      }
    }
    return { members, groups }
  }, [targets, tab])
  const replaceKind = draft.deviceKind !== tab
  const wouldClear = (items: PyroTarget[]) => editing && selected.size === items.length && items.every((d) => selected.has(d.id))
  const toggle = (items: PyroTarget[]) => {
    const next = new Set(replaceKind ? [] : draft.targetIds)
    const included = items.every((d) => next.has(d.id))
    for (const d of items) {
      if (included) next.delete(d.id)
      else next.add(d.id)
    }
    if (editing && !next.size) return
    onChange({
      targetIds: [...next],
      ...(replaceKind ? { deviceKind: tab, pyroPatch: {} } : {}),
    })
  }
  const { deviceKind, pyroAction, durationMs, staggerTicks, pyroPatch } = draft
  const kindName = COPY.pyro.kinds[deviceKind]
  const canInsert = selected.size > 0 && !replaceKind
  return (
    <div className="mk-show-staging mk-pyro-staging">
      <div className="mk-staging-selector">
        <div className="mk-pyro-tabs">
          {PYRO_KINDS.map((kind) => (
            <button
              type="button" key={kind} className={`mk-btn sm ${tab === kind ? 'active' : ''}`}
              aria-pressed={tab === kind}
              onClick={() => {
                setTab(kind)
                if (!editing && kind !== deviceKind) onChange({ deviceKind: kind, targetIds: [], pyroPatch: {} })
              }}
            >
              {COPY.pyro.tabs[kind]}
              <span className="tabular">{targets.filter((d) => d.kind === kind).length}</span>
            </button>
          ))}
        </div>
        <div className="mk-bar">
          <button type="button" className="mk-btn sm" disabled={!members.length || wouldClear(members)} onClick={() => toggle(members)}>
            {members.length && members.every((d) => selected.has(d.id)) ? '取消全选' : '全选本类'}
          </button>
          <span className="tabular">已选 {selected.size} 台</span>
        </div>
        <div className="mk-sidebar-scroll">
          {!members.length && <p className="mk-pyro-hint">本舞台暂无{COPY.pyro.kinds[tab]}</p>}
          {[...groups].map(([name, devices]) => (
            <div key={name} className="mk-group-block">
              <button type="button" className="mk-group-header" onClick={() => toggle(devices)} disabled={wouldClear(devices)}
                aria-pressed={devices.every((d) => selected.has(d.id))}>
                <span>{name}</span>
                <span className="tabular">{devices.filter((d) => selected.has(d.id)).length}/{devices.length}</span>
              </button>
              {devices.map((d) => (
                <button
                  key={d.id} type="button" className={`mk-fixture-item ${selected.has(d.id) ? 'selected' : ''}`}
                  aria-pressed={selected.has(d.id)} title={d.id}
                  disabled={editing && selected.size === 1 && selected.has(d.id)}
                  onClick={() => toggle([d])}
                >
                  <span>{d.name || d.id}</span>
                  {d.unbound && <span className="mk-fixture-state">{COPY.pyro.unboundTag}</span>}
                  <span className="tabular">{selected.has(d.id) ? draft.targetIds.indexOf(d.id) + 1 : ''}</span>
                </button>
              ))}
            </div>
          ))}
        </div>
      </div>
      <div className="mk-staging-editor">
        {targets.some((d) => d.unbound && selected.has(d.id)) && (
          <p className="mk-pyro-legacy-banner">{COPY.pyro.unboundTimelineNote}</p>
        )}
        {editing && (
          <div className="mk-clip-edit-banner">
            <span>正在编辑 · {draft.label || kindName}</span>
            <button type="button" className="mk-btn sm" onClick={onNew}>新切片</button>
          </div>
        )}
        <div className="mk-deck-scroll">
          {replaceKind && <p className="mk-pyro-hint">选择新设备将替换当前目标并清除参数覆盖。</p>}
          <section className="mk-section">
            <div className="mk-section-title"><span>触发方式 · {kindName}</span></div>
            <div className="mk-chip-row">
              {(['fire', 'hold'] as const).map((action) => (
                <button key={action} type="button" aria-pressed={pyroAction === action}
                  className={`mk-btn sm ${pyroAction === action ? 'active' : ''}`}
                  onClick={() => onChange({ pyroAction: action, durationMs: durationMs || 2000 })}>
                  {COPY.pyro[action]}
                </button>
              ))}
            </div>
            {deviceKind === 'firework_launcher' && pyroAction === 'hold' && (
              <p className="mk-pyro-hint">持续期间每秒发射一次。</p>
            )}
            <RulerSlider
              label="错峰延迟" valueText={`${staggerTicks} t · ${staggerTicks * 50} ms`}
              min={0} max={40} step={1} value={staggerTicks} onChange={(value) => onChange({ staggerTicks: value })}
            />
            <RulerSlider
              label={pyroAction === 'hold' ? '持续时长' : '切片时长'} valueText={`${(durationMs / 1000).toFixed(2)} s`}
              min={0.05} max={Math.max(30, durationMs / 1000)} step={0.05} value={durationMs / 1000}
              onChange={(value) => onChange({ durationMs: Math.round(value * 1000) })}
            />
          </section>
          <section className="mk-section">
            <div className="mk-section-title"><span>参数覆盖</span></div>
            <PyroParameters key={deviceKind} kind={deviceKind} settings={first?.settings}
              patch={pyroPatch} onChange={(value) => onChange({ pyroPatch: value })} />
          </section>
          <p className="mk-pyro-hint">{COPY.pyro.directionLock}</p>
        </div>
        <div className="mk-drag-dock">
          <div className={`mk-drag-card ${!canInsert ? 'disabled' : ''}`}
            onMouseDown={(e) => { if (canInsert && e.button === 0) onStartDrag(e) }}>
            <GripVertical size={14} strokeWidth={1.5} />
            <span>{pyroAction.toUpperCase()} · {selected.size} 台</span>
          </div>
          <button type="button" className="mk-btn sm" disabled={!canInsert} onClick={onInsert}>
            <Plus size={13} strokeWidth={1.5} />插入到时间轴
          </button>
        </div>
      </div>
    </div>
  )
}

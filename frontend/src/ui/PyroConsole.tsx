import { useEffect, useMemo, useState } from 'react'
import { Check, Pencil, X } from 'lucide-react'
import { COPY } from '../copy/strings'
import {
  PYRO_KINDS,
  UNBOUND_PYRO_STAGE,
  type PyroChannelState,
  type PyroDevice,
  type PyroKind,
  type Snapshot,
} from '../types/monokit'
import { PyroLiveDeck } from './PyroLiveDeck'

const labels = COPY.pyro

export function usePyroSelection(snapshot: Snapshot | null, stageId: string) {
  const [enabled, setEnabledRaw] = useState(false)
  const [viewingUnbound, setViewingUnbound] = useState(false)
  const [kind, setKind] = useState<PyroKind>('flame_jet')
  const [memory, setMemory] = useState<Partial<Record<PyroKind, { stageId: string; ids: string[] }>>>({})

  const boundDevices = useMemo(
    () => snapshot?.pyroDevices?.filter((device) => !!device.stageId && device.stageId === stageId) ?? [],
    [snapshot?.pyroDevices, stageId],
  )
  const unboundDevices = useMemo(
    () => snapshot?.pyroDevices?.filter((device) => !device.stageId) ?? [],
    [snapshot?.pyroDevices],
  )
  const unboundCount = unboundDevices.length
  const effectiveUnbound = viewingUnbound && unboundCount > 0
  const activeStageKey = effectiveUnbound ? UNBOUND_PYRO_STAGE : stageId

  useEffect(() => {
    if (viewingUnbound && unboundCount === 0) {
      setViewingUnbound(false)
    }
  }, [viewingUnbound, unboundCount])

  const devices = effectiveUnbound ? unboundDevices : boundDevices
  const inKind = devices.filter((device) => device.kind === kind)
  const remembered = memory[kind]
  const ids = useMemo(() => {
    if (remembered?.stageId !== activeStageKey) return []
    const available = new Set(devices.filter((device) => device.kind === kind).map((device) => device.id))
    return remembered.ids.filter((id) => available.has(id))
  }, [devices, kind, activeStageKey, remembered])

  const setEnabled = (next: boolean) => {
    setEnabledRaw(next)
    if (next && boundDevices.length === 0 && unboundCount > 0) {
      setViewingUnbound(true)
      if (!unboundDevices.some((d) => d.kind === kind)) {
        const firstKind = PYRO_KINDS.find((k) => unboundDevices.some((d) => d.kind === k))
        if (firstKind) setKind(firstKind)
      }
    }
  }

  const select = (next: string[], target = kind, stageKey = activeStageKey) => {
    setMemory((prev) => ({ ...prev, [target]: { stageId: stageKey, ids: next } }))
  }
  const selectFromViewport = (id: string, additive: boolean) => {
    const device =
      boundDevices.find((entry) => entry.id === id) ??
      unboundDevices.find((entry) => entry.id === id)
    if (!device || !snapshot?.pyroAvailable) return
    const isUnbound = !device.stageId
    const targetStageKey = isUnbound ? UNBOUND_PYRO_STAGE : stageId
    setViewingUnbound(isUnbound)
    const prev = memory[device.kind]
    const old = additive && prev?.stageId === targetStageKey ? prev.ids : []
    select(
      old.includes(id) ? old.filter((other) => other !== id) : [...old, id],
      device.kind,
      targetStageKey,
    )
    setKind(device.kind)
    setEnabledRaw(true)
  }
  return {
    enabled: enabled && !!snapshot?.pyroAvailable,
    setEnabled,
    viewingUnbound: effectiveUnbound,
    setViewingUnbound,
    unboundCount,
    totalVisibleCount: boundDevices.length + unboundCount,
    kind,
    setKind,
    devices,
    inKind,
    ids,
    select,
    selectFromViewport,
  }
}

interface PyroConsoleProps {
  selection: ReturnType<typeof usePyroSelection>
  channel?: PyroChannelState
  stageId: string
  online: boolean
  send: (op: string, data: Record<string, unknown>) => Promise<void>
}

export function PyroConsole({ selection, stageId, online, channel, send }: PyroConsoleProps) {
  const { devices, inKind, kind, setKind, ids, select } = selection
  const [group, setGroup] = useState('')
  const [edit, setEdit] = useState<{ id: string; name: string; group: string } | null>(null)
  const selected = new Set(ids)
  const groups = new Map<string, PyroDevice[]>()
  for (const device of inKind) {
    for (const name of device.groups?.length ? device.groups : ['']) {
      const list = groups.get(name) ?? []
      list.push(device)
      groups.set(name, list)
    }
  }

  const rename = () => {
    if (!online || !edit?.name.trim()) return
    void send('pyro.rename', { stageId, id: edit.id, name: edit.name.trim() })
    setEdit(null)
  }
  const saveGroup = () => {
    if (!ids.length || !group.trim()) return
    void send('pyro.setGroup', { stageId, ids, group: group.trim() })
    setGroup('')
  }

  return (
    <>
      <div className="mk-bar mk-pyro-tabs">
        {PYRO_KINDS.map((tab) => (
          <button
            key={tab}
            type="button"
            className={`mk-btn sm${kind === tab ? ' active' : ''}`}
            aria-pressed={kind === tab}
            onClick={() => { setEdit(null); setKind(tab) }}
          >
            {labels.tabs[tab]}
            <span className="tabular">{devices.filter((device) => device.kind === tab).length}</span>
          </button>
        ))}
      </div>
      <div className="mk-console-body">
        <aside className="mk-fixture-sidebar">
          <div className="mk-bar mk-pyro-select">
            <button type="button" className="mk-btn sm" disabled={!inKind.length} onClick={() => select(inKind.map(({ id }) => id))}>
              {COPY.console.selectAll}
            </button>
            <button type="button" className="mk-btn sm" disabled={!ids.length} onClick={() => select([])}>清空</button>
            <span className="tabular">{ids.length}/{inKind.length}</span>
          </div>
          <div className="mk-sidebar-scroll">
            {selection.viewingUnbound && (
              <p className="mk-pyro-legacy-banner">{labels.unboundHint}</p>
            )}
            {!inKind.length && (
              <p className="mk-pyro-note">
                {selection.viewingUnbound ? labels.noUnboundDevices : labels.noDevices}
              </p>
            )}
            {Array.from(groups, ([name, rows]) => {
              const all = rows.every(({ id }) => selected.has(id))
              return (
                <div key={name}>
                  <div className={`mk-group-header${all ? ' all-selected' : ''}`}>
                    <button
                      type="button"
                      className="mk-group-label"
                      aria-pressed={all}
                      onClick={() => {
                        const next = new Set(ids)
                        for (const { id } of rows) {
                          if (all) next.delete(id)
                          else next.add(id)
                        }
                        select([...next])
                      }}
                    >
                      <span className="mk-pyro-name">{name || '未编组'}</span>
                      <span className="mk-group-count tabular">{rows.length}</span>
                    </button>
                  </div>
                  {rows.map((device) => (
                    <div key={device.id} className={`mk-fixture-item mk-pyro-device${selected.has(device.id) ? ' selected' : ''}`}>
                      {edit?.id === device.id && edit.group === name ? (
                        <>
                          <input
                            autoFocus
                            className="mk-input"
                            aria-label="烟火设备名称"
                            value={edit.name}
                            onChange={(event) => setEdit({ ...edit, name: event.target.value })}
                            onKeyDown={(event) => {
                              if (event.key === 'Escape') setEdit(null)
                              if (event.key === 'Enter' && !event.nativeEvent.isComposing) rename()
                            }}
                          />
                          <button type="button" className="mk-btn sm" aria-label="保存名称" disabled={!edit.name.trim() || !online} onClick={rename}>
                            <Check size={13} />
                          </button>
                          <button type="button" className="mk-btn sm" aria-label="取消改名" onClick={() => setEdit(null)}>
                            <X size={13} />
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="mk-fixture-main"
                            title={device.name || device.id}
                            aria-pressed={selected.has(device.id)}
                            onClick={() => select(selected.has(device.id) ? ids.filter((id) => id !== device.id) : [...ids, device.id])}
                          >
                            <span className={`mk-pyro-dot${device.active ? ' on' : ''}`} title={device.active ? '触发中' : '待机'} />
                            <span className="mk-pyro-name">{device.name || device.id}</span>
                            {!device.stageId && <span className="mk-fixture-state">{labels.unboundTag}</span>}
                            {!device.loaded && <span className="mk-fixture-state">未加载</span>}
                          </button>
                          <button
                            type="button"
                            className="mk-group-toggle"
                            aria-label={`改名 ${device.name}`}
                            disabled={!online}
                            onClick={() => setEdit({ id: device.id, name: device.name, group: name })}
                          >
                            <Pencil size={12} strokeWidth={1.5} />
                          </button>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              )
            })}
          </div>
          <div className="mk-pyro-group">
            <input
              className="mk-input"
              placeholder={COPY.console.groupPlaceholder}
              aria-label={COPY.console.groupPlaceholder}
              value={group}
              onChange={(event) => setGroup(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing && online) saveGroup()
              }}
            />
            <button type="button" className="mk-btn sm" disabled={!online || !ids.length || !group.trim()} onClick={saveGroup}>
              {COPY.console.saveGroup}
            </button>
          </div>
        </aside>
        <PyroLiveDeck
          key={JSON.stringify([stageId, selection.viewingUnbound, kind, ids, online])}
          stageId={selection.viewingUnbound ? '' : stageId}
          unboundLegacy={selection.viewingUnbound}
          online={online}
          kind={kind}
          ids={ids}
          device={inKind.find((device) => device.id === ids[0])}
          channel={channel}
          send={send}
        />
      </div>
    </>
  )
}

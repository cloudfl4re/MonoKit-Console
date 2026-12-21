import { useCallback, useEffect, useRef, useState } from 'react'
import { COPY } from '../copy/strings'
import { liveFrameBus } from '../engine/liveFrameBus'
import type { PyroChannelState, PyroChannelTiming, PyroDevice, PyroKind, PyroPatch } from '../types/monokit'
import { PyroParameters } from './PyroParameters'
import { RingToggle } from './RingToggle'
import { RulerSlider } from './RulerSlider'

const labels = COPY.pyro
const modes = ['hold', 'forward', 'reverse', 'center_out', 'center_in'] as const
const timings: [keyof PyroChannelTiming, number, number][] = [['speed', 1, 40], ['gap', 1, 200], ['repeat', 5, 200]]

function useLiveChanges<T extends object>(send: (patch: T) => void) {
  const [preview, setPreview] = useState<T>()
  const pending = useRef<T>()
  const last = useRef(-Infinity)
  const dispatchTimer = useRef<number>()
  const previewTimer = useRef<number>()

  const flush = () => {
    window.clearTimeout(dispatchTimer.current)
    dispatchTimer.current = undefined
    if (!pending.current) return
    last.current = performance.now()
    send(pending.current)
    pending.current = undefined
  }
  const change = (patch: T) => {
    setPreview((current) => ({ ...current, ...patch }))
    window.clearTimeout(previewTimer.current)
    previewTimer.current = window.setTimeout(() => setPreview(undefined), 1000)
    pending.current = { ...pending.current, ...patch }
    const wait = 33 - (performance.now() - last.current)
    if (wait <= 0) flush()
    else if (dispatchTimer.current == null) dispatchTimer.current = window.setTimeout(flush, wait)
  }

  useEffect(() => () => {
    window.clearTimeout(previewTimer.current)
    flush()
  }, [])

  return { preview, change }
}

interface PyroLiveDeckProps {
  stageId: string
  unboundLegacy?: boolean
  online: boolean
  kind: PyroKind
  ids: string[]
  device?: PyroDevice
  channel?: PyroChannelState
  send: (op: string, data: Record<string, unknown>) => Promise<void>
}

export function PyroLiveDeck({ stageId, unboundLegacy, online, kind, ids, device, channel, send }: PyroLiveDeckProps) {
  const edits = useLiveChanges<PyroPatch>((patch) => void send('pyro.patch', { stageId, ids, patch }))
  const timing = useLiveChanges<Partial<PyroChannelTiming>>((patch) => {
    for (const [op, value] of Object.entries(patch)) void send('pyro.timing', { stageId, kind, op, value })
  })
  const [hold, setHold] = useState<'press' | 'latch' | null>(null)
  const releaseRef = useRef<(() => void) | null>(null)
  const release = useCallback(() => {
    if (!releaseRef.current) return
    releaseRef.current()
    releaseRef.current = null
    setHold(null)
  }, [])

  useEffect(() => {
    window.addEventListener('blur', release)
    window.addEventListener('pagehide', release)
    return () => {
      window.removeEventListener('blur', release)
      window.removeEventListener('pagehide', release)
      release()
    }
  }, [release])

  const targets = { stageId, ids, patch: edits.preview }
  const begin = (method: 'press' | 'latch') => {
    if (releaseRef.current || (!online && !unboundLegacy) || !ids.length) return
    setHold(method)
    const heldIds = [...ids]
    releaseRef.current = () => {
      liveFrameBus.publishLocalPyroTrigger(heldIds, 'hold', false)
      if (online) void send('pyro.hold', { stageId, ids: heldIds, active: false })
    }
    liveFrameBus.publishLocalPyroTrigger(heldIds, 'hold', true, edits.preview)
    if (online) void send('pyro.hold', { ...targets, active: true })
  }
  const endPress = () => {
    if (hold !== 'latch') release()
  }
  const stop = (all: boolean) => {
    release()
    if (online) void send('pyro.perform', all ? { stageId, op: 'stop_all' } : { stageId, kind, op: 'stop' })
  }
  const disabled = (!online && !unboundLegacy) || !ids.length

  return (
    <div className="mk-deck-scroll mk-pyro-deck">
      <div className="mk-section mk-pyro-trigger">
        <div className="mk-section-title">
          <span>{labels.kinds[kind]} · 已选 {ids.length} 台</span>
          <button type="button" className="mk-btn danger confirm" disabled={!online} onClick={() => stop(true)}>
            {labels.stopAll} <span className="tabular">STOP ALL</span>
          </button>
        </div>
        <div className="mk-chip-row">
          <button
            type="button"
            className="mk-btn"
            disabled={disabled}
            onClick={() => {
              liveFrameBus.publishLocalPyroTrigger(ids, 'fire', true, edits.preview)
              if (online) void send('pyro.fire', targets)
            }}
          >
            {labels.fire} <span className="tabular">FIRE</span>
          </button>
          <button
            type="button"
            className="mk-btn mk-pyro-press"
            disabled={disabled || hold === 'latch'}
            aria-pressed={hold === 'press'}
            onPointerDown={(event) => {
              if (event.isPrimary && event.button === 0) begin('press')
            }}
            onPointerUp={endPress}
            onPointerLeave={endPress}
            onPointerCancel={endPress}
            onKeyDown={(event) => {
              if (!event.repeat && (event.key === ' ' || event.key === 'Enter')) begin('press')
            }}
            onKeyUp={(event) => {
              if (event.key === ' ' || event.key === 'Enter') endPress()
            }}
            onBlur={endPress}
          >
            {labels.press} <span className="tabular">HOLD</span>
          </button>
          <RingToggle
            label={labels.latch}
            checked={hold === 'latch'}
            disabled={disabled || hold === 'press'}
            onChange={(checked) => checked ? begin('latch') : release()}
          />
        </div>
      </div>

      <section className="mk-section">
        <div className="mk-section-title">
          <span>{labels.channel} · {labels.tabs[kind]}</span>
          {channel && (
            <span className="tabular">
              {labels.modes[channel.mode]}{channel.steps > 0 && ` ${channel.step}/${channel.steps}`}
            </span>
          )}
          <RingToggle
            label={labels.loop}
            checked={!!channel?.loop}
            disabled={!online}
            onChange={(enabled) => void send('pyro.perform', { stageId, kind, op: 'loop', enabled })}
          />
        </div>
        <div className="mk-chip-row">
          {modes.map((mode) => (
            <button
              type="button"
              key={mode}
              className={`mk-btn sm${mode === channel?.mode ? ' active' : ''}`}
              disabled={!online}
              aria-pressed={mode === channel?.mode}
              title={mode.toUpperCase()}
              onClick={() => void send('pyro.perform', { stageId, kind, op: 'start', mode })}
            >
              {labels.modes[mode]}
            </button>
          ))}
          <button type="button" className="mk-btn sm danger" disabled={!online} onClick={() => stop(false)}>
            {labels.stop}
          </button>
        </div>
        <div className="mk-field-grid">
          {timings.map(([op, min, max]) => {
            if (op === 'repeat' && kind !== 'firework_launcher') return null
            const value = timing.preview?.[op] ?? channel?.timing?.[op]
            return (
              <RulerSlider
                key={op}
                label={labels.timing[op]}
                valueText={value == null ? '—' : op === 'speed' ? `${value / 2}/s` : `${value} t`}
                min={min}
                max={max}
                step={1}
                disabled={!online}
                value={value ?? min}
                onChange={(next) => timing.change({ [op]: next })}
              />
            )
          })}
        </div>
      </section>

      <section className="mk-section">
        <div className="mk-section-title">
          <span>{labels.parameters}</span>
          {device && <span className="mk-pyro-name">{device.name}</span>}
        </div>
        {device && (online || unboundLegacy) ? (
          <PyroParameters live kind={kind} settings={device.settings} patch={edits.preview} onChange={edits.change} />
        ) : (
          <span className="mk-pyro-note">{online || unboundLegacy ? labels.selectDevices : COPY.show.serverOffline}</span>
        )}
      </section>
      <footer className="mk-pyro-note">{labels.directionLock}</footer>
    </div>
  )
}

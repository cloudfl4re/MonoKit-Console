import { COPY } from '../copy/strings'
import type { PyroKind, PyroPatch, PyroSettings, PyroShape } from '../types/monokit'
import { ColorSquarePicker } from './ColorSquarePicker'
import { RingToggle } from './RingToggle'
import { RulerSlider } from './RulerSlider'
import './pyro.css'

const labels = COPY.pyro
type NumericKey = Exclude<keyof PyroSettings, 'color' | 'shape'>
type Scale = [key: NumericKey, min: number, max: number, step: number, unit: string]
type Parameters = { scales: Scale[]; color?: boolean; shape?: boolean }

const duration: Scale = ['duration', 0.1, 2, 0.1, ' s']
const light: Scale = ['light', 0, 200, 1, '']
const density: Scale = ['density', 0, 200, 1, '']
const spread: Scale = ['spread', 10, 60, 1, '°']
const flame: Scale[] = [['length', 1, 20, 0.1, ' 格'], duration, light]
const parameters: Record<PyroKind, Parameters> = {
  flame_jet: { scales: flame },
  triple_flame_jet: { scales: [...flame, spread] },
  spark_fountain: {
    scales: [['length', 1, 12, 0.1, ' 格'], duration, light, density],
    color: true,
  },
  smoke_jet: {
    scales: [
      ['length', 2, 24, 0.1, ' 格'], duration, ['width', 0.8, 6, 0.1, ' 格'],
      ['dissipation', 0.5, 3, 0.1, ' s'], density,
    ],
    color: true,
  },
  firework_launcher: {
    scales: [['length', 8, 96, 0.5, ' 格'], ['diameter', 4, 48, 0.5, ' 格']],
    shape: true,
    color: true,
  },
  confetti_cannon: {
    scales: [
      ['length', 3, 32, 0.1, ' 格'], duration, density, spread,
      ['fall', 3, 12, 0.1, ' s'], ['linger', 0, 30, 0.1, ' s'],
    ],
    color: true,
  },
}

export function normalizePyroShape(raw?: string): PyroShape {
  switch (raw?.toLowerCase()) {
    case 'sphere':
    case 'willow':
    case 'ring':
    case 'random':
      return raw.toLowerCase() as PyroShape
    case 'small_ball':
    case 'large_ball':
    case 'burst':
      return 'sphere'
    case 'star':
    case 'creeper':
      return 'willow'
    default:
      return 'random'
  }
}

export function filterPyroPatch(kind: PyroKind, source: PyroPatch = {}): PyroPatch {
  const spec = parameters[kind]
  const patch: PyroPatch = {}
  for (const [key, min, max] of spec.scales) {
    const value = source[key]
    if (value != null) patch[key] = Math.max(min, Math.min(max, value))
  }
  if (spec.shape && source.shape) patch.shape = normalizePyroShape(source.shape)
  if (spec.color && source.color) patch.color = source.color
  return patch
}

type PyroParametersProps = {
  kind: PyroKind
  settings?: PyroSettings
  patch?: PyroPatch
  live?: boolean
  onChange: (patch: PyroPatch) => void
}

export function PyroParameters({ kind, settings, patch = {}, live, onChange }: PyroParametersProps) {
  const spec = parameters[kind]
  const values = filterPyroPatch(kind, { ...settings, ...patch })
  const color = values.color || 'random'
  const shape = values.shape || 'random'
  const set = (change: PyroPatch) => onChange(filterPyroPatch(kind, live ? change : { ...patch, ...change }))

  const override = (key: keyof PyroSettings, value: number | string) => {
    if (live) return null
    const active = patch[key] != null
    return (
      <button
        type="button"
        className={`mk-btn sm mk-pyro-override${active ? ' active' : ''}`}
        aria-label={`${labels.fields[key]}覆盖`}
        aria-pressed={active}
        title={active ? '取消覆盖，沿用设备参数' : '使用当前值覆盖设备参数'}
        onClick={() => set({ [key]: active ? undefined : value })}
      >
        {active ? '覆盖' : '沿用'}
      </button>
    )
  }

  return (
    <div className="mk-section mk-pyro-parameters">
      <div className="mk-field-grid">
        {spec.scales.map(([key, min, max, step, unit]) => {
          const value = values[key] ?? min
          return (
            <RulerSlider
              key={key}
              label={labels.fields[key]}
              min={min}
              max={max}
              step={step}
              value={value}
              valueText={value.toFixed(step < 1 ? 1 : 0) + unit}
              rightSlot={override(key, value)}
              onChange={(next) => set({ [key]: next })}
            />
          )
        })}
      </div>
      {spec.shape && (
        <div className="mk-chip-row">
          <label>
            {labels.fields.shape}
            <select
              className="mk-select"
              value={shape}
              onChange={(event) => set({ shape: event.target.value as PyroShape })}
            >
              {Object.entries(labels.shapes).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
          {override('shape', shape)}
        </div>
      )}
      {spec.color && (
        <>
          <div className="mk-section-title">
            <span>{labels.fields.color}</span>
            <RingToggle
              label={labels.shapes.random}
              checked={color === 'random'}
              onChange={(random) => set({ color: random ? 'random' : 'FF881E' })}
            />
            {override('color', color)}
          </div>
          {color !== 'random' && (
            <ColorSquarePicker
              compact
              color={Number.parseInt(color, 16)}
              onChange={(rgb) => set({ color: rgb.toString(16).padStart(6, '0').toUpperCase() })}
            />
          )}
        </>
      )}
    </div>
  )
}

import { forwardRef, type CSSProperties, type KeyboardEventHandler, type MouseEventHandler, type PointerEventHandler, type ReactNode } from 'react'

type RulerSliderProps = {
  min: number
  max: number
  step: number
  onChange: (value: number) => void
  label?: string
  valueText?: ReactNode
  disabled?: boolean
  ticks?: number
  compact?: boolean
  rightSlot?: ReactNode
  className?: string
  title?: string
  onPointerDown?: PointerEventHandler<HTMLInputElement>
  onMouseUp?: MouseEventHandler<HTMLInputElement>
  onKeyUp?: KeyboardEventHandler<HTMLInputElement>
} & ({ value: number; defaultValue?: never } | { value?: never; defaultValue: number })

function position(value: number, min: number, max: number) {
  const ratio = max > min ? (value - min) / (max - min) : 0
  return `${Math.max(0, Math.min(1, ratio)) * 100}%`
}

export function setRulerValue(input: HTMLInputElement, value: number) {
  input.value = String(value)
  input.parentElement?.style.setProperty('--mk-position', position(input.valueAsNumber, +input.min, +input.max))
}

export const RulerSlider = forwardRef<HTMLInputElement, RulerSliderProps>(function RulerSlider(
  { min, max, step, value, defaultValue, onChange, label, valueText, disabled, ticks = 25,
    compact, rightSlot, className, title, onPointerDown, onMouseUp, onKeyUp },
  ref,
) {
  const style = {
    '--mk-position': position(value ?? defaultValue, min, max),
    '--mk-tick-gap': `${100 / Math.max(1, ticks - 1)}%`,
  } as CSSProperties

  return (
    <div className={`mk-ruler${compact ? ' compact' : ''}${className ? ' ' + className : ''}`}>
      {(label || valueText != null || rightSlot) && (
        <div className="mk-ruler-header">
          <span>{label}</span>
          <span className="tabular">{valueText}</span>
          {rightSlot}
        </div>
      )}
      <div className="mk-ruler-slider" style={style}>
        <span className="mk-ruler-scale" aria-hidden="true" />
        <span className="mk-ruler-needle" aria-hidden="true" />
        <input
          ref={ref}
          type="range"
          className="mk-ruler-native"
          min={min}
          max={max}
          step={step}
          value={value}
          defaultValue={defaultValue}
          disabled={disabled}
          aria-label={label || title}
          aria-valuetext={typeof valueText === 'string' ? valueText : undefined}
          title={title}
          onChange={(event) => {
            const input = event.currentTarget
            if (value == null) setRulerValue(input, input.valueAsNumber)
            onChange(input.valueAsNumber)
          }}
          onPointerDown={onPointerDown}
          onMouseUp={onMouseUp}
          onKeyUp={onKeyUp}
        />
      </div>
    </div>
  )
})

import {
  forwardRef,
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type KeyboardEventHandler,
  type MouseEventHandler,
  type PointerEventHandler,
  type ReactNode,
} from 'react'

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
  onPointerUp?: PointerEventHandler<HTMLInputElement>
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
  {
    min,
    max,
    step,
    value,
    defaultValue,
    onChange,
    label,
    valueText,
    disabled,
    ticks = 25,
    compact,
    rightSlot,
    className,
    title,
    onPointerDown,
    onPointerUp,
    onMouseUp,
    onKeyUp,
  },
  ref,
) {
  const sliderRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const controlled = value !== undefined

  const assignInputRef = (el: HTMLInputElement | null) => {
    inputRef.current = el
    if (typeof ref === 'function') ref(el)
    else if (ref) ref.current = el
  }

  // For uncontrolled sliders (like the timeline scrubber), manage --mk-position imperatively
  // so parent re-renders never clobber live playhead/drag updates back to stale defaultValue.
  useLayoutEffect(() => {
    if (controlled) return
    const slider = sliderRef.current
    const input = inputRef.current
    if (!slider || !input) return
    const curVal = Number.isFinite(input.valueAsNumber) ? input.valueAsNumber : (defaultValue ?? min)
    slider.style.setProperty('--mk-position', position(curVal, min, max))
  }, [controlled, min, max])

  const style: CSSProperties = controlled
    ? ({
        '--mk-position': position(value, min, max),
        '--mk-tick-gap': `${100 / Math.max(1, ticks - 1)}%`,
      } as CSSProperties)
    : ({
        '--mk-tick-gap': `${100 / Math.max(1, ticks - 1)}%`,
      } as CSSProperties)

  return (
    <div className={`mk-ruler${compact ? ' compact' : ''}${className ? ' ' + className : ''}`}>
      {(label || valueText != null || rightSlot) && (
        <div className="mk-ruler-header">
          <span>{label}</span>
          <span className="tabular">{valueText}</span>
          {rightSlot}
        </div>
      )}
      <div ref={sliderRef} className="mk-ruler-slider" style={style}>
        <span className="mk-ruler-scale" aria-hidden="true" />
        <span className="mk-ruler-needle" aria-hidden="true" />
        <input
          ref={assignInputRef}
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
            if (!controlled) setRulerValue(input, input.valueAsNumber)
            onChange(input.valueAsNumber)
          }}
          onPointerDown={onPointerDown}
          onPointerUp={onPointerUp}
          onMouseUp={onMouseUp}
          onKeyUp={onKeyUp}
        />
      </div>
    </div>
  )
})

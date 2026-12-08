import { useEffect, useRef, useState } from 'react'
import { hsvToRgb } from '../engine/effectEvaluator'

interface ColorSquarePickerProps {
  color: number
  onChange: (rgb: number) => void
  compact?: boolean
}

const STAGE_SWATCHES = [
  0xffffff, 0xffd28a, 0xff8c38, 0xff3b30, 0xff2f92,
  0xa855f7, 0x3b82f6, 0x22d3ee, 0x34d399, 0xfacc15,
]

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

function rgbToHsv(rgb: number): { h: number; s: number; v: number } {
  const r = ((rgb >> 16) & 255) / 255
  const g = ((rgb >> 8) & 255) / 255
  const b = (rgb & 255) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  const s = max === 0 ? 0 : d / max
  const v = max
  let h = 0
  if (d !== 0) {
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60
    else if (max === g) h = ((b - r) / d + 2) * 60
    else h = ((r - g) / d + 4) * 60
  }
  return { h, s, v }
}

function formatHex(rgb: number): string {
  return `#${(rgb & 0xffffff).toString(16).padStart(6, '0').toUpperCase()}`
}

export function ColorSquarePicker({ color, onChange, compact = false }: ColorSquarePickerProps) {
  const cleanRgb = color & 0xffffff
  const [hsv, setHsv] = useState(() => rgbToHsv(cleanRgb))
  const hsvRef = useRef(hsv)
  hsvRef.current = hsv

  const [hexText, setHexText] = useState(() => formatHex(cleanRgb))
  const hexFocusedRef = useRef(false)
  const draggingSvRef = useRef(false)
  const draggingHueRef = useRef(false)

  useEffect(() => {
    const rendered = hsvToRgb(hsvRef.current.h, hsvRef.current.s, hsvRef.current.v) & 0xffffff
    if (rendered !== cleanRgb) {
      const next = rgbToHsv(cleanRgb)
      if (next.s === 0 || next.v === 0) {
        next.h = hsvRef.current.h
      }
      hsvRef.current = next
      setHsv(next)
    }
    if (!hexFocusedRef.current) {
      setHexText(formatHex(cleanRgb))
    }
  }, [cleanRgb])

  const commitHsv = (next: { h: number; s: number; v: number }) => {
    hsvRef.current = next
    setHsv(next)
    const rgb = hsvToRgb(next.h, next.s, next.v) & 0xffffff
    if (!hexFocusedRef.current) {
      setHexText(formatHex(rgb))
    }
    onChange(rgb)
  }

  const pickSv = (el: HTMLElement, clientX: number, clientY: number) => {
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    const s = clamp((clientX - rect.left) / rect.width, 0, 1)
    const v = clamp(1 - (clientY - rect.top) / rect.height, 0, 1)
    commitHsv({ h: hsvRef.current.h, s, v })
  }

  const pickHue = (el: HTMLElement, clientX: number) => {
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0) return
    const h = clamp(((clientX - rect.left) / rect.width) * 360, 0, 359.9)
    commitHsv({ h, s: hsvRef.current.s, v: hsvRef.current.v })
  }

  const commitHexInput = (raw: string) => {
    const stripped = raw.trim().replace(/^#/, '')
    if (/^[0-9a-fA-F]{6}$/.test(stripped)) {
      const rgb = Number.parseInt(stripped, 16) & 0xffffff
      const next = rgbToHsv(rgb)
      if (next.s === 0 || next.v === 0) next.h = hsvRef.current.h
      hsvRef.current = next
      setHsv(next)
      setHexText(formatHex(rgb))
      onChange(rgb)
    } else {
      setHexText(formatHex(cleanRgb))
    }
  }

  const hexLower = `#${cleanRgb.toString(16).padStart(6, '0')}`
  const r = (cleanRgb >> 16) & 255
  const g = (cleanRgb >> 8) & 255
  const b = cleanRgb & 255

  return (
    <div className="mk-color-picker">
      <div
        className="mk-color-sv"
        style={{
          height: compact ? 124 : 156,
          backgroundColor: `hsl(${hsv.h.toFixed(1)}, 100%, 50%)`,
        }}
        onPointerDown={(e) => {
          draggingSvRef.current = true
          e.currentTarget.setPointerCapture(e.pointerId)
          pickSv(e.currentTarget, e.clientX, e.clientY)
        }}
        onPointerMove={(e) => {
          if (draggingSvRef.current) pickSv(e.currentTarget, e.clientX, e.clientY)
        }}
        onPointerUp={() => {
          draggingSvRef.current = false
        }}
        onPointerCancel={() => {
          draggingSvRef.current = false
        }}
      >
        <span
          className="mk-color-reticle"
          style={{
            left: `${hsv.s * 100}%`,
            top: `${(1 - hsv.v) * 100}%`,
            background: hexLower,
          }}
        />
      </div>

      <div
        className="mk-color-hue"
        onPointerDown={(e) => {
          draggingHueRef.current = true
          e.currentTarget.setPointerCapture(e.pointerId)
          pickHue(e.currentTarget, e.clientX)
        }}
        onPointerMove={(e) => {
          if (draggingHueRef.current) pickHue(e.currentTarget, e.clientX)
        }}
        onPointerUp={() => {
          draggingHueRef.current = false
        }}
        onPointerCancel={() => {
          draggingHueRef.current = false
        }}
      >
        <span
          className="mk-color-hue-thumb"
          style={{ left: `${clamp((hsv.h / 360) * 100, 0, 100)}%` }}
        />
      </div>

      <div className="mk-color-toolbar">
        <div
          className="mk-color-preview"
          style={{ background: hexLower }}
          title="打开系统取色器"
        >
          <input
            type="color"
            value={hexLower}
            aria-label="系统取色器"
            onChange={(e) => commitHexInput(e.target.value)}
            style={{
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              opacity: 0,
              cursor: 'pointer',
              border: 'none',
              padding: 0,
            }}
          />
        </div>
        <input
          className="mk-input tabular"
          value={hexText}
          aria-label="十六进制颜色"
          onFocus={() => {
            hexFocusedRef.current = true
          }}
          onChange={(e) => {
            const val = e.target.value
            setHexText(val)
            const stripped = val.trim().replace(/^#/, '')
            if (/^[0-9a-fA-F]{6}$/.test(stripped)) {
              const rgb = Number.parseInt(stripped, 16) & 0xffffff
              const next = rgbToHsv(rgb)
              if (next.s === 0 || next.v === 0) next.h = hsvRef.current.h
              hsvRef.current = next
              setHsv(next)
              onChange(rgb)
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              hexFocusedRef.current = false
              commitHexInput(hexText)
              e.currentTarget.blur()
            } else if (e.key === 'Escape') {
              hexFocusedRef.current = false
              setHexText(formatHex(cleanRgb))
              e.currentTarget.blur()
            }
          }}
          onBlur={() => {
            hexFocusedRef.current = false
            commitHexInput(hexText)
          }}
          style={{ width: 92, height: 26, fontSize: 12 }}
        />
        <span className="tabular" style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginLeft: 'auto' }}>
          {r}, {g}, {b}
        </span>
      </div>

      <div className="mk-color-swatches">
        {STAGE_SWATCHES.map((sw) => (
          <button
            key={sw}
            type="button"
            className={`mk-swatch-btn ${cleanRgb === sw ? 'selected' : ''}`}
            onClick={() => onChange(sw)}
            style={{ background: `#${sw.toString(16).padStart(6, '0')}` }}
            title={formatHex(sw)}
          />
        ))}
      </div>
    </div>
  )
}

import { useCallback, useEffect, useRef, useState, type ReactNode, type UIEvent } from 'react'

interface VirtualizedFixtureListProps<T> {
  className: string
  items: readonly T[]
  rowHeight?: number
  overscan?: number
  virtualizeThreshold?: number
  emptyState?: ReactNode
  getKey: (item: T, index: number) => string
  renderItem: (item: T, index: number) => ReactNode
}

export function VirtualizedFixtureList<T>({
  className,
  items,
  rowHeight = 36,
  overscan = 8,
  virtualizeThreshold = 60,
  emptyState,
  getKey,
  renderItem,
}: VirtualizedFixtureListProps<T>) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [viewportHeight, setViewportHeight] = useState(480)
  const [range, setRange] = useState({ start: 0, end: 40 })
  const count = items.length
  const shouldVirtualize = count > virtualizeThreshold

  const computeRange = useCallback(
    (scrollTop: number, height: number, total: number) => {
      const visible = Math.max(1, Math.ceil(height / rowHeight))
      const start = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan)
      const end = Math.min(total, start + visible + overscan * 2)
      return { start, end }
    },
    [overscan, rowHeight],
  )

  useEffect(() => {
    if (!shouldVirtualize) return
    const el = containerRef.current
    if (!el) return
    const sync = () => {
      const nextH = el.clientHeight > 0 ? el.clientHeight : 480
      setViewportHeight((prev) => (Math.abs(prev - nextH) < 1 ? prev : nextH))
      const next = computeRange(el.scrollTop, nextH, count)
      setRange((prev) => (prev.start === next.start && prev.end === next.end ? prev : next))
    }
    sync()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    return () => ro.disconnect()
  }, [shouldVirtualize, count, computeRange])

  const handleScroll = useCallback(
    (e: UIEvent<HTMLDivElement>) => {
      if (!shouldVirtualize) return
      const el = e.currentTarget
      const next = computeRange(el.scrollTop, el.clientHeight || viewportHeight, count)
      setRange((prev) => (prev.start === next.start && prev.end === next.end ? prev : next))
    },
    [shouldVirtualize, computeRange, viewportHeight, count],
  )

  if (count === 0) {
    return <div className={className}>{emptyState}</div>
  }

  if (!shouldVirtualize) {
    return (
      <div className={className}>
        {items.map((item, idx) => (
          <div key={getKey(item, idx)}>{renderItem(item, idx)}</div>
        ))}
      </div>
    )
  }

  const safeStart = Math.max(0, Math.min(range.start, Math.max(0, count - 1)))
  const safeEnd = Math.max(safeStart, Math.min(range.end, count))
  const totalHeight = count * rowHeight
  const offsetY = safeStart * rowHeight

  return (
    <div ref={containerRef} className={className} onScroll={handleScroll}>
      <div style={{ height: totalHeight, position: 'relative' }}>
        <div
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            transform: `translateY(${offsetY}px)`,
          }}
        >
          {items.slice(safeStart, safeEnd).map((item, localIdx) => {
            const idx = safeStart + localIdx
            return (
              <div
                key={getKey(item, idx)}
                style={{
                  height: rowHeight,
                  boxSizing: 'border-box',
                  overflow: 'hidden',
                }}
              >
                {renderItem(item, idx)}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

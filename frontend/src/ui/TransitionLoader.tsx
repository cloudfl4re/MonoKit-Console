export type ProgressBarState = 'idle' | 'loading' | 'finishing'

export function TopProgressBar({ state }: { state: ProgressBarState }) {
  if (state === 'idle') return null
  return (
    <div className="mk-top-progress" aria-hidden="true">
      <div className={`mk-top-progress-fill ${state}`} />
    </div>
  )
}

export function ViewportSkeleton({ visible, label }: { visible: boolean; label?: string }) {
  return (
    <div className={`mk-viewport-skeleton ${visible ? '' : 'hidden'}`} aria-hidden={!visible}>
      <div className="mk-viewport-skel-hud">
        <div className="mk-skel" style={{ width: 280, height: 34, borderRadius: 7 }} />
        <div className="mk-skel" style={{ width: 220, height: 34, borderRadius: 7 }} />
        <div className="mk-skel" style={{ width: 170, height: 34, borderRadius: 7 }} />
      </div>
      <div className="mk-viewport-skel-center">
        <div className="mk-viewport-skel-pill">
          <img src="/monoprism.png" alt="" className="mk-skel-logo" />
          <span className="mk-skel-spinner" />
          <span>{label || '正在载入 3D 舞台'}</span>
        </div>
      </div>
      <div className="mk-skel" style={{ width: 260, height: 22, borderRadius: 5 }} />
    </div>
  )
}

export function WorkspaceSkeleton({
  kind,
  leaving = false,
}: {
  kind: 'console' | 'show' | 'connection'
  leaving?: boolean
}) {
  return (
    <div className={`mk-skeleton-overlay ${leaving ? 'leaving' : ''}`} aria-hidden="true">
      {kind === 'console' && (
        <div className="mk-split">
          <div style={{ width: '52%', height: '100%', position: 'relative' }}>
            <div className="mk-skel-stage">
              <div className="mk-viewport-skel-hud">
                <div className="mk-skel" style={{ width: 280, height: 34, borderRadius: 7 }} />
                <div className="mk-skel" style={{ width: 220, height: 34, borderRadius: 7 }} />
              </div>
              <div className="mk-viewport-skel-center">
                <div className="mk-viewport-skel-pill">
                  <img src="/monoprism.png" alt="" className="mk-skel-logo" />
                  <span className="mk-skel-spinner" />
                  <span>正在准备 3D 控台</span>
                </div>
              </div>
              <div className="mk-skel" style={{ width: 240, height: 22, borderRadius: 5 }} />
            </div>
          </div>
          <div className="mk-resizer" />
          <div className="mk-console-pane" style={{ padding: 12, gap: 10 }}>
            <div className="mk-skel" style={{ height: 34, borderRadius: 6 }} />
            <div className="mk-skel" style={{ height: 34, borderRadius: 6 }} />
            <div className="mk-console-body" style={{ borderRadius: 7, border: '1px solid var(--border-subtle)' }}>
              <div className="mk-fixture-sidebar" style={{ padding: 8, gap: 6 }}>
                <div className="mk-skel" style={{ height: 28, borderRadius: 5 }} />
                <div className="mk-skel" style={{ height: 28, borderRadius: 5 }} />
                <div className="mk-skel" style={{ height: 28, borderRadius: 5 }} />
                <div className="mk-skel" style={{ height: 28, borderRadius: 5 }} />
                <div className="mk-skel" style={{ height: 28, borderRadius: 5 }} />
              </div>
              <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div className="mk-skel-card" style={{ height: 92 }} />
                <div className="mk-skel-card" style={{ height: 150 }} />
                <div className="mk-skel-card" style={{ height: 132 }} />
              </div>
            </div>
          </div>
        </div>
      )}

      {kind === 'show' && (
        <div className="mk-show-nle">
          <div className="mk-bar" style={{ gap: 8 }}>
            <div className="mk-skel" style={{ width: 150, height: 28, borderRadius: 6 }} />
            <div className="mk-skel" style={{ width: 82, height: 26, borderRadius: 5 }} />
            <div className="mk-skel" style={{ width: 82, height: 26, borderRadius: 5 }} />
            <div className="mk-skel" style={{ width: 92, height: 26, borderRadius: 5 }} />
            <div className="mk-skel" style={{ width: 140, height: 26, borderRadius: 6, marginLeft: 'auto' }} />
          </div>
          <div className="mk-show-upper" style={{ height: '54%' }}>
            <div style={{ width: '48%', padding: 10, display: 'flex', gap: 8, background: 'var(--bg-canvas)' }}>
              <div style={{ width: 220, display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div className="mk-skel" style={{ height: 32, borderRadius: 5 }} />
                <div className="mk-skel" style={{ height: 28, borderRadius: 5 }} />
                <div className="mk-skel" style={{ height: 28, borderRadius: 5 }} />
                <div className="mk-skel" style={{ height: 28, borderRadius: 5 }} />
              </div>
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="mk-skel" style={{ height: 32, borderRadius: 6 }} />
                <div className="mk-skel-card" style={{ flex: 1 }} />
                <div className="mk-skel" style={{ height: 54, borderRadius: 6 }} />
              </div>
            </div>
            <div className="mk-resizer" />
            <div style={{ flex: 1 }} className="mk-skel-stage">
              <div className="mk-viewport-skel-hud">
                <div className="mk-skel" style={{ width: 220, height: 32, borderRadius: 7 }} />
              </div>
              <div className="mk-viewport-skel-center">
                <div className="mk-viewport-skel-pill">
                  <img src="/monoprism.png" alt="" className="mk-skel-logo" />
                  <span className="mk-skel-spinner" />
                  <span>正在载入预演工作台</span>
                </div>
              </div>
              <div />
            </div>
          </div>
          <div className="mk-resizer-h" />
          <div className="mk-show-lower" style={{ padding: 10, gap: 8 }}>
            <div className="mk-skel" style={{ height: 30, borderRadius: 5 }} />
            <div className="mk-skel" style={{ height: 42, borderRadius: 5 }} />
            <div className="mk-skel" style={{ height: 48, borderRadius: 5 }} />
            <div className="mk-skel" style={{ height: 48, borderRadius: 5 }} />
          </div>
        </div>
      )}

      {kind === 'connection' && (
        <div className="mk-conn-page">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div className="mk-skel-card" style={{ height: 320 }} />
            <div className="mk-skel-card" style={{ height: 150 }} />
          </div>
          <div className="mk-skel-card" style={{ height: 486 }} />
        </div>
      )}
    </div>
  )
}

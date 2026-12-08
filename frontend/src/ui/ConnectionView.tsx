import { useEffect, useState } from 'react'
import { AlertCircle, Check, FolderOpen, Pencil, Play, Plug, Plus, RefreshCw, Trash2, Unplug, X } from 'lucide-react'
import { COPY } from '../copy/strings'
import { ConsoleAPI, SceneAPI } from '../bridge/mygo'
import type {
  AppDirs,
  ConnectionSettings,
  ConnectionStatus,
  ExportedSceneSummary,
  Snapshot,
} from '../types/monokit'

interface ConnectionViewProps {
  settings: ConnectionSettings
  status: ConnectionStatus | null
  snapshot: Snapshot | null
  stageId: string
  onStageIdChange: (id: string) => void
  scenes: ExportedSceneSummary[]
  activeSceneName: string
  onLoadScene: (name: string) => void
  onRefreshScenes: () => void
  onToast: (msg: string) => void
}

function formatWsState(state?: string): string {
  switch (state) {
    case 'connected':
      return COPY.status.wsConnected
    case 'connecting':
      return COPY.status.wsConnecting
    case 'error':
      return COPY.status.wsError
    default:
      return COPY.status.wsDisconnected
  }
}

function formatUdpState(state?: string): string {
  switch (state) {
    case 'active':
      return COPY.status.udpActive
    case 'ws_fallback':
      return COPY.status.udpFallback
    case 'connecting':
      return COPY.status.udpConnecting
    default:
      return COPY.status.udpIdle
  }
}

export function ConnectionView({
  settings,
  status,
  snapshot,
  stageId,
  onStageIdChange,
  scenes,
  activeSceneName,
  onLoadScene,
  onRefreshScenes,
  onToast,
}: ConnectionViewProps) {
  const [form, setForm] = useState<ConnectionSettings>(settings)
  const [dirs, setDirs] = useState<AppDirs | null>(null)
  const [newStageName, setNewStageName] = useState('')
  const [renamingId, setRenamingId] = useState('')
  const [renameText, setRenameText] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState('')

  useEffect(() => {
    setForm(settings)
  }, [settings])

  useEffect(() => {
    void SceneAPI.getPaths()
      .then(setDirs)
      .catch(() => {})
  }, [])

  const wsConnected = status?.wsState === 'connected'
  const wsConnecting = status?.wsState === 'connecting'
  const wsHasError = status?.wsState === 'error'
  const wsPillClass = wsConnected ? 'ok' : wsConnecting ? 'warn' : wsHasError ? 'err' : ''
  const wsPillLabel = wsConnected
    ? COPY.status.wsConnected
    : wsConnecting
      ? COPY.status.wsConnecting
      : wsHasError
        ? COPY.status.wsError
        : COPY.status.wsDisconnected

  const handleConnect = async () => {
    try {
      await ConsoleAPI.connect(form)
      onToast('正在连接服务端')
    } catch (err) {
      onToast(err instanceof Error ? err.message : '连接请求失败')
    }
  }

  const stages = snapshot?.stages ?? []
  const boundStage = stages.find((s) => s.id === stageId) ?? null

  const handleCreateStage = async () => {
    const name = newStageName.trim()
    if (!name) return
    try {
      const res = await ConsoleAPI.sendOp('stage.create', { name })
      if (!res.ok) {
        onToast(res.message || '创建舞台失败')
        return
      }
      setNewStageName('')
      onToast(res.message || '已创建舞台')
    } catch (err) {
      onToast(err instanceof Error ? err.message : '服务端未连接')
    }
  }

  const handleRenameStage = async (id: string) => {
    const name = renameText.trim()
    if (!name) return
    try {
      const res = await ConsoleAPI.sendOp('stage.rename', { id, name })
      if (!res.ok) {
        onToast(res.message || '重命名失败')
        return
      }
      setRenamingId('')
      setRenameText('')
      onToast(res.message || '已重命名舞台')
    } catch (err) {
      onToast(err instanceof Error ? err.message : '服务端未连接')
    }
  }

  const handleDeleteStage = async (id: string) => {
    if (confirmDeleteId !== id) {
      setConfirmDeleteId(id)
      window.setTimeout(() => setConfirmDeleteId((cur) => (cur === id ? '' : cur)), 2500)
      return
    }
    setConfirmDeleteId('')
    try {
      const res = await ConsoleAPI.sendOp('stage.delete', { id })
      if (!res.ok) {
        onToast(res.message || '删除舞台失败')
        return
      }
      if (stageId === id) {
        onStageIdChange('')
      }
      onToast(res.message || '已删除舞台')
    } catch (err) {
      onToast(err instanceof Error ? err.message : '服务端未连接')
    }
  }

  return (
    <div className="mk-conn-page">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div className="mk-card">
          <div className="mk-card-head">
            <span className="mk-card-title">{COPY.connection.wsTitle}</span>
            <span className={`mk-pill ${wsPillClass}`}>
              <span className="mk-dot" />
              {wsPillLabel}
            </span>
          </div>

          {!wsConnected && status?.wsError && (
            <div className="mk-error-box tabular" role="alert">
              <AlertCircle size={14} strokeWidth={1.75} className="mk-error-box-icon" />
              <span className="mk-error-box-text">{status.wsError}</span>
            </div>
          )}

          <label className="mk-slider-row">
            <span className="mk-slider-label">{COPY.connection.wsUrl}</span>
            <input
              className="mk-input tabular"
              value={form.wsUrl}
              onChange={(e) => setForm({ ...form, wsUrl: e.target.value })}
              placeholder="ws://127.0.0.1:25580/ws"
            />
          </label>

          <label className="mk-slider-row">
            <span className="mk-slider-label">{COPY.connection.token}</span>
            <input
              className="mk-input tabular"
              type="password"
              value={form.token}
              onChange={(e) => setForm({ ...form, token: e.target.value })}
              placeholder="console token"
            />
          </label>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 120px', gap: 8 }}>
            <label className="mk-slider-row">
              <span className="mk-slider-label">{COPY.connection.udpHost}</span>
              <input
                className="mk-input tabular"
                value={form.udpHost}
                onChange={(e) => setForm({ ...form, udpHost: e.target.value })}
                placeholder="可选"
              />
            </label>
            <label className="mk-slider-row">
              <span className="mk-slider-label">{COPY.connection.udpPort}</span>
              <input
                className="mk-input tabular"
                type="number"
                value={form.udpPort}
                onChange={(e) => setForm({ ...form, udpPort: Number(e.target.value) || 0 })}
              />
            </label>
          </div>

          <label className="mk-slider-row">
            <span className="mk-slider-label">{COPY.connection.clientLabel}</span>
            <input
              className="mk-input"
              value={form.label}
              onChange={(e) => setForm({ ...form, label: e.target.value })}
            />
          </label>

          <label className="mk-checkbox-label">
            <input
              type="checkbox"
              checked={form.autoConnect}
              onChange={(e) => setForm({ ...form, autoConnect: e.target.checked })}
            />
            <span>{COPY.connection.autoConnect}</span>
          </label>

          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="mk-btn primary" style={{ flex: 1 }} onClick={handleConnect}>
              <Plug size={14} strokeWidth={1.5} />
              {COPY.connection.connect}
            </button>
            {(wsConnected || wsConnecting || wsHasError) && (
              <button
                type="button"
                className="mk-btn danger"
                onClick={() => void ConsoleAPI.disconnect()}
              >
                <Unplug size={14} strokeWidth={1.5} />
                {COPY.connection.disconnect}
              </button>
            )}
          </div>
        </div>

        <div className="mk-card">
          <div className="mk-card-head">
            <span>{COPY.connection.diagTitle}</span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, fontSize: 12 }} className="tabular">
            <div>WS 状态：{formatWsState(status?.wsState)}</div>
            <div>会话 ID：{status?.sessionId || '-'}</div>
            <div>UDP 链路：{formatUdpState(status?.udpState)}</div>
            <div>UDP 端点：{status?.udpEndpoint || '-'}</div>
            <div>UDP 往返：{status?.udpRttMs ?? 0} ms</div>
            <div>协议版本：{status?.udpExtended ? '扩展 106B' : '标准'}</div>
            <div>快照版本：rev {snapshot?.revision ?? 0}</div>
            <div>在线灯具：{snapshot?.fixtures?.length ?? 0} 台</div>
          </div>
          {dirs && (
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', wordBreak: 'break-all' }} className="tabular">
              场馆目录：{dirs.ScenesDir}
            </div>
          )}
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div className="mk-card">
          <div className="mk-card-head">
            <span className="mk-card-title">{COPY.connection.stagesTitle}</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span className={`mk-pill ${boundStage ? 'ok' : ''}`}>
                {boundStage ? boundStage.name : COPY.console.stageAll}
              </span>
              {stageId && (
                <button
                  type="button"
                  className="mk-btn sm"
                  onClick={() => onStageIdChange('')}
                >
                  {COPY.connection.stageUnbind}
                </button>
              )}
            </div>
          </div>

          <div style={{ display: 'flex', gap: 6 }}>
            <input
              className="mk-input"
              placeholder="舞台名称"
              value={newStageName}
              onChange={(e) => setNewStageName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleCreateStage()
              }}
              style={{ flex: 1 }}
            />
            <button
              type="button"
              className="mk-btn sm primary"
              disabled={!wsConnected || !newStageName.trim()}
              onClick={() => void handleCreateStage()}
            >
              <Plus size={13} strokeWidth={1.5} />
              {COPY.connection.stageCreate}
            </button>
          </div>

          {stages.length === 0 ? (
            <div style={{ padding: '12px 4px', color: 'var(--text-secondary)', fontSize: 12.5 }}>
              {COPY.connection.noStages}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {stages.map((st) => {
                const isBound = stageId === st.id
                const isRenaming = renamingId === st.id
                const isConfirm = confirmDeleteId === st.id
                return (
                  <div key={st.id} className={`mk-stage-row ${isBound ? 'active' : ''}`}>
                    {isRenaming ? (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1, minWidth: 0 }}>
                        <input
                          autoFocus
                          className="mk-input"
                          value={renameText}
                          onChange={(e) => setRenameText(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void handleRenameStage(st.id)
                            else if (e.key === 'Escape') setRenamingId('')
                          }}
                          style={{ flex: 1, height: 26 }}
                        />
                        <button
                          type="button"
                          className="mk-btn sm primary"
                          onClick={() => void handleRenameStage(st.id)}
                        >
                          <Check size={12} strokeWidth={2} />
                        </button>
                        <button
                          type="button"
                          className="mk-btn sm"
                          onClick={() => setRenamingId('')}
                        >
                          <X size={12} strokeWidth={1.75} />
                        </button>
                      </div>
                    ) : (
                      <>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 600 }}>{st.name}</div>
                          <div className="tabular" style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                            {st.fixtures} 盏灯具
                          </div>
                        </div>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button
                            type="button"
                            className={`mk-btn sm ${isBound ? 'active' : 'primary'}`}
                            onClick={() => onStageIdChange(isBound ? '' : st.id)}
                          >
                            {isBound ? COPY.connection.stageBound : COPY.connection.stageBind}
                          </button>
                          <button
                            type="button"
                            className="mk-btn sm"
                            disabled={!wsConnected}
                            aria-label={COPY.connection.stageRename}
                            onClick={() => {
                              setRenamingId(st.id)
                              setRenameText(st.name)
                            }}
                          >
                            <Pencil size={12} strokeWidth={1.5} />
                          </button>
                          <button
                            type="button"
                            className={`mk-btn sm ${isConfirm ? 'danger primary' : 'danger'}`}
                            disabled={!wsConnected}
                            aria-label={COPY.connection.stageDelete}
                            onClick={() => void handleDeleteStage(st.id)}
                          >
                            <Trash2 size={12} strokeWidth={1.5} />
                            {isConfirm && <span>确认</span>}
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>

        <div className="mk-card">
          <div className="mk-card-head">
            <span>{COPY.connection.scenesTitle}</span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="mk-btn sm" onClick={onRefreshScenes}>
              <RefreshCw size={13} strokeWidth={1.5} />
              刷新
            </button>
            <button type="button" className="mk-btn sm" onClick={() => void SceneAPI.openScenesDir()}>
              <FolderOpen size={13} strokeWidth={1.5} />
              {COPY.connection.openDir}
            </button>
          </div>
        </div>

        {scenes.length === 0 ? (
          <div style={{ padding: '20px 8px', color: 'var(--text-secondary)', fontSize: 12.5 }}>
            {COPY.connection.noScenes}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {scenes.map((sc) => (
              <div
                key={sc.name}
                className={`mk-scene-row ${activeSceneName === sc.name ? 'active' : ''}`}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 600 }}>{sc.name}</div>
                  <div className="tabular" style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                    {sc.dimension} · {sc.size.x}×{sc.size.y}×{sc.size.z} · {sc.blockCount} 方块 · {sc.fixtureCount} 盏灯 · {sc.trussCount} 桁架
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className={`mk-btn sm ${activeSceneName === sc.name ? 'active' : 'primary'}`}
                    onClick={() => onLoadScene(sc.name)}
                  >
                    <Play size={12} strokeWidth={1.5} />
                    {COPY.connection.loadScene}
                  </button>
                  <button
                    type="button"
                    className="mk-btn sm danger"
                    aria-label={COPY.connection.deleteScene}
                    title={COPY.connection.deleteScene}
                    onClick={async () => {
                      await SceneAPI.deleteScene(sc.name)
                      onRefreshScenes()
                      onToast(`已删除场馆 ${sc.name}`)
                    }}
                  >
                    <Trash2 size={12} strokeWidth={1.5} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        </div>
      </div>
    </div>
  )
}

import { memo, useEffect, useMemo, useState } from 'react'
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  EyeOff,
  FolderOpen,
  KeyRound,
  Pencil,
  Play,
  Plug,
  Plus,
  RefreshCw,
  RotateCw,
  Square,
  Trash2,
  Unplug,
  X,
} from 'lucide-react'
import { COPY } from '../copy/strings'
import { ConsoleAPI, hasBridge, McpAPI, SceneAPI } from '../bridge/mygo'
import { getSceneStageLabel, sceneMatchesStage } from '../engine/projectStage'
import { RingToggle } from './RingToggle'
import type {
  AppDirs,
  ConnectionSettings,
  ConnectionStatus,
  ExportedSceneSummary,
  McpSettings,
  McpStatus,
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
  mcpSettings: McpSettings
  mcpStatus: McpStatus | null
  onMcpSettingsChange: (next: McpSettings) => void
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

function CopyButton({ label, getText, onError }: {
  label: string
  getText: () => string
  onError: (message: string) => void
}) {
  const [copied, setCopied] = useState(0)

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(0), 1500)
    return () => window.clearTimeout(timer)
  }, [copied])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(getText())
      setCopied((n) => n + 1)
    } catch {
      setCopied(0)
      onError('复制失败')
    }
  }

  const Icon = copied ? Check : Copy
  return (
    <button type="button" className="mk-btn sm" onClick={copy} aria-live="polite">
      <Icon size={13} strokeWidth={1.5} />
      <span style={{ minWidth: `${Math.max(label.length, 3)}em` }}>{copied ? '已复制' : label}</span>
    </button>
  )
}

export const ConnectionView = memo(function ConnectionView({
  settings,
  status,
  snapshot,
  stageId,
  onStageIdChange,
  scenes,
  activeSceneName,
  mcpSettings,
  mcpStatus,
  onMcpSettingsChange,
  onLoadScene,
  onRefreshScenes,
  onToast,
}: ConnectionViewProps) {
  const [form, setForm] = useState<ConnectionSettings>(settings)
  const [mcpForm, setMcpForm] = useState<McpSettings>(mcpSettings)
  const [showMcpToken, setShowMcpToken] = useState(false)
  const [showMcpConfig, setShowMcpConfig] = useState(false)
  const [mcpBusy, setMcpBusy] = useState(false)
  const [dirs, setDirs] = useState<AppDirs | null>(null)
  const [newStageName, setNewStageName] = useState('')
  const [renamingId, setRenamingId] = useState('')
  const [renameText, setRenameText] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState('')

  useEffect(() => {
    if (!confirmDeleteId) return
    const timer = window.setTimeout(() => setConfirmDeleteId(''), 2500)
    return () => window.clearTimeout(timer)
  }, [confirmDeleteId])

  useEffect(() => {
    setForm(settings)
  }, [settings])

  useEffect(() => {
    setMcpForm(mcpSettings)
  }, [mcpSettings])

  useEffect(() => {
    if (!hasBridge()) return
    void SceneAPI.getPaths()
      .then(setDirs)
      .catch(() => {})
  }, [])

  const bridgeAvailable = hasBridge()
  const wsConnected = status?.wsState === 'connected'
  const wsConnecting = status?.wsState === 'connecting'
  const wsHasError = status?.wsState === 'error'
  const wsPillClass = wsConnected ? 'ok' : wsConnecting ? 'warn' : wsHasError ? 'err' : ''
  const wsPillLabel = formatWsState(status?.wsState)

  const handleConnect = async () => {
    try {
      await ConsoleAPI.connect(form)
    } catch (err) {
      onToast(err instanceof Error ? err.message : '连接请求失败')
    }
  }

  const mcpRunning = Boolean(mcpStatus?.running)
  const mcpHasError = !mcpRunning && Boolean(mcpStatus?.lastError)
  const mcpPillClass = mcpRunning ? 'ok' : mcpHasError ? 'err' : ''
  const mcpPillLabel = mcpRunning
    ? COPY.mcp.running
    : mcpHasError
      ? COPY.mcp.error
      : COPY.mcp.stopped
  const mcpDirty =
    mcpForm.port !== mcpSettings.port ||
    mcpForm.token !== mcpSettings.token ||
    mcpForm.autoStart !== mcpSettings.autoStart
  const mcpEndpoint = mcpStatus?.endpoint || `http://127.0.0.1:${mcpForm.port || 25581}/mcp`

  const buildMcpClientConfig = () => {
    const serverCfg: Record<string, unknown> = {
      type: 'http',
      url: mcpEndpoint,
    }
    const trimmedToken = mcpForm.token.trim()
    if (trimmedToken) {
      serverCfg.headers = {
        Authorization: `Bearer ${trimmedToken}`,
      }
    }
    return JSON.stringify(
      {
        mcpServers: {
          'monokit-console': serverCfg,
        },
      },
      null,
      2,
    )
  }

  const handleSaveMcp = async () => {
    setMcpBusy(true)
    try {
      const saved = await McpAPI.saveSettings({
        ...mcpForm,
        host: '127.0.0.1',
      })
      onMcpSettingsChange(saved)
      setMcpForm(saved)
    } catch (err) {
      onToast(err instanceof Error ? err.message : '保存 MCP 配置失败')
    } finally {
      setMcpBusy(false)
    }
  }

  const handleStartMcp = async () => {
    setMcpBusy(true)
    try {
      if (mcpDirty) {
        const saved = await McpAPI.saveSettings({
          ...mcpForm,
          host: '127.0.0.1',
        })
        onMcpSettingsChange(saved)
        setMcpForm(saved)
      }
      await McpAPI.start()
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'MCP 服务启动失败')
    } finally {
      setMcpBusy(false)
    }
  }

  const handleRestartMcp = async () => {
    setMcpBusy(true)
    try {
      if (mcpDirty) {
        const saved = await McpAPI.saveSettings({
          ...mcpForm,
          host: '127.0.0.1',
        })
        onMcpSettingsChange(saved)
        setMcpForm(saved)
      } else {
        await McpAPI.restart()
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'MCP 服务重启失败')
    } finally {
      setMcpBusy(false)
    }
  }

  const handleStopMcp = async () => {
    setMcpBusy(true)
    try {
      await McpAPI.stop()
    } catch (err) {
      onToast(err instanceof Error ? err.message : '停止 MCP 服务失败')
    } finally {
      setMcpBusy(false)
    }
  }

  const handleGenerateMcpToken = async () => {
    try {
      const tok = await McpAPI.generateToken()
      setMcpForm((prev) => ({ ...prev, token: tok }))
      setShowMcpToken(true)
    } catch (err) {
      onToast(err instanceof Error ? err.message : '生成密钥失败')
    }
  }

  const stages = snapshot?.stages ?? []
  const boundStage = stages.find((s) => s.id === stageId) ?? null
  const onlineStageById = useMemo(() => {
    const map = new Map<string, string>()
    for (const st of stages) {
      if (st.id && st.name) map.set(st.id, st.name)
    }
    return map
  }, [stages])

  const handleCreateStage = async () => {
    const name = newStageName.trim()
    if (!name || !wsConnected || !bridgeAvailable) return
    try {
      const res = await ConsoleAPI.sendOp('stage.create', { name })
      if (!res.ok) {
        onToast(res.message || '创建舞台失败')
        return
      }
      setNewStageName('')
    } catch (err) {
      onToast(err instanceof Error ? err.message : COPY.show.serverOffline)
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
    } catch (err) {
      onToast(err instanceof Error ? err.message : COPY.show.serverOffline)
    }
  }

  const handleDeleteStage = async (id: string) => {
    try {
      const res = await ConsoleAPI.sendOp('stage.delete', { id })
      if (!res.ok) {
        onToast(res.message || '删除舞台失败')
        return
      }
      if (stageId === id) {
        onStageIdChange('')
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : COPY.show.serverOffline)
    }
  }

  const handleDeleteScene = async (name: string) => {
    try {
      await SceneAPI.deleteScene(name)
      onRefreshScenes()
    } catch (err) {
      onToast(err instanceof Error ? err.message : '删除场馆失败')
    }
  }

  const renderDeleteButton = (kind: 'stage' | 'scene', id: string) => {
    const key = `${kind}:${id}`
    const confirming = confirmDeleteId === key
    const action = kind === 'stage' ? COPY.connection.stageDelete : COPY.connection.deleteScene
    const label = confirming ? `确认${action}` : action
    return (
      <button
        type="button"
        className={`mk-btn sm danger ${confirming ? 'confirm' : ''}`}
        disabled={!bridgeAvailable || (kind === 'stage' && !wsConnected)}
        aria-label={label}
        title={label}
        onClick={() => {
          if (!confirming) {
            setConfirmDeleteId(key)
            return
          }
          setConfirmDeleteId('')
          if (kind === 'stage') void handleDeleteStage(id)
          else void handleDeleteScene(id)
        }}
      >
        <Trash2 size={12} strokeWidth={1.5} />
        {confirming && <span>确认删除</span>}
      </button>
    )
  }

  return (
    <div className="mk-conn-page">
      <div className="mk-conn-column">
        <section className="mk-conn-module">
          <div className="mk-section-title">
            <span>{COPY.connection.wsTitle}</span>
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
              placeholder="访问密钥"
            />
          </label>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 120px', gap: 8 }}>
            <label className="mk-slider-row">
              <span className="mk-slider-label">{COPY.connection.udpHost}</span>
              <input
                className="mk-input tabular"
                value={form.udpHost}
                onChange={(e) => setForm({ ...form, udpHost: e.target.value })}
                placeholder="127.0.0.1"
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

          <RingToggle
            label={COPY.connection.autoConnect}
            checked={form.autoConnect}
            onChange={(autoConnect) => setForm({ ...form, autoConnect })}
          />

          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="mk-btn primary" disabled={!bridgeAvailable} onClick={handleConnect}>
              <Plug size={14} strokeWidth={1.5} />
              {COPY.connection.connect}
            </button>
            {(wsConnected || wsConnecting || wsHasError) && (
              <button
                type="button"
                className="mk-btn danger"
                disabled={!bridgeAvailable}
                onClick={() => void ConsoleAPI.disconnect()}
              >
                <Unplug size={14} strokeWidth={1.5} />
                {COPY.connection.disconnect}
              </button>
            )}
          </div>

          <div className="mk-section-title">
            <span>{COPY.connection.diagTitle}</span>
          </div>
          <dl className="mk-stat-strip">
            <div><dt>WS 状态</dt><dd className="tabular">{wsPillLabel}</dd></div>
            <div><dt>UDP 链路</dt><dd className="tabular">{formatUdpState(status?.udpState)}</dd></div>
            <div><dt>UDP 往返</dt><dd className="tabular">{status?.udpRttMs ?? 0} ms</dd></div>
            <div><dt>在线灯具</dt><dd className="tabular">{snapshot?.fixtures?.length ?? 0} 盏</dd></div>
            <div><dt>协议版本</dt><dd className="tabular">{status?.udpExtended ? '扩展 106 B' : '标准'}</dd></div>
            <div><dt>快照版本</dt><dd className="tabular">rev {snapshot?.revision ?? 0}</dd></div>
            <div><dt>会话 ID</dt><dd className="tabular">{status?.sessionId || '-'}</dd></div>
            <div><dt>UDP 端点</dt><dd className="tabular">{status?.udpEndpoint || '-'}</dd></div>
          </dl>
        </section>

        <section className="mk-conn-module">
          <div className="mk-section-title">
            <span>{COPY.connection.stagesTitle}</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span className="mk-pill" title={boundStage?.name}>
                <span style={{ maxWidth: '12em', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {boundStage ? boundStage.name : COPY.console.stageAll}
                </span>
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
              aria-label="舞台名称"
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
              className="mk-btn sm"
              disabled={!bridgeAvailable || !wsConnected || !newStageName.trim()}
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
            <div className="mk-conn-queue">
              {stages.map((st, index) => {
                const isBound = stageId === st.id
                const isRenaming = renamingId === st.id
                return (
                  <div key={st.id} className={`mk-stage-row ${isBound ? 'active' : ''}`}>
                    <span className="mk-queue-index tabular">{String(index + 1).padStart(2, '0')}</span>
                    {isRenaming ? (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1, minWidth: 0 }}>
                        <input
                          autoFocus
                          className="mk-input"
                          aria-label="舞台名称"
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
                          aria-label="保存名称"
                          onClick={() => void handleRenameStage(st.id)}
                        >
                          <Check size={12} strokeWidth={2} />
                        </button>
                        <button
                          type="button"
                          className="mk-btn sm"
                          aria-label="取消重命名"
                          onClick={() => setRenamingId('')}
                        >
                          <X size={12} strokeWidth={1.75} />
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="mk-queue-info">
                          <div>{st.name}</div>
                          <div className="tabular">
                            {st.fixtures} 盏灯{snapshot?.pyroAvailable && ` · ${st.pyroDevices ?? 0} 台烟火`}
                          </div>
                        </div>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button
                            type="button"
                            className={`mk-btn sm ${isBound ? 'active' : ''}`}
                            aria-pressed={isBound}
                            onClick={() => onStageIdChange(isBound ? '' : st.id)}
                          >
                            {isBound ? COPY.connection.stageBound : COPY.connection.stageBind}
                          </button>
                          <button
                            type="button"
                            className="mk-btn sm"
                            disabled={!bridgeAvailable || !wsConnected}
                            aria-label={COPY.connection.stageRename}
                            onClick={() => {
                              setRenamingId(st.id)
                              setRenameText(st.name)
                            }}
                          >
                            <Pencil size={12} strokeWidth={1.5} />
                          </button>
                          {renderDeleteButton('stage', st.id)}
                        </div>
                      </>
                    )}
                  </div>
                )
              })}
            </div>
          )}
          {snapshot?.pyroAvailable && (snapshot.pyroDevices?.some((d) => !d.stageId) ?? false) && (
            <div className="mk-pyro-unbound-summary tabular">
              另有 {snapshot.pyroDevices?.filter((d) => !d.stageId).length ?? 0} 台未绑定舞台的旧版烟火（可在控制台「{COPY.pyro.domain}」中查看）
            </div>
          )}
        </section>
      </div>

      <div className="mk-conn-column">
        <section className="mk-conn-module">
          <div className="mk-section-title">
            <span>{COPY.mcp.title}</span>
            <span className={`mk-pill ${mcpPillClass}`}>
              <span className="mk-dot" />
              {mcpPillLabel}
            </span>
          </div>

          {mcpHasError && mcpStatus?.lastError && (
            <div className="mk-error-box tabular" role="alert">
              <AlertCircle size={14} strokeWidth={1.75} className="mk-error-box-icon" />
              <span className="mk-error-box-text">{mcpStatus.lastError}</span>
            </div>
          )}

          <div className="mk-slider-row">
            <label className="mk-slider-label" htmlFor="mk-mcp-endpoint">{COPY.mcp.endpoint}</label>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                id="mk-mcp-endpoint"
                className="mk-input tabular"
                value={mcpEndpoint}
                readOnly
                style={{ flex: 1, userSelect: 'text' }}
              />
              <CopyButton label={COPY.mcp.copyEndpoint} getText={() => mcpEndpoint} onError={onToast} />
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 120px', gap: 8 }}>
            <label className="mk-slider-row">
              <span className="mk-slider-label">
                <span>{COPY.mcp.host}</span>
                <span style={{ color: 'var(--text-muted)' }}>{COPY.mcp.localOnly}</span>
              </span>
              <input className="mk-input tabular" value="127.0.0.1" readOnly disabled />
            </label>
            <label className="mk-slider-row">
              <span className="mk-slider-label">{COPY.mcp.port}</span>
              <input
                className="mk-input tabular"
                type="number"
                min={1024}
                max={65535}
                value={mcpForm.port}
                onChange={(e) =>
                  setMcpForm({ ...mcpForm, port: Number(e.target.value) || 25581 })
                }
              />
            </label>
          </div>

          <div className="mk-slider-row">
            <label className="mk-slider-label" htmlFor="mk-mcp-token">{COPY.mcp.token}</label>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                id="mk-mcp-token"
                className="mk-input tabular"
                type={showMcpToken ? 'text' : 'password'}
                value={mcpForm.token}
                onChange={(e) => setMcpForm({ ...mcpForm, token: e.target.value })}
                placeholder={COPY.mcp.tokenPlaceholder}
                style={{ flex: 1 }}
              />
              <button
                type="button"
                className="mk-btn sm"
                title={showMcpToken ? '隐藏密钥' : '显示密钥'}
                onClick={() => setShowMcpToken((v) => !v)}
              >
                {showMcpToken ? <EyeOff size={13} strokeWidth={1.5} /> : <Eye size={13} strokeWidth={1.5} />}
              </button>
              <button
                type="button"
                className="mk-btn sm"
                disabled={!bridgeAvailable}
                onClick={() => void handleGenerateMcpToken()}
              >
                <KeyRound size={13} strokeWidth={1.5} />
                {COPY.mcp.generateToken}
              </button>
              {mcpForm.token && (
                <button
                  type="button"
                  className="mk-btn sm"
                  onClick={() => setMcpForm({ ...mcpForm, token: '' })}
                >
                  {COPY.mcp.clearToken}
                </button>
              )}
            </div>
          </div>

          <RingToggle
            label={COPY.mcp.autoStart}
            checked={mcpForm.autoStart}
            onChange={(autoStart) => setMcpForm({ ...mcpForm, autoStart })}
          />

          <div style={{ display: 'flex', gap: 8 }}>
            {!mcpRunning ? (
              <>
                <button
                  type="button"
                  className="mk-btn primary"
                  disabled={!bridgeAvailable || mcpBusy}
                  onClick={() => void handleStartMcp()}
                >
                  <Play size={14} strokeWidth={1.5} />
                  {COPY.mcp.start}
                </button>
                {mcpDirty && (
                  <button
                    type="button"
                    className="mk-btn"
                    disabled={!bridgeAvailable || mcpBusy}
                    onClick={() => void handleSaveMcp()}
                  >
                    {COPY.mcp.save}
                  </button>
                )}
              </>
            ) : (
              <>
                <button
                  type="button"
                  className={`mk-btn ${mcpDirty ? 'primary' : ''}`}
                  disabled={!bridgeAvailable || mcpBusy}
                  onClick={() => void handleRestartMcp()}
                >
                  <RotateCw size={14} strokeWidth={1.5} />
                  {mcpDirty ? COPY.mcp.applyRestart : COPY.mcp.restart}
                </button>
                <button
                  type="button"
                  className="mk-btn danger"
                  disabled={!bridgeAvailable || mcpBusy}
                  onClick={() => void handleStopMcp()}
                >
                  <Square size={13} strokeWidth={1.5} />
                  {COPY.mcp.stop}
                </button>
              </>
            )}
          </div>

          <div className="mk-section-title">
            <span>MCP 运行指标</span>
          </div>
          <dl className="mk-stat-strip">
            <div><dt>可用工具</dt><dd className="tabular">{mcpStatus?.toolCount ?? 0} 个</dd></div>
            <div><dt>活跃会话</dt><dd className="tabular">{mcpStatus?.activeSessions ?? 0}</dd></div>
            <div><dt>累计请求</dt><dd className="tabular">{mcpStatus?.requestCount ?? 0}</dd></div>
            <div><dt>鉴权模式</dt><dd className="tabular">{mcpStatus?.authEnabled ? 'Bearer Token' : '无'}</dd></div>
          </dl>

          <div style={{ display: 'flex', gap: 8 }}>
            <CopyButton label={COPY.mcp.copyConfig} getText={buildMcpClientConfig} onError={onToast} />
            <button
              type="button"
              className="mk-btn sm"
              aria-expanded={showMcpConfig}
              onClick={() => setShowMcpConfig((v) => !v)}
            >
              {showMcpConfig ? <ChevronUp size={13} strokeWidth={1.5} /> : <ChevronDown size={13} strokeWidth={1.5} />}
              {COPY.mcp.showConfig}
            </button>
          </div>

          {showMcpConfig && (
            <pre className="mk-code-block tabular">{buildMcpClientConfig()}</pre>
          )}
        </section>

        <section className="mk-conn-module">
          <div className="mk-section-title">
            <span>{COPY.connection.scenesTitle}</span>
            <div style={{ display: 'flex', gap: 6 }}>
              <button type="button" className="mk-btn sm" disabled={!bridgeAvailable} onClick={onRefreshScenes}>
                <RefreshCw size={13} strokeWidth={1.5} />
                刷新
              </button>
              <button type="button" className="mk-btn sm" disabled={!bridgeAvailable} onClick={() => void SceneAPI.openScenesDir()}>
                <FolderOpen size={13} strokeWidth={1.5} />
                {COPY.connection.openDir}
              </button>
            </div>
          </div>
          {dirs && (
            <div className="mk-conn-path tabular">
              场馆目录 {dirs.ScenesDir}
            </div>
          )}

          {scenes.length === 0 ? (
            <div style={{ padding: '12px 4px', color: 'var(--text-secondary)', fontSize: 12.5 }}>
              {COPY.connection.noScenes}
            </div>
          ) : (
            <div className="mk-conn-queue">
              {scenes.map((sc, index) => {
                const stageLabel = getSceneStageLabel(sc, onlineStageById)
                const isCurrentStageScene = Boolean(stageId && sceneMatchesStage(sc, stageId))
                return (
                <div
                  key={sc.name}
                  className={`mk-scene-row ${activeSceneName === sc.name ? 'active' : ''}`}
                >
                  <span className="mk-queue-index tabular">{String(index + 1).padStart(2, '0')}</span>
                  <div className="mk-queue-info">
                    <div className="mk-scene-row-head">
                      <span className="mk-project-row-name">{sc.name}</span>
                      <span className={`mk-project-tag ${isCurrentStageScene ? 'ok' : ''}`}>
                        {stageLabel}
                      </span>
                    </div>
                    <div className="tabular">
                      {sc.dimension} · {sc.size.x}×{sc.size.y}×{sc.size.z} · {sc.blockCount} 方块 · {sc.fixtureCount} 盏 · {sc.trussCount} 桁架
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      className={`mk-btn sm ${activeSceneName === sc.name ? 'active' : ''}`}
                      disabled={!bridgeAvailable}
                      onClick={() => onLoadScene(sc.name)}
                    >
                      <Play size={12} strokeWidth={1.5} />
                      {COPY.connection.loadScene}
                    </button>
                    {renderDeleteButton('scene', sc.name)}
                  </div>
                </div>
                )
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  )
})

import { useState } from 'react'
import { ConsoleAPI, hasBridge } from '../bridge/mygo'
import { COPY } from '../copy/strings'
import type { PlayerPos } from '../types/monokit'
import './pyro.css'

interface PyroBinderProps {
  stageId: string
  players: PlayerPos[]
  onToast: (message: string) => void
}

export function PyroBinder({ stageId, players, onToast }: PyroBinderProps) {
  const [selected, setSelected] = useState('')
  const [busy, setBusy] = useState(false)
  const player = players.some(({ id }) => id === selected) ? selected : ''

  const giveBinder = async () => {
    setBusy(true)
    try {
      const result = await ConsoleAPI.sendOp('pyro.giveBinder', { stageId, player })
      onToast(result.ok ? `已向 ${player} 发放烟火绑定器` : result.message || '发放烟火绑定器失败')
    } catch (error) {
      onToast(error instanceof Error ? error.message : COPY.show.serverOffline)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mk-pyro-binder">
      <select
        className="mk-select"
        aria-label={COPY.pyro.player}
        value={player}
        disabled={busy || !players.length}
        onChange={(event) => setSelected(event.target.value)}
      >
        <option value="">{players.length ? COPY.pyro.player : COPY.pyro.noPlayers}</option>
        {players.map(({ id }) => <option key={id} value={id}>{id}</option>)}
      </select>
      <button
        type="button"
        className="mk-btn sm"
        disabled={!stageId || !player || !hasBridge() || busy}
        onClick={giveBinder}
      >
        {COPY.pyro.giveBinder}
      </button>
    </div>
  )
}

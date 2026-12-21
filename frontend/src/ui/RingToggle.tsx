interface RingToggleProps {
  checked: boolean
  onChange: (checked: boolean) => void
  label: string
  disabled?: boolean
}

export function RingToggle({ checked, onChange, label, disabled }: RingToggleProps) {
  return (
    <button
      type="button"
      className="mk-ring-toggle"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span>{label}</span>
      <span className="tabular" aria-hidden="true">{checked ? 'ON' : 'OFF'}</span>
      <span className="mk-ring" aria-hidden="true" />
    </button>
  )
}

const signals = {
  ok: '#4CC38A',
  cyan: '#52C4FF',
  waveformCoral: '#D96846',
} as const

export const colors = {
  dark: {
    canvas: '#0C0C0C',
    deck: '#151515',
    key: '#262422',
    keyPress: '#33302D',
    hairline: '#3B3634',
    hairlineSubtle: '#242120',
    hairlineStrong: '#544E4B',
    ink: '#F5F2EC',
    secondary: '#A39C93',
    tertiary: '#6B655E',
    marking: '#FFE50A',
    markingInk: '#0C0C0C',
    warning: '#E5484D',
    waveform: '#8F887F',
    tape: '#1E1C1A',
    ...signals,
  },
  light: {
    canvas: '#EFEBE4',
    deck: '#E3DED5',
    key: '#FFFFFF',
    keyPress: '#D8D2C9',
    hairline: '#CFC8BD',
    hairlineSubtle: '#DAD4CB',
    hairlineStrong: '#B5ADA1',
    ink: '#151313',
    secondary: '#5F564E',
    tertiary: '#958C82',
    marking: '#B88A00',
    markingInk: '#FFFFFF',
    warning: '#D93D42',
    waveform: '#706860',
    tape: '#F8F5EF',
    ...signals,
  },
} as const

export function getThemeColors() {
  return document.documentElement.dataset.theme === 'light' ? colors.light : colors.dark
}

export const stageColors = {
  background: 0x0c0c0c,
  selection: 0xffe50a,
} as const

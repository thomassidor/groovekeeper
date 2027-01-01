// Generated from tokens.json by packages/design/build.mjs. Do not edit.
// Sizes are pixels, durations are milliseconds.

export const tokens = {
  color: {
    ground: {
      base: '#0E0F11',
      panel: '#15171A',
      raised: '#1F2226',
      sunken: '#090A0B',
    },
    text: {
      primary: '#F2F4F5',
      muted: '#A4ACB4',
      onSignal: '#141B00',
      onLight: '#0E0F11',
    },
    light: {
      ground: '#FFFFFF',
    },
    line: {
      divider: '#2C3036',
      faint: '#1C1F23',
      outline: '#767E87',
      focus: '#F2F4F5',
    },
    signal: {
      default: '#C8F23A',
    },
    accent: {
      default: '#9486FF',
    },
    status: {
      ok: '#56D3A8',
      warn: '#FFB340',
      danger: '#FF6A62',
    },
    track: {
      '10': '#B2C5FF',
      '11': '#C59CFC',
      '12': '#9E6CA7',
      '01': '#FDB0B5',
      '02': '#E27469',
      '03': '#FA9A61',
      '04': '#B86E1D',
      '05': '#B9940C',
      '06': '#8DBF88',
      '07': '#71D7D3',
      '08': '#00B5D6',
      '09': '#5485CC',
      neutral: '#8F979F',
    },
    clip: {
      '10': '#323746',
      '11': '#362D45',
      '12': '#2D2230',
      '01': '#443234',
      '02': '#3D2322',
      '03': '#432D20',
      '04': '#33220F',
      '05': '#332B0B',
      '06': '#293529',
      '07': '#223B3B',
      '08': '#07333C',
      '09': '#1B2839',
      neutral: '#292C2F',
    },
    audio: {
      automation: '#F2F4F5',
      before: '#A4ACB4',
      after: '#F2F4F5',
      playhead: '#F2F4F5',
      meterLevel: '#56D3A8',
      meterHot: '#FFB340',
      meterClip: '#FF6A62',
      meterMark: '#767E87',
    },
  },
  opacity: {
    busWave: 0.8,
    measure: 0.07,
    energy: 0.14,
    band: 0.16,
    live: 0.34,
    scrim: 0.72,
  },
  font: {
    family: {
      text: '\'Space Grotesk\', system-ui, sans-serif',
      data: '\'Space Mono\', ui-monospace, monospace',
    },
    size: {
      label: 11,
      small: 12,
      body: 13,
      title: 16,
      head: 20,
      screen: 28,
      display: 40,
    },
    weight: {
      regular: 400,
      medium: 500,
      strong: 600,
      bold: 700,
    },
    line: {
      tight: 1.15,
      text: 1.4,
    },
    tracking: {
      label: '0.03em',
      title: '-0.01em',
    },
  },
  space: {
    '1': 2,
    '2': 4,
    '3': 8,
    '4': 12,
    '5': 16,
    '6': 24,
    '7': 32,
    '8': 48,
  },
  radius: {
    none: 0,
  },
  border: {
    thin: 1,
    thick: 2,
  },
  size: {
    control: 30,
    controlSmall: 20,
    icon: 16,
    sign: 14,
    bracket: 10,
    hit: 24,
  },
  layout: {
    compact: {
      window: [1280, 800],
      topBar: 52,
      agentPanel: 344,
      trackHeader: 224,
      detailPanel: 236,
      ruler: 44,
      energy: 24,
      row: 33,
    },
    wide: {
      window: [1920, 1080],
      topBar: 56,
      agentPanel: 420,
      trackHeader: 264,
      detailPanel: 300,
      ruler: 48,
      energy: 24,
      row: 48,
    },
  },
  motion: {
    duration: {
      instant: 0,
      fast: 90,
      base: 160,
      slow: 280,
      pulse: 1800,
    },
    easing: {
      standard: 'cubic-bezier(0.2, 0, 0, 1)',
      step: 'steps(2, jump-none)',
    },
  },
} as const;

export type Tokens = typeof tokens;
export type TrackColour = keyof Tokens['color']['track'];

// The CSS variable that carries a token, for example cssVar('color.signal.default').
export const cssVar = (path: string): string =>
  `var(--gk-${path.split('.').map((part) => part.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)).join('-')})`;

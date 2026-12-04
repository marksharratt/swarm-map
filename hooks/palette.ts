// Drawing tokens, in the spirit of lot-map: a near-black ground, bone text,
// amber for activity, teal for memory and finished agents, red for faults.

export const DARK = {
  ground: '#0a0c11',
  raised: '#12151c',
  line: '#272c36',
  spoke: '#1a1e27',
  bone: '#ebe6dc',
  ash: '#9ba1ab',
  // Lifted from #6b7280, which fell under 4.5:1 for small text on the pop-ups.
  dim: '#7d8593',
  accent: '#e1ac6e',
  hot: '#f0c595',
  red: '#e8654f',
  teal: '#62c7ba',
  tealHot: '#a5e6dc',
  trail: '#ebe6dd',
} as const

export const LIGHT: Record<keyof typeof DARK, string> = {
  ground: '#f5f2ea',
  raised: '#ffffff',
  line: '#cfc9bc',
  spoke: '#e3ded2',
  bone: '#1f2228',
  ash: '#5f6570',
  dim: '#666b74',
  accent: '#93591a',
  hot: '#8f560f',
  red: '#c5402b',
  teal: '#14746b',
  tealHot: '#136a62',
  trail: '#9c978b',
}

export type Token = keyof typeof DARK

/** A CSS variable reference, so one SVG serves both themes. */
export const c = (t: Token): string => `var(--${t})`

/** The style block that defines every token for dark, and light by media query. */
export function themeStyle(): string {
  const vars = (p: Record<string, string>) =>
    Object.entries(p)
      .map(([k, v]) => `--${k}:${v}`)
      .join(';')
  return (
    `svg{${vars(DARK)}}` +
    `@media (prefers-color-scheme: light){svg{${vars(LIGHT)}}}` +
    `text{font-family:"SF Mono",ui-monospace,Menlo,monospace}` +
    `@media (prefers-reduced-motion: reduce){animate,animateMotion,animateTransform{display:none}}`
  )
}

/**
 * The host app's own theme colours for pane text and bars, so they read in
 * light and dark alike. The map's SVG uses the tokens above instead.
 */
export const HOST = {
  red: 'error',
  accent: 'warning',
  hot: 'claude',
  teal: 'success',
  ash: 'inactive',
  line: 'subtle',
} as const

/** Context fill colour band: ash under 70%, amber to 89%, red from 90%. */
export function fillTone(pct: number): Token {
  if (pct >= 90) return 'red'
  if (pct >= 70) return 'accent'
  return 'ash'
}

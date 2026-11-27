import type { Extension } from '@codemirror/state'
import {
  defineTheme,
  type SyntaxRoles,
  type ThemeDefinition,
  type UiPalette,
} from '@fsegurai/codemirror-theme-core'

/**
 * CodeMirror theme driven entirely by the host app's CSS custom properties.
 *
 * The host pushes its resolved palette onto every pane root, so the `var(--…)`
 * references below resolve against the active app theme (and any user color
 * overrides) without recreating the editor. Only the semantic app tokens are
 * used; hues are mixed from them so syntax stays distinct while still matching
 * the app's palette.
 *
 * `--success` / `--warning` are not defined by every theme variant, so those
 * two tokens carry fixed fallbacks that stay legible on light and dark palettes.
 */

const app = {
  background: 'var(--pane, var(--background))',
  foreground: 'var(--foreground)',
  muted: 'var(--muted-foreground)',
  surface: 'var(--card)',
  border: 'var(--border)',
  accent: 'var(--primary)',
  accentForeground: 'var(--primary-foreground)',
  hover: 'var(--accent)',
  hoverForeground: 'var(--accent-foreground)',
  error: 'var(--destructive)',
  warning: 'var(--warning, #d29922)',
  success: 'var(--success, #2ea043)',
} as const

const mix = (token: string, percent: number) => `color-mix(in srgb, ${token} ${percent}%, transparent)`

const syntax = {
  keyword: app.accent,
  string: `color-mix(in srgb, ${app.accent} 45%, ${app.foreground})`,
  number: app.warning,
  function: `color-mix(in srgb, ${app.accent} 30%, ${app.error})`,
  type: app.error,
  property: `color-mix(in srgb, ${app.accent} 70%, ${app.foreground})`,
  tag: app.error,
  attribute: `color-mix(in srgb, ${app.accent} 45%, ${app.error})`,
  comment: app.muted,
} as const

function ui(): UiPalette {
  return {
    background: app.background,
    foreground: app.foreground,
    border: 'none',
    cursor: app.accent,
    cursorWidth: '2px',
    cursorShadow: 'none',
    fatCursor: { background: mix(app.accent, 60), border: 'none' },
    selection: mix(app.accent, 30),
    selectionInactive: mix(app.accent, 20),
    selectionForeground: null,
    selectionOutline: 'none',
    activeLine: mix(app.accent, 7),
    activeLineBorder: { left: 'none', right: 'none' },
    ghostText: app.muted,
    ghostTextOpacity: '0.5',
    specialChar: app.error,
    focusRing: `0 0 0 2px ${app.background}, 0 0 0 4px ${app.accent}`,
    outlineWidth: '1px',
    searchMatch: {
      background: mix(app.accent, 22),
      outline: app.accent,
      foreground: app.foreground,
      shadow: 'none',
      selectedBackground: app.accent,
      selectedForeground: app.accentForeground,
      selectedOutline: `1px solid ${app.accent}`,
      selectedShadow: 'none',
    },
    selectionMatch: {
      background: mix(app.accent, 18),
      outline: mix(app.accent, 40),
    },
    matchingBracket: {
      background: mix(app.accent, 15),
      outline: app.accent,
      shadow: 'none',
    },
    nonMatchingBracket: {
      background: mix(app.error, 15),
      outline: app.error,
    },
    panel: {
      background: app.surface,
      foreground: app.foreground,
      border: app.border,
      borderWidth: '1px',
      outline: 'none',
      shadow: 'none',
      buttonBackground: app.surface,
      buttonForeground: app.foreground,
      buttonBorder: `1px solid ${app.border}`,
      buttonHoverBackground: app.hover,
      buttonHoverForeground: app.hoverForeground,
      buttonHoverBorder: `1px solid ${app.accent}`,
      buttonHoverShadow: 'none',
      inputBackground: app.background,
      inputBorder: `1px solid ${app.border}`,
    },
    gutter: {
      background: app.background,
      foreground: app.muted,
      border: app.border,
      activeBackground: mix(app.accent, 7),
      activeForeground: app.foreground,
      activeFontWeight: '600',
      activeBorder: 'none',
      foldHover: app.foreground,
    },
    foldPlaceholder: {
      background: app.surface,
      foreground: app.muted,
      border: app.border,
      borderStyle: 'dotted',
    },
    tooltip: {
      background: app.surface,
      foreground: app.foreground,
      border: app.border,
      shadow: '0 2px 8px rgba(0, 0, 0, 0.3)',
      listBackground: app.surface,
      listBorder: 'none',
      hoverBackground: mix(app.accent, 10),
      selectedBackground: mix(app.accent, 25),
      selectedForeground: app.foreground,
      selectedBorder: 'none',
      icon: app.muted,
      detail: app.muted,
    },
    diff: {
      insertedBackground: mix(app.success, 15),
      insertedForeground: app.success,
      insertedBorder: `1px solid ${mix(app.success, 30)}`,
      deletedBackground: mix(app.error, 15),
      deletedForeground: app.error,
      deletedBorder: `1px solid ${mix(app.error, 30)}`,
    },
    diagnostic: {
      error: app.error,
      warning: app.warning,
      info: app.accent,
      hint: app.accent,
      errorBackground: 'transparent',
      warningBackground: 'transparent',
      infoBackground: 'transparent',
      borderWidth: '3px',
      underlineWidth: '2px',
    },
    scrollbar: {
      track: app.background,
      trackBorder: 'none',
      thumb: app.border,
      thumbBorder: `3px solid ${app.background}`,
      thumbHover: app.muted,
      thumbHoverShadow: 'none',
    },
    merge: {
      backgroundColor: app.surface,
      borderColor: app.border,
      buttonColor: app.foreground,
      buttonHoverColor: app.hover,
    },
  }
}

function roles(): SyntaxRoles {
  return {
    keyword: { color: syntax.keyword, fontWeight: '600' },
    definitionKeyword: { color: syntax.keyword },
    modifier: { color: syntax.type, fontStyle: 'italic' },
    functionDefinition: { color: syntax.function },
    operator: { color: app.foreground },
    punctuation: { color: app.muted },
    name: { color: app.foreground },
    function: { color: syntax.function },
    self: { color: syntax.type },
    label: { color: syntax.attribute },
    property: { color: syntax.property, fontStyle: 'normal' },
    type: { color: syntax.type },
    typeDefinition: { color: syntax.type, fontWeight: 'bold' },
    className: { color: syntax.function },
    namespace: { color: syntax.property, fontStyle: 'italic' },
    tag: { color: syntax.tag },
    attribute: { color: syntax.attribute },
    content: { color: app.foreground },
    string: { color: syntax.string },
    number: { color: syntax.number },
    constant: { color: syntax.number },
    comment: { fontStyle: 'italic', color: syntax.comment },
    meta: { color: syntax.comment },
    processingInstruction: { color: syntax.keyword },
    annotation: { color: app.error, fontStyle: 'italic' },
    heading: { fontWeight: 'bold', color: syntax.keyword },
    headingLevel: { color: syntax.keyword },
    quote: { color: syntax.comment },
    monospace: { color: app.foreground },
    contentSeparator: { color: syntax.property },
    link: {
      color: app.accent,
      fontWeight: '500',
      textDecoration: 'underline',
      textUnderlinePosition: 'under',
    },
    url: { color: app.accent, textDecoration: 'underline', textUnderlineOffset: '2px' },
    emphasis: { fontStyle: 'italic', color: syntax.string },
    strong: { fontWeight: 'bold', color: syntax.keyword },
    strikethrough: { color: app.error, textDecoration: 'line-through' },
    invalid: {
      color: app.foreground,
      textDecoration: 'underline wavy',
      borderBottom: `1px wavy ${app.error}`,
    },
    inserted: { color: app.success },
    deleted: { color: app.error },
    changed: { color: app.warning },
  }
}

const cache = new Map<'dark' | 'light', Extension>()

/** Full editor theme (chrome + syntax) for the given app color scheme. */
export function editorTheme(mode: 'dark' | 'light'): Extension {
  const cached = cache.get(mode)
  if (cached) return cached

  const definition: ThemeDefinition = {
    name: `App ${mode === 'dark' ? 'Dark' : 'Light'}`,
    dark: mode === 'dark',
    ui: ui(),
    syntax: roles(),
  }
  const extension = defineTheme(definition).extension
  cache.set(mode, extension)
  return extension
}

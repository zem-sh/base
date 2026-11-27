import { useEffect, useRef } from 'react'
import { Compartment, EditorState, type Extension } from '@codemirror/state'
import { lineNumbers, EditorView, keymap } from '@codemirror/view'
import { languages } from '@codemirror/language-data'
import { MergeView, unifiedMergeView, goToNextChunk, goToPreviousChunk } from '@codemirror/merge'
import { editorTheme } from '../../../../editor-theme'

// @codemirror/merge embeds its styles (cm-mergeView, cm-changedLine, …) in the
// bundle itself — no separate stylesheet import needed.

export interface DiffViewSettings {
  layout: 'stacked' | 'split'
  showLineNumbers: boolean
  wordWrap: boolean
  showBackground: boolean
  indicatorStyle: 'bars' | 'classic' | 'none'
}

interface CodemirrorDiffProps {
  oldContent: string | null
  newContent: string | null
  filePath: string
  settings: DiffViewSettings
  mode: 'dark' | 'light'
}

// ── Syntax highlighting (dark/light, matching the app theme) ────────────────

// ── Language detection (from file name/extension) ───────────────────────────

function languageForPath(filePath: string) {
  const name = (filePath.split('/').pop() ?? filePath).toLowerCase()
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : ''
  return (
    languages.find(
      (lang) =>
        lang.name.toLowerCase() === name ||
        lang.alias?.some((a) => a.toLowerCase() === name) ||
        lang.extensions?.some((e) => e.toLowerCase() === ext),
    ) ?? undefined
  )
}

// ── Editor extensions ───────────────────────────────────────────────────────

function editorExtensions(opts: {
  settings: DiffViewSettings
  languageComp: Compartment
  mode: 'dark' | 'light'
}): Extension[] {
  const { settings, languageComp, mode } = opts
  return [
    EditorState.readOnly.of(true),
    EditorView.editable.of(false),
    ...(settings.showLineNumbers ? [lineNumbers()] : []),
    ...(settings.wordWrap ? [EditorView.lineWrapping] : []),
    languageComp.of([]),
    editorTheme(mode),
    keymap.of([
      { key: 'Mod-g', run: goToNextChunk },
      { key: 'Mod-Shift-g', run: goToPreviousChunk },
    ]),
    EditorView.theme({
      '&': { height: '100%', fontSize: '12px' },
      '.cm-scroller': {
        overflow: 'auto',
        fontFamily: 'var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)',
        lineHeight: '1.55',
      },
      '.cm-content': { padding: '8px 0', lineHeight: '1.55', caretColor: 'transparent' },
      '.cm-cursor': { borderLeftColor: 'transparent' },
      '.cm-mergeView': { height: '100%' },
      '.cm-mergeViewEditors': { height: '100%' },
    }),
  ]
}

function mergeOptions(settings: DiffViewSettings) {
  return {
    gutter: settings.indicatorStyle !== 'none',
    highlightChanges: settings.showBackground || settings.indicatorStyle === 'classic',
    collapseUnchanged: { margin: 3, minSize: 4 },
  }
}

// ── Component ───────────────────────────────────────────────────────────────

export function CodemirrorDiff({ oldContent, newContent, filePath, settings, mode }: CodemirrorDiffProps) {
  const parentRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const parent = parentRef.current
    if (!parent) return

    const languageComp = new Compartment()
    const extensions = editorExtensions({ settings, languageComp, mode })
    const editors: EditorView[] = []
    let view: MergeView | EditorView | null = null

    if (settings.layout === 'split') {
      view = new MergeView({
        parent,
        a: { doc: oldContent ?? '', extensions },
        b: { doc: newContent ?? '', extensions },
        ...mergeOptions(settings),
      })
      editors.push(view.a, view.b)
    } else {
      view = new EditorView({
        parent,
        doc: newContent ?? '',
        extensions: [
          ...extensions,
          unifiedMergeView({
            original: oldContent ?? '',
            mergeControls: false,
            ...mergeOptions(settings),
          }),
        ],
      })
      editors.push(view)
    }

    let cancelled = false
    const language = languageForPath(filePath)
    if (language) {
      language
        .load()
        .then((extension) => {
          if (cancelled) return
          for (const editor of editors) {
            if (!editor.dom.isConnected) continue
            editor.dispatch({ effects: languageComp.reconfigure(extension) })
          }
        })
        .catch(() => {})
    }

    return () => {
      cancelled = true
      view?.destroy()
    }
  }, [oldContent, newContent, filePath, settings, mode])

  return <div ref={parentRef} className="h-full overflow-auto" />
}

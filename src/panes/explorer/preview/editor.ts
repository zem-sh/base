import { Annotation, Compartment, EditorState } from '@codemirror/state'
import { useEffect, useMemo, useRef, type RefObject } from 'react'
import { languages } from '@codemirror/language-data'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { EditorView, keymap } from '@codemirror/view'
import { vim, Vim } from '@replit/codemirror-vim'
import { autoCloseInputHandler } from './auto-close'
import { editorTheme } from '../../../editor-theme'

const externalUpdate = Annotation.define<boolean>()

function languageDescription(language: string) {
  const normalized = language.toLowerCase()
  return languages.find(lang =>
    lang.name.toLowerCase() === normalized || lang.alias?.some(alias => alias.toLowerCase() === normalized),
  )
}

export function useCodeEditor(
  parentRef: RefObject<HTMLDivElement | null>,
  value: string,
  language: string,
  editable: boolean,
  onChange: (value: string) => void,
  onSave?: () => void,
  onClose?: () => void,
  mode: 'dark' | 'light' = 'dark',
) {
  const viewRef = useRef<EditorView | null>(null)
  const languageCompartmentRef = useRef(new Compartment())
  const vimCompartmentRef = useRef(new Compartment())
  const autoCloseCompartmentRef = useRef(new Compartment())
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const onSaveRef = useRef(onSave)
  onSaveRef.current = onSave
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  const extensions = useMemo(() => [
    vimCompartmentRef.current.of(editable ? vim() : []),
    autoCloseCompartmentRef.current.of(editable ? autoCloseInputHandler : []),
    history(),
    keymap.of([...defaultKeymap, ...historyKeymap]),
    editorTheme(mode),
    EditorView.lineWrapping,
    EditorView.editable.of(editable),
    languageCompartmentRef.current.of([]),
    EditorView.domEventHandlers({
      keydown: (event, view) => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
          event.preventDefault()
          onSaveRef.current?.()
          return true
        }
        // Escape in vim normal mode closes the preview.
        // In insert/visual mode, vim handles Escape itself (don't close).
        if (event.key === 'Escape') {
          try {
            const gs = (Vim as any).getVimGlobalState_?.()
            const vimMode = gs?.mode
            if (!vimMode || vimMode === 'normal') {
              event.preventDefault()
              onCloseRef.current?.()
              return true
            }
          } catch {
            // vim not loaded — close on Escape
            event.preventDefault()
            onCloseRef.current?.()
            return true
          }
        }
        return false
      },
    }),
    EditorView.updateListener.of(update => {
      if (update.docChanged && !update.transactions.some(transaction => transaction.annotation(externalUpdate))) {
        onChangeRef.current(update.state.doc.toString())
      }
    }),
    EditorView.theme({
      '&': { height: '100%', fontSize: '13px' },
      '.cm-scroller': { overflow: 'auto', fontFamily: 'var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)' },
      '.cm-content': { padding: '16px 16px 40px', lineHeight: '1.55' },
    }),
  ], [editable, mode])

  useEffect(() => {
    const parent = parentRef.current
    if (!parent) return
    const view = new EditorView({
      state: EditorState.create({ doc: value, extensions }),
      parent,
    })
    viewRef.current = view
    // Auto-focus the editor so keyboard input works immediately.
    requestAnimationFrame(() => view.focus())
    // Alias yank / delete / paste to the + register for system clipboard sync.
    if (editable) {
      for (const ctx of ['normal', 'visual'] as const) {
        for (const op of ['y', 'd']) Vim.noremap(op, `"+${op}`, ctx)
      }
      for (const op of ['p', 'P']) Vim.noremap(op, `"+${op}`, 'normal')
    }
    return () => {
      view.destroy()
      viewRef.current = null
    }
  }, [parentRef, extensions])

  useEffect(() => {
    const view = viewRef.current
    if (!view || view.state.doc.toString() === value) return
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value }, annotations: externalUpdate.of(true) })
  }, [value])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const description = languageDescription(language)
    let cancelled = false
    void (description ? description.load() : Promise.resolve([])).then(extension => {
      if (!cancelled && viewRef.current === view) {
        view.dispatch({ effects: languageCompartmentRef.current.reconfigure(extension) })
      }
    }).catch(() => {})
    return () => { cancelled = true }
  }, [language])

  return viewRef
}

import { useRef, useEffect } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import { SendIcon } from '@hugeicons/core-free-icons'
import { Button, Textarea } from '@zem-sh/ui'

interface CommitPanelProps {
  message: string
  onChange: (message: string) => void
  onCommit: () => Promise<void>
  loading: boolean
  disabled: boolean
  /** Lets the pane focus the textarea from a keybinding (see use-vc-keyboard). */
  inputRef?: React.RefObject<HTMLTextAreaElement | null>
}

export function CommitPanel({
  message,
  onChange,
  onCommit,
  loading,
  disabled,
  inputRef,
}: CommitPanelProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto'
      textareaRef.current.style.height = Math.min(textareaRef.current.scrollHeight, 120) + 'px'
    }
  }, [message])

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      if (!loading && !disabled && message.trim()) {
        onCommit()
      }
    }
  }

  // Syncing (loading) must not change the panel's appearance — it only guards
  // the commit action. The `disabled` state (no changes) keeps its visual hint.
  const isDisabled = disabled || !message.trim()

  // Clicking anywhere on the panel (except the commit button) focuses the input.
  const handlePanelClick = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('button')) return
    textareaRef.current?.focus()
  }

  return (
    <div className="px-2 pt-2 pb-1.5">
      <div className="bg-input border border-border rounded-lg p-1.5 cursor-text" onClick={handlePanelClick}>
        <Textarea aria-label="Commit message"
          ref={(el) => {
            textareaRef.current = el
            if (inputRef) inputRef.current = el
          }}
          value={message}
          onChange={(e) => {
            if (!loading) onChange(e.target.value)
          }}
          onKeyDown={handleKeyDown}
          placeholder="Commit message..."
          className="resize-none border-transparent bg-transparent px-1.5 py-1 focus-visible:border-transparent focus-visible:ring-0 cursor-text"
          rows={1}
          disabled={disabled}
          style={{ minHeight: '28px' }}
        />
        <div className="flex items-center gap-3 px-1 pt-1">
          <div className="flex-1 flex items-center gap-3 text-[10px] text-muted-foreground truncate">
            {message.trim() && (
              <span className="shrink-0">
                {message.trim().split('\n').filter(Boolean).length}{' '}
                {message.trim().split('\n').filter(Boolean).length === 1 ? 'line' : 'lines'}
              </span>
            )}
            {message.trim() && !disabled && <span className="truncate">⌘+Enter to commit</span>}
          </div>
          <Button size="sm"
            onClick={() => {
              if (loading) return
              onCommit()
            }}
            disabled={isDisabled}
            className={isDisabled ? 'bg-muted text-muted-foreground' : undefined}
          >
            <HugeiconsIcon icon={SendIcon} className="w-3.5 h-3.5" />
            Commit
          </Button>
        </div>
      </div>
    </div>
  )
}

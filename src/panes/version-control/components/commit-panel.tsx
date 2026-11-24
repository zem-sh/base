import { useRef, useEffect } from 'react'
import { Send } from '@mynaui/icons-react'

interface CommitPanelProps {
  message: string
  onChange: (message: string) => void
  onCommit: () => Promise<void>
  loading: boolean
  disabled: boolean
}

export function CommitPanel({
  message,
  onChange,
  onCommit,
  loading,
  disabled,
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

  return (
    <div className="px-2 pt-2 pb-1.5">
      <div className="bg-input border border-border rounded-lg p-1.5">
        <textarea
          ref={textareaRef}
          value={message}
          onChange={(e) => {
            if (!loading) onChange(e.target.value)
          }}
          onKeyDown={handleKeyDown}
          placeholder="Commit message..."
          className="w-full resize-none px-1.5 py-1 text-xs outline-none transition-colors disabled:opacity-50 placeholder:text-muted-foreground/60"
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
          <button
            onClick={() => {
              if (loading) return
              onCommit()
            }}
            disabled={isDisabled}
            className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${isDisabled
              ? 'bg-muted text-muted-foreground cursor-not-allowed'
              : 'bg-primary text-primary-foreground hover:bg-primary/90'
              }`}
          >
            <Send className="w-3.5 h-3.5" />
            Commit
          </button>
        </div>
      </div>
    </div>
  )
}

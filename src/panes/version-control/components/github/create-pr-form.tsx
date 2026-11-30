import { useState } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import { Cancel01Icon, PlusIcon } from '@hugeicons/core-free-icons'
import { Button, Input, Textarea } from '@zem-sh/pane'

interface CreatePrFormProps {
  head: string
  defaultBase: string
  loading: boolean
  onSubmit: (title: string, body?: string, base?: string) => Promise<boolean>
  onCancel: () => void
}

export function CreatePrForm({
  head,
  defaultBase,
  loading,
  onSubmit,
  onCancel,
}: CreatePrFormProps) {
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [base, setBase] = useState(defaultBase)

  if (!open) {
    return (
      <div className="shrink-0 px-3 py-1.5 border-b border-border">
        <Button
          size="sm"
          variant="outline"
          onClick={() => setOpen(true)}
          className="w-full justify-center"
        >
          <HugeiconsIcon icon={PlusIcon} className="w-3.5 h-3.5" />
          New Pull Request
        </Button>
      </div>
    )
  }

  const handleSubmit = async () => {
    if (loading || !title.trim()) return
    const ok = await onSubmit(title.trim(), body.trim() || undefined, base.trim() || undefined)
    if (ok) {
      setTitle('')
      setBody('')
      setOpen(false)
    }
  }

  return (
    <div className="shrink-0 border-b border-border px-3 py-2 flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium">Create Pull Request</span>
        <Button variant="ghost" size="icon-xs" aria-label="Close"
          onClick={onCancel}
          className="p-0.5 rounded hover:bg-accent text-muted-foreground hover:text-foreground transition-colors"
          title="Close"
        >
          <HugeiconsIcon icon={Cancel01Icon} className="w-3.5 h-3.5" />
        </Button>
      </div>
      <div className="flex items-center gap-1 text-[10px] text-muted-foreground">
        <span className="rounded bg-accent px-1 py-px text-foreground/70 truncate max-w-32">{head}</span>
        <span className="text-muted-foreground/60">into</span>
        <Input
          value={base}
          onChange={(e) => setBase(e.target.value)}
          spellCheck={false}
          aria-label="Base branch"
          className="h-5 w-24 px-1.5 text-[10px]"
        />
      </div>
      <Input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="PR title"
        spellCheck={false}
        aria-label="PR title"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && title.trim()) {
            handleSubmit()
          }
        }}
      />
      <Textarea aria-label="Description (optional)"
        value={body}
        onChange={(e) => setBody(e.target.value)}
        placeholder="Description (optional)"
        rows={2}
        className="resize-none"
      />
      <div className="flex items-center gap-1.5 justify-end">
        <Button size="xs" variant="ghost" onClick={onCancel} disabled={loading}>
          Cancel
        </Button>
        <Button size="xs" onClick={handleSubmit} disabled={loading || !title.trim()}>
          {loading ? 'Creating...' : 'Create'}
        </Button>
      </div>
    </div>
  )
}

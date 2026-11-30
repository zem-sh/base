import { useId, useRef, useState } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import { EyeIcon, Key01Icon, LockIcon, RefreshIcon } from '@hugeicons/core-free-icons'
import { Button, Icon, Input } from '@zem-sh/pane'

interface TokenFormProps {
  loading: boolean
  onSave: (token: string) => Promise<boolean>
  onClear?: () => void
  onRefresh: () => void
}

export function TokenForm({ loading, onSave, onClear, onRefresh }: TokenFormProps) {
  const [token, setToken] = useState('')
  const [show, setShow] = useState(false)
  const tokenId = useId()
  const descriptionId = useId()
  const saving = useRef(false)

  const handleSave = async () => {
    if (loading || saving.current || !token.trim()) return
    saving.current = true
    try {
      const ok = await onSave(token.trim())
      if (ok) setToken('')
    } finally {
      saving.current = false
    }
  }

  return (
    <form
      className="p-4 flex flex-col gap-4"
      aria-busy={loading}
      onSubmit={(e) => {
        e.preventDefault()
        void handleSave()
      }}
    >
      <div className="flex items-center gap-2 text-sm font-medium text-foreground">
        <Icon icon={Key01Icon} size="md" className="text-muted-foreground" />
        <span className="flex-1">Connect to GitHub</span>
        <Button type="button" variant="outline" size="icon-sm" onClick={onRefresh} disabled={loading} title="Refresh GitHub data" aria-label="Refresh GitHub data">
          <HugeiconsIcon icon={RefreshIcon} className={loading ? 'size-4 animate-spin' : 'size-4'} />
        </Button>
      </div>
      <p id={descriptionId} className="text-xs text-muted-foreground leading-relaxed">
        Paste a personal access token to browse pull requests and issues. Tokens are
        stored in the addon's settings. Create one at{' '}
        <a className="text-primary hover:underline" href="https://github.com/settings/tokens" target="_blank" rel="noreferrer">
          github.com/settings/tokens
        </a>{' '}with <code className="text-foreground/70">repo</code> scope.
      </p>
      <div className="flex flex-col gap-2">
        <label htmlFor={tokenId} className="text-xs font-medium">Personal access token</label>
        <div className="relative min-w-0">
          <Input
            id={tokenId}
            type={show ? 'text' : 'password'}
            value={token}
            onChange={(e) => setToken(e.target.value)}
            autoComplete="off"
            placeholder="ghp_xxxxxxxxxxxxxxxxxxxx"
            spellCheck={false}
            className="pr-9"
            aria-describedby={descriptionId}
            disabled={loading}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (loading || e.nativeEvent.isComposing)) {
                e.preventDefault()
              }
            }}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={() => setShow((s) => !s)}
            className="absolute right-1 top-1/2 -translate-y-1/2 text-muted-foreground"
            aria-label={show ? 'Hide token' : 'Show token'}
            aria-pressed={show}
            title={show ? 'Hide token' : 'Show token'}
          >
            <HugeiconsIcon icon={show ? LockIcon : EyeIcon} className="size-3.5" />
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="lg" disabled={loading || !token.trim()}>
          {loading ? 'Connecting...' : 'Save'}
        </Button>
        {onClear && (
          <Button type="button" size="lg" variant="outline" onClick={onClear} disabled={loading}>Clear</Button>
        )}
      </div>
    </form>
  )
}

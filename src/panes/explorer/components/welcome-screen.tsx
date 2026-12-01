import { useState, useEffect, useCallback } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import { ChevronLeftIcon, CloudIcon, Folder01Icon, PlusIcon, ServerStack01Icon, TrashIcon } from '@hugeicons/core-free-icons'
import type { RemoteConnectionConfig, SftpConnectionConfig, S3ConnectionConfig, LocalConnectionConfig } from '../types'
import { addonQuery, addonMutation } from '../hooks/use-remote-connection'
import { PaneWelcome } from '@zem-sh/pane'

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@zem-sh/pane'
import { Button, Checkbox, Input } from '@zem-sh/pane'

interface WelcomeScreenProps {
  /** This pane's id — lets the server resolve the session cwd (pane → tab → session). */
  paneId: number
  onConnect: (config: RemoteConnectionConfig, rootPath: string) => void
}

export function WelcomeScreen({ paneId, onConnect }: WelcomeScreenProps) {
  const [tab, setTab] = useState<'local' | 'sftp' | 's3' | null>(null)
  const [savedConnections, setSavedConnections] = useState<RemoteConnectionConfig[]>([])
  const [editing, setEditing] = useState<RemoteConnectionConfig | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const leaveForm = useCallback(() => {
    setTab(null)
    setEditing(null)
    setError(null)
  }, [])

  // Esc goes back from the connection form to the connections list.
  useEffect(() => {
    if (!tab) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      const target = e.target as HTMLElement | null
      if (target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA') return
      leaveForm()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [tab, leaveForm])
  const [homeDir, setHomeDir] = useState<string>('')
  // The session's working directory (pane → tab → session, resolved by the
  // addon). Offered as the first connection option; falls back to home.
  const [sessionDir, setSessionDir] = useState<string>('')
  const [localLabel, setLocalLabel] = useState('')
  const [localPath, setLocalPath] = useState('')

  const [sftpLabel, setSftpLabel] = useState('')
  const [sftpHost, setSftpHost] = useState('')
  const [sftpPort, setSftpPort] = useState('22')
  const [sftpUser, setSftpUser] = useState('')
  const [sftpKeyPath, setSftpKeyPath] = useState('')
  const [sftpPassword, setSftpPassword] = useState('')

  const [s3Label, setS3Label] = useState('')
  const [s3Bucket, setS3Bucket] = useState('')
  const [s3Region, setS3Region] = useState('us-east-1')
  const [s3Endpoint, setS3Endpoint] = useState('')
  const [s3AccessKey, setS3AccessKey] = useState('')
  const [s3SecretKey, setS3SecretKey] = useState('')
  const [s3ForcePathStyle, setS3ForcePathStyle] = useState(false)

  useEffect(() => {
    (async () => {
      try {
        const [homeRes, initialRes] = await Promise.all([
          addonQuery<{ path: string }>('get_home_dir', {}).catch(() => null),
          // pane_id is required: the server resolves the session cwd from it.
          addonQuery<{ path: string }>('get_initial_dir', {}, paneId).catch(() => null),
        ])
        const homeDirPath = homeRes?.path ?? '/'
        const sessionDirPath = initialRes?.path || homeDirPath
        setHomeDir(homeDirPath)
        setSessionDir(sessionDirPath)
        setLocalPath(sessionDirPath)

        const res = await addonQuery<{ connections: RemoteConnectionConfig[] }>('get_saved_connections', {})
        setSavedConnections(res.connections || [])
      } catch {
        setSavedConnections([])
        setHomeDir('/')
        setSessionDir('')
        setLocalPath('/')
      }
    })()
  }, [])



  const resetSftpForm = () => {
    setSftpLabel('')
    setSftpHost('')
    setSftpPort('22')
    setSftpUser('')
    setSftpKeyPath('')
    setSftpPassword('')
    setEditing(null)
  }

  const resetS3Form = () => {
    setS3Label('')
    setS3Bucket('')
    setS3Region('us-east-1')
    setS3Endpoint('')
    setS3AccessKey('')
    setS3SecretKey('')
    setS3ForcePathStyle(false)
    setEditing(null)
  }

  const loadSftpConfig = (config: SftpConnectionConfig) => {
    setSftpLabel(config.label)
    setSftpHost(config.host)
    setSftpPort(String(config.port))
    setSftpUser(config.user)
    setSftpKeyPath(config.key_path || '')
    setSftpPassword(config.password || '')
    setEditing(config)
  }

  const loadS3Config = (config: S3ConnectionConfig) => {
    setS3Label(config.label)
    setS3Bucket(config.bucket)
    setS3Region(config.region)
    setS3Endpoint(config.endpoint || '')
    setS3AccessKey(config.access_key)
    setS3SecretKey(config.secret_key)
    setS3ForcePathStyle(config.force_path_style)
    setEditing(config)
  }

  const generateId = () => crypto.randomUUID()

  const saveConnections = useCallback(async (configs: RemoteConnectionConfig[]) => {
    await addonMutation('save_connections', { connections: configs })
    setSavedConnections(configs)
    // Other explorer panes may already be connected to one of these saved
    // connections. Notify them after the global list is persisted so the addon
    // can resolve the new label on their next save_state call.
    window.dispatchEvent(new CustomEvent('explorer-connections-updated'))
  }, [])

  const handleConnectSftp = async () => {
    setConnecting(true)
    setError(null)
    try {
      const id = editing?.type === 'sftp' ? editing.id : generateId()
      const config: SftpConnectionConfig = {
        type: 'sftp',
        id,
        label: sftpLabel || sftpHost,
        host: sftpHost,
        port: parseInt(sftpPort, 10) || 22,
        user: sftpUser,
        key_path: sftpKeyPath || undefined,
        password: sftpPassword || undefined,
      }

      const exists = savedConnections.findIndex(c => c.type === 'sftp' && c.id === id)
      const updated = [...savedConnections]
      if (exists >= 0) {
        updated[exists] = config
      } else {
        updated.push(config)
      }
      await saveConnections(updated)

      onConnect(config, '/')
    } catch (e) {
      setError(String(e))
    } finally {
      setConnecting(false)
    }
  }

  const handleConnectS3 = async () => {
    setConnecting(true)
    setError(null)
    try {
      const id = editing?.type === 's3' ? editing.id : generateId()
      const config: S3ConnectionConfig = {
        type: 's3',
        id,
        label: s3Label || s3Bucket,
        bucket: s3Bucket,
        region: s3Region,
        endpoint: s3Endpoint || undefined,
        access_key: s3AccessKey,
        secret_key: s3SecretKey,
        force_path_style: s3ForcePathStyle,
      }

      const exists = savedConnections.findIndex(c => c.type === 's3' && c.id === id)
      const updated = [...savedConnections]
      if (exists >= 0) {
        updated[exists] = config
      } else {
        updated.push(config)
      }
      await saveConnections(updated)

      onConnect(config, '/')
    } catch (e) {
      setError(String(e))
    } finally {
      setConnecting(false)
    }
  }

  const handleConnectLocal = async () => {
    setConnecting(true)
    setError(null)
    try {
      const id = editing?.type === 'local' ? editing.id : generateId()
      const config: LocalConnectionConfig = {
        type: 'local',
        id,
        label: localLabel || 'Local',
        path: localPath || homeDir,
      }

      const exists = savedConnections.findIndex(c => c.type === 'local' && c.id === id)
      const updated = [...savedConnections]
      if (exists >= 0) {
        updated[exists] = config
      } else {
        updated.push(config)
      }
      await saveConnections(updated)

      onConnect(config, config.path)
    } catch (e) {
      setError(String(e))
    } finally {
      setConnecting(false)
    }
  }

  const handleDeleteSaved = async (config: RemoteConnectionConfig) => {
    const updated = savedConnections.filter(c => c.id !== config.id)
    try {
      await saveConnections(updated)
    } catch (e) {
      setError(String(e))
      return
    }
    if (editing?.id === config.id) {
      if (config.type === 'sftp') resetSftpForm()
      else if (config.type === 's3') resetS3Form()
      else {
        setLocalLabel('')
        setLocalPath(sessionDir || homeDir)
        setEditing(null)
      }
    }
  }

  const handleConnectSaved = async (config: RemoteConnectionConfig) => {
    const rootPath = config.type === 'local' ? config.path : '/'
    onConnect(config, rootPath)
  }

  const connectionForm = tab === 'local' ? (
    <div className="space-y-3">
      <div>
        <label className="block text-[10px] font-medium text-muted-foreground uppercase tracking-wider mb-1">Label</label>
        <Input
          type="text"
          value={localLabel}
          onChange={(e) => setLocalLabel(e.target.value)}
          placeholder="My Projects"
        />
      </div>
      <div>
        <label className="block text-[10px] font-medium text-muted-foreground uppercase tracking-wider mb-1">Starting Path</label>
        <Input
          type="text"
          value={localPath}
          onChange={(e) => setLocalPath(e.target.value)}
          placeholder="/Users/username"
        />
      </div>
      <Button
        type="button"
        onClick={() => handleConnectLocal()}
        disabled={connecting}
        size="lg"
        className="w-full"
      >
        {connecting ? 'Opening...' : 'Open Explorer'}
      </Button>
    </div>
  ) : tab === 'sftp' ? (
    <div className="space-y-3">
      <div>
        <label className="block text-[10px] font-medium text-muted-foreground uppercase tracking-wider mb-1">Label</label>
        <Input type="text" value={sftpLabel} onChange={(e) => setSftpLabel(e.target.value)} placeholder="My Server" />
      </div>
      <div className="grid grid-cols-3 gap-2">
        <div className="col-span-2">
          <label className="block text-[10px] font-medium text-muted-foreground uppercase tracking-wider mb-1">Host</label>
          <Input type="text" value={sftpHost} onChange={(e) => setSftpHost(e.target.value)} placeholder="192.168.1.100" />
        </div>
        <div>
          <label className="block text-[10px] font-medium text-muted-foreground uppercase tracking-wider mb-1">Port</label>
          <Input type="number" value={sftpPort} onChange={(e) => setSftpPort(e.target.value)} />
        </div>
      </div>
      <div>
        <label className="block text-[10px] font-medium text-muted-foreground uppercase tracking-wider mb-1">User</label>
        <Input type="text" value={sftpUser} onChange={(e) => setSftpUser(e.target.value)} placeholder="root" />
      </div>
      <div>
        <label className="block text-[10px] font-medium text-muted-foreground uppercase tracking-wider mb-1">Key Path (optional)</label>
        <Input type="text" value={sftpKeyPath} onChange={(e) => setSftpKeyPath(e.target.value)} placeholder="~/.ssh/id_rsa" />
      </div>
      <div>
        <label className="block text-[10px] font-medium text-muted-foreground uppercase tracking-wider mb-1">Password (optional, if no key)</label>
        <Input type="password" value={sftpPassword} onChange={(e) => setSftpPassword(e.target.value)} />
      </div>
      <Button
        type="button"
        onClick={handleConnectSftp}
        disabled={connecting || !sftpHost || !sftpUser}
        size="lg"
        className="w-full"
      >
        {connecting ? 'Connecting...' : editing ? 'Update & Connect' : 'Connect'}
      </Button>
    </div>
  ) : tab === 's3' ? (
    <div className="space-y-3">
      <div>
        <label className="block text-[10px] font-medium text-muted-foreground uppercase tracking-wider mb-1">Label</label>
        <Input type="text" value={s3Label} onChange={(e) => setS3Label(e.target.value)} placeholder="My Bucket" />
      </div>
      <div>
        <label className="block text-[10px] font-medium text-muted-foreground uppercase tracking-wider mb-1">Bucket Name</label>
        <Input type="text" value={s3Bucket} onChange={(e) => setS3Bucket(e.target.value)} placeholder="my-bucket" />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="block text-[10px] font-medium text-muted-foreground uppercase tracking-wider mb-1">Region</label>
          <Input type="text" value={s3Region} onChange={(e) => setS3Region(e.target.value)} placeholder="us-east-1" />
        </div>
        <div>
          <label className="block text-[10px] font-medium text-muted-foreground uppercase tracking-wider mb-1">Endpoint (optional)</label>
          <Input type="text" value={s3Endpoint} onChange={(e) => setS3Endpoint(e.target.value)} placeholder="s3.amazonaws.com" />
        </div>
      </div>
      <div>
        <label className="block text-[10px] font-medium text-muted-foreground uppercase tracking-wider mb-1">Access Key</label>
        <Input type="text" value={s3AccessKey} onChange={(e) => setS3AccessKey(e.target.value)} />
      </div>
      <div>
        <label className="block text-[10px] font-medium text-muted-foreground uppercase tracking-wider mb-1">Secret Key</label>
        <Input type="password" value={s3SecretKey} onChange={(e) => setS3SecretKey(e.target.value)} />
      </div>
      <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
        <Checkbox checked={s3ForcePathStyle} onChange={(e) => setS3ForcePathStyle(e.target.checked)} />
        Force path style (for MinIO, DigitalOcean Spaces, etc.)
      </label>
      <Button
        type="button"
        onClick={handleConnectS3}
        disabled={connecting || !s3Bucket || !s3AccessKey || !s3SecretKey}
        size="lg"
        className="w-full"
      >
        {connecting ? 'Connecting...' : editing ? 'Update & Connect' : 'Connect'}
      </Button>
    </div>
  ) : null

  // New and edit connection use the same shell as the notes compose form:
  // a back button and heading, without the connections list header.
  if (tab) {
    return (
      <div className="h-full overflow-y-auto outline-none" tabIndex={-1}>
        <div className="flex w-full max-w-md mx-auto flex-col gap-2 px-5 py-8 sm:px-6">
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <Button
                onClick={leaveForm}
                variant="outline"
                size="icon-sm"
                title="Back to connections"
              >
                <HugeiconsIcon icon={ChevronLeftIcon} strokeWidth={2.5} className="size-3.5" />
              </Button>
              <h2 className="text-sm font-semibold">{editing ? 'Edit Connection' : 'New Connection'}</h2>
              <div className="w-6" />
            </div>
            {error && (
              <div role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs leading-relaxed text-destructive">
                {error}
              </div>
            )}
            {connectionForm}
          </div>
        </div>
      </div>
    )
  }

  return (
    <PaneWelcome
      title="Connections"
      description="Connect a local folder or a remote host to browse its files."
      innerClassName="gap-2"
      error={error}
      actions={
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="outline" size="icon-sm" />} title="New connection" aria-label="New connection">
            <HugeiconsIcon icon={PlusIcon} className="size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-40 gap-4">
            <DropdownMenuItem className="py-2" onClick={() => { setTab('local'); setError(null); setEditing(null); setLocalLabel(''); setLocalPath(sessionDir || homeDir) }}>
              <HugeiconsIcon icon={Folder01Icon} className="size-4" />
              Local Explorer
            </DropdownMenuItem>
            <DropdownMenuItem className="py-2" onClick={() => { setTab('sftp'); setError(null); setEditing(null) }}>
              <HugeiconsIcon icon={ServerStack01Icon} className="size-4" />
              SFTP Connection
            </DropdownMenuItem>
            <DropdownMenuItem className="py-2" onClick={() => { setTab('s3'); setError(null); setEditing(null) }}>
              <HugeiconsIcon icon={CloudIcon} className="size-4" />
              S3 Connection
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      }
    >
      {/* -mx-2 cancels the rows' px-2 so the first icon/text lines up with
          the header above while the hover background still bleeds evenly. */}
      <div className="-mx-2 space-y-1">
          {sessionDir && (
            <div
              role="button"
              tabIndex={0}
              onClick={() => onConnect({ type: 'local', id: 'session', label: 'Session', path: sessionDir }, sessionDir)}
              onKeyDown={(e) => { if (e.key === 'Enter') onConnect({ type: 'local', id: 'session', label: 'Session', path: sessionDir }, sessionDir) }}
              className="flex items-center gap-2 px-2 py-3.5 rounded-lg bg-accent/10 hover:bg-accent/20 cursor-pointer"
            >
              <HugeiconsIcon icon={Folder01Icon} size={14} className="shrink-0" />
              <span className="truncate font-medium">Session</span>
              <span className="text-muted-foreground truncate">{sessionDir}</span>
            </div>
          )}
          {savedConnections.length > 0 ? (
            savedConnections.map((config) => (
                  <div
                    key={config.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => { if (!connecting) handleConnectSaved(config) }}
                    onKeyDown={(e) => { if (e.key === 'Enter' && !connecting) handleConnectSaved(config) }}
                    className="flex items-center gap-2 px-2 py-2 rounded-lg hover:bg-accent/20 group cursor-pointer"
                  >
                    {config.type === 'sftp' ? (
                      <HugeiconsIcon icon={ServerStack01Icon} size={14} className="shrink-0" />
                    ) : config.type === 's3' ? (
                      <HugeiconsIcon icon={CloudIcon} size={14} className="shrink-0" />
                    ) : (
                      <HugeiconsIcon icon={Folder01Icon} size={14} className="shrink-0" />
                    )}
                    <span className="truncate">{config.label}</span>
                    <span className="text-muted-foreground truncate">
                      {config.type === 'sftp'
                        ? `${config.user}@${config.host}:${config.port}`
                        : config.type === 's3'
                          ? `${config.bucket}/${config.region}`
                          : config.path}
                    </span>
                    <span className="flex-1" />
                    <button
                      onClick={(e) => {
                        e.stopPropagation()
                        if (config.type === 'sftp') loadSftpConfig(config)
                        else if (config.type === 's3') loadS3Config(config)
                        else {
                          setLocalLabel(config.label)
                          setLocalPath(config.path)
                          setEditing(config)
                        }
                        setTab(config.type)
                      }}
                      className="p-1 text-muted-foreground hover:text-foreground"
                    >
                      edit
                    </button>

                    <Button
                      onClick={(e) => {
                        e.stopPropagation()
                        handleDeleteSaved(config)
                      }}
                      variant="ghost"
                      className="p-1 text-red-400"
                    >
                      <HugeiconsIcon icon={TrashIcon} className="size-4" />
                    </Button>
                  </div>
                ))
          ) : !sessionDir ? (
            <p className="text-xs text-muted-foreground text-center py-8">
              No saved connections. Click the + button to create one.
            </p>
          ) : null}
      </div>
    </PaneWelcome>
  )
}

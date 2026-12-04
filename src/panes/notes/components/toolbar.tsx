import { useState } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import { CheckIcon, ChevronDownIcon, Edit03Icon, FileTextIcon, Folder01Icon, FolderKanbanIcon, GlobeIcon, SaveIcon, Settings02Icon, UnplugIcon } from '@hugeicons/core-free-icons'
import type { NoteScope, NoteSummary, StorageKind } from '../types'
import { cn } from '../utils'
import { Button, buttonVariants, PaneHeader, Icon, DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuGroup, DropdownMenuLabel, Popover, PopoverTrigger, PopoverContent } from '@zem-sh/ui'
import { ComposeForm, type ComposeOptions } from './welcome-screen'

interface ToolbarProps {
  noteId: string
  noteName: string
  storage: StorageKind
  notes: NoteSummary[]
  loading: boolean
  saving: boolean
  dirty: boolean
  showDirectory: boolean
  directory: string
  /** Scope of the currently open note (database storage). */
  scope: NoteScope
  inProject: boolean
  onSelectNote: (id: string) => void
  onNameChange: (name: string) => void
  onNameBlur: () => void
  onStorageChange: (storage: StorageKind) => void
  onSave: () => void
  onClose: () => void
  onToggleDirectory: () => void
  onDirectoryChange: (directory: string) => void
  onDirectoryBlur: () => void
  onEditNote: (options: ComposeOptions) => void
}

export function Toolbar({
  noteId,
  noteName,
  storage,
  notes,
  loading,
  saving,
  dirty,
  showDirectory,
  directory,
  scope,
  inProject,
  onSelectNote,
  onSave,
  onClose,
  onToggleDirectory,
  onDirectoryChange,
  onDirectoryBlur,
  onEditNote,
}: ToolbarProps) {
  const [editOpen, setEditOpen] = useState(false)
  const editingNote = noteId ? { id: noteId, name: noteName, scope } : null
  return (
    <>
      <PaneHeader>
        <DropdownMenu>
          <DropdownMenuTrigger
            className={cn(buttonVariants({ variant: 'outline', size: 'default' }), 'min-w-0 max-w-[24rem] justify-start gap-3 rounded-lg')}
            disabled={loading || notes.length === 0}
            title="Select note"
          >
            <HugeiconsIcon icon={FileTextIcon} className="size-3.5 flex-shrink-0" />
            <span className="min-w-0 flex-1 truncate text-left text-xs">
              {notes.find(n => n.id === noteId)?.name ?? (noteId ? noteName : 'New note')}
            </span>
            <HugeiconsIcon icon={ChevronDownIcon} data-indicator className="size-3 flex-shrink-0 text-muted-foreground" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-w-80">
            <DropdownMenuGroup>
              <DropdownMenuLabel>Notes</DropdownMenuLabel>
              {notes.length === 0 ? (
                <DropdownMenuItem disabled>No notes yet</DropdownMenuItem>
              ) : (
                notes.map(note => (
                  <DropdownMenuItem
                    key={note.id}
                    onClick={() => onSelectNote(note.id)}
                    className="justify-between"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      {note.scope && (
                        <span
                          className="shrink-0"
                          title={note.scope === 'project' ? 'Project note' : 'Workspace note'}
                        >
                          <HugeiconsIcon
                            icon={note.scope === 'project' ? FolderKanbanIcon : GlobeIcon}
                            className="size-3.5 text-muted-foreground"
                          />
                        </span>
                      )}
                      <span className="min-w-0 truncate">{note.name}</span>
                    </span>
                    {note.id === noteId && <HugeiconsIcon icon={CheckIcon} className="flex-shrink-0" />}
                  </DropdownMenuItem>
                ))
              )}
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>

        <Popover open={editOpen} onOpenChange={setEditOpen}>
          <PopoverTrigger
            render={<Button variant="outline" size="icon-sm" disabled={!editingNote} title="Edit note" />}
          >
            <HugeiconsIcon icon={Edit03Icon} className="size-4" />
          </PopoverTrigger>
          <PopoverContent align="end" className="w-72 p-3">
            {editingNote && (
              <ComposeForm
                storage={storage}
                directory={directory}
                editing={editingNote}
                inProject={inProject}
                compact
                onCreate={(options) => {
                  setEditOpen(false)
                  onEditNote(options)
                }}
                onCancel={() => setEditOpen(false)}
              />
            )}
          </PopoverContent>
        </Popover>
        <div className="flex-1" />

        {storage === 'disk' && (
          <Button
            variant="outline"
            size="icon-sm"
            onClick={onToggleDirectory}
            aria-expanded={showDirectory}
            title="Edit notes directory"
          >
            <HugeiconsIcon icon={Folder01Icon} className="size-4" />
          </Button>
        )}

        <Button
          onClick={onSave}
          disabled={saving || !dirty}
          title="Save note"
        >
          <HugeiconsIcon icon={SaveIcon} className="size-4" />
          <span>{saving ? 'Saving…' : 'Save'}</span>
        </Button>

        <Button
          variant="outline"
          size="icon-sm"
          onClick={onClose}
          title="Close note"
        >
          <HugeiconsIcon icon={UnplugIcon} strokeWidth={2.5} className="size-3.5" />
        </Button>
      </PaneHeader>

      {storage === 'disk' && showDirectory && (
        <div className="notes-directory-row">
          <Icon icon={Folder01Icon} size="md" className="shrink-0" />
          <span className="notes-directory-label">Directory</span>
          <input
            value={directory}
            onChange={event => onDirectoryChange(event.target.value)}
            onBlur={onDirectoryBlur}
            placeholder="Project directory"
            aria-label="Disk notes directory"
            className="notes-directory-input"
          />
          <Icon icon={Settings02Icon} size="md" className="text-muted-foreground shrink-0" />
        </div>
      )}
    </>
  )
}

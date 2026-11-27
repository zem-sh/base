import type { FileEntry, ColWidths } from '../types'
import { formatFileSize, formatRelativeTime, sortEntries } from '../utils'
import { EntryIcon } from './entry-icon'
import { setGlobalDragState } from '../hooks/global-drag-state'
import { addonQuery } from '../hooks/use-remote-connection'
import { TreeView, type TreeEntry } from '@zem-sh/pane'

type FileTreeEntry = FileEntry & TreeEntry

const toTreeEntry = (e: FileEntry): FileTreeEntry => ({ ...e, isDir: e.is_dir })

interface TreeNodeProps {
  entries: FileEntry[] | null
  loading: boolean
  error: string | null
  showHidden: boolean
  treeKey: number
  colWidths: ColWidths
  paneId: number
  connectionType: string
  onSelect: (path: string, isDir: boolean) => void
  onNavigate: (path: string) => void
  onOpenFile?: (path: string, entry: FileEntry) => void
  listDirectory?: (path: string) => Promise<FileEntry[]>
}

export function TreeNode({
  entries,
  loading,
  error,
  showHidden,
  treeKey,
  colWidths,
  paneId,
  connectionType,
  onSelect,
  onNavigate,
  onOpenFile,
  listDirectory,
}: TreeNodeProps) {
  const loadDir = listDirectory || ((path: string) =>
    addonQuery<{ items: FileEntry[] }>('list_directory', { path, show_hidden: true }).then(r => r.items)
  )

  return (
    <TreeView<FileTreeEntry>
      entries={entries?.map(toTreeEntry) ?? null}
      loading={loading}
      error={error}
      refreshKey={treeKey}
      showHidden={showHidden}
      loadChildren={(entry) =>
        loadDir(entry.path).then((result) => sortEntries(result).map(toTreeEntry))
      }
      isSelected={(entry) => false}
      onSelect={(entry) => onSelect(entry.path, entry.is_dir)}
      onActivate={(entry) => {
        if (entry.is_dir) onNavigate(entry.path)
        else onOpenFile?.(entry.path, entry)
      }}
      renderRowStart={(entry) => (
        <>
          <EntryIcon entry={entry} />
          <span className="flex-1 px-2 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{entry.name}</span>
        </>
      )}
      renderRowEnd={(entry) => (
        <>
          <span className="text-right pl-1 pr-1 text-muted-foreground shrink-0" style={{ width: colWidths.size }}>
            {entry.is_dir ? '\u2014' : formatFileSize(entry.size)}
          </span>
          <span className="text-right pl-1 pr-1 text-muted-foreground shrink-0 whitespace-nowrap" style={{ width: colWidths.perms }}>
            {entry.permissions || '\u2014'}
          </span>
          <span className="text-right pl-1 pr-1 text-muted-foreground shrink-0" style={{ width: colWidths.modified }}>
            {entry.modified > 0 ? formatRelativeTime(entry.modified) : '\u2014'}
          </span>
        </>
      )}
      rowProps={(entry) => ({
        draggable: true,
        onDragStart: (e) => {
          e.stopPropagation()
          e.dataTransfer.effectAllowed = 'copy'
          e.dataTransfer.setData('text/plain', entry.path)
          setGlobalDragState({
            paths: [entry.path],
            sourcePaneId: paneId,
            sourceConnectionType: connectionType,
          })
        },
        onDragEnd: () => setGlobalDragState(null),
        onContextMenu: () => onSelect(entry.path, entry.is_dir),
      })}
    />
  )
}

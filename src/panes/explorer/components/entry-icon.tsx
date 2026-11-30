
import { FileIcon, FolderIcon } from '../../../file-icons'
import type { FileEntry } from '../types'

interface EntryIconProps {
  entry: FileEntry
  expanded?: boolean
}

export function EntryIcon({ entry, expanded }: EntryIconProps) {
  if (!entry.is_dir) return <FileIcon name={entry.name} />
  return <FolderIcon expanded={expanded} />
}

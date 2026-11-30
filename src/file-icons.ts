/// <reference types="vite/client" />
import { createElement } from 'react'
import theme from '@pierre/vscode-icons/icons/theme-complete.json'

// Inline the package assets as raw strings so file icons also work in remotely
// loaded pane bundles; they are rendered as data URLs below.
const rawAssets = import.meta.glob<string>(
  '../node_modules/@pierre/vscode-icons/icons/*.svg',
  { eager: true, query: '?raw', import: 'default' },
)
const definitions: Record<string, { iconPath: string }> = theme.iconDefinitions
const names: Record<string, string> = Object.fromEntries(
  Object.entries(theme.fileNames).map(([name, icon]) => [name.toLowerCase(), icon]),
)
const extensions: Record<string, string> = theme.fileExtensions

/** Match exact filenames first, then compound extensions from longest to shortest. */
export function fileIconFor(nameOrPath: string): string {
  const name = nameOrPath.split(/[\\/]/).pop()?.toLowerCase() ?? ''
  if (names[name]) return names[name]
  for (let dot = name.indexOf('.'); dot >= 0; dot = name.indexOf('.', dot + 1)) {
    const icon = extensions[name.slice(dot + 1)]
    if (icon) return icon
  }
  return theme.file
}

function assetPath(id: string): string {
  return `../node_modules/@pierre/vscode-icons/icons/${definitions[id].iconPath.slice(2)}`
}

function svgUrl(id: string): string {
  return `data:image/svg+xml,${encodeURIComponent(rawAssets[assetPath(id)] ?? '')}`
}

// Pierre palette fills (level 400 for dark assets, 600 for light) — the same
// hues the package's colored icons use. Types that only ship as gray duo icons
// get conventional colors from this palette so every file type reads distinctly.
const PALETTE = {
  blue: { 400: '#69b1ff', 600: '#1a85d4' },
  yellow: { 400: '#ffd452', 600: '#d5a910' },
  purple: { 400: '#9d6afb', 600: '#693acf' },
  green: { 400: '#5ecc71', 600: '#199f43' },
  orange: { 400: '#ffa359', 600: '#d47628' },
  teal: { 400: '#64d1db', 600: '#17a5af' },
  red: { 400: '#ff6762', 600: '#d52c36' },
}

// Definition ids the theme ships gray-only, mapped to their conventional hue.
const TYPE_HUE: Record<string, keyof typeof PALETTE> = {
  'folder-duo': 'blue',
  'folder-open-duo': 'blue',
  braces: 'yellow', // .json
  'lang-markdown': 'teal', // .md
  'image-duo': 'purple',
  'file-table-duo': 'green', // .csv/.xls
  'file-zip-duo': 'orange', // archives
  'server-duo': 'red', // .db/.sql
}

function tintedUrl(id: string): string {
  const svg = rawAssets[assetPath(id)]
  if (!svg) return svgUrl(id)
  const hue = TYPE_HUE[id.replace(/_light$/, '')]
  if (!hue) return svgUrl(id)
  const color = PALETTE[hue][id.endsWith('_light') ? 600 : 400]
  return `data:image/svg+xml,${encodeURIComponent(svg.replace(/#(?:adadb1|6c6c71)/gi, color))}`
}

export function FileIcon({ name }: { name: string }) {
  return renderIcon(fileIconFor(name))
}

export function FolderIcon({ expanded = false }: { expanded?: boolean }) {
  return renderIcon(expanded ? theme.folderExpanded : theme.folder)
}

function renderIcon(id: string) {
  return createElement('span', { className: 'inline-flex size-3.5 shrink-0', 'aria-hidden': true },
    createElement('img', { src: tintedUrl(`${id}_light`), alt: '', className: 'size-full dark:hidden' }),
    createElement('img', { src: tintedUrl(id), alt: '', className: 'hidden size-full dark:block' }),
  )
}

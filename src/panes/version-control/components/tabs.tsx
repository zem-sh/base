import { Icon, Tabs as PaneTabs, TabsList, TabsTrigger } from '@zem-sh/pane'
import { GitBranchIcon, GithubIcon } from '@hugeicons/core-free-icons'
import type { VersionControlTab } from '../types'

interface TabsProps {
  active: VersionControlTab
  gitCount: number
  onChange: (tab: VersionControlTab) => void
}

export function Tabs({ active, gitCount, onChange }: TabsProps) {
  return (
    <PaneTabs value={active} onValueChange={(value) => {
      if (value === 'git' || value === 'github') onChange(value)
    }}>
      <TabsList aria-label="Version control">
        <TabsTrigger value="git">
          <Icon icon={GitBranchIcon} size="md" />
          <span>Git</span>
          {gitCount > 0 && (
            <span className="rounded-full bg-accent px-1.5 text-[9px] font-medium text-foreground/70">
              {gitCount}
            </span>
          )}
        </TabsTrigger>
        <TabsTrigger value="github">
          <Icon icon={GithubIcon} size="md" />
          <span>GitHub</span>
        </TabsTrigger>
      </TabsList>
    </PaneTabs>
  )
}

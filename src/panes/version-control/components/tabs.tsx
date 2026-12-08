import { Icon, Tabs as PaneTabs, TabsList, TabsTrigger } from '@zem-sh/ui'
import { Download05Icon, GitBranchIcon, GitCommitIcon, GithubIcon, WorkflowSquare04Icon } from '@hugeicons/core-free-icons'
import type { VersionControlTab } from '../types'

interface TabsProps {
  active: VersionControlTab
  onChange: (tab: VersionControlTab) => void
}

export function Tabs({ active, onChange }: TabsProps) {
  return (
    <PaneTabs value={active} onValueChange={(value) => {
      if (value === 'git' || value === 'github' || value === 'commits') onChange(value)
    }}>
      <TabsList aria-label="Version control">
        <TabsTrigger value="git">
          <Icon icon={GitBranchIcon} size="md" />
          <span>Git</span>
        </TabsTrigger>
        <TabsTrigger value="commits">
          <Icon icon={GitCommitIcon} size="md" />
          <span>Commits</span>
        </TabsTrigger>
        <TabsTrigger value="github">
          <Icon icon={GithubIcon} size="md" />
          <span>GitHub</span>
        </TabsTrigger>
      </TabsList>
    </PaneTabs>
  )
}

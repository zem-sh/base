
import { Button, Checkbox, Icon } from '@zem-sh/ui'
import { HugeiconsIcon } from '@hugeicons/react'
import { GitBranchIcon, HashIcon, Layout2ColumnIcon, ListIcon, Rows3Icon, TextAlignJustifyIcon } from '@hugeicons/core-free-icons'
export interface DiffSettings {
  layout: 'stacked' | 'split'
  showLineNumbers: boolean
  wordWrap: boolean
  showBackground: boolean
  indicatorStyle: 'bars' | 'classic' | 'none'
}

interface DiffSettingsProps {
  settings: DiffSettings
  onChange: (settings: DiffSettings) => void
}

interface SettingToggleProps {
  label: string
  icon?: React.ReactNode
  value: boolean
  onChange: (value: boolean) => void
}

function SettingToggle({ label, icon, value, onChange }: SettingToggleProps) {
  return (
    <label className="flex items-center gap-2 cursor-pointer select-none">
      <Checkbox
        checked={value}
        onCheckedChange={(checked) => onChange(checked === true)}
      />
      {icon && <span className="text-muted-foreground">{icon}</span>}
      <span className="text-xs">{label}</span>
    </label>
  )
}

interface RadioGroupProps {
  label: string
  value: string
  options: Array<{ value: string; label: string; icon?: React.ReactNode }>
  onChange: (value: string) => void
}

function RadioGroup({ label, value, options, onChange }: RadioGroupProps) {
  return (
    <div className="flex items-center gap-3">
      <span className="text-xs text-muted-foreground">{label}</span>
      <div className="flex gap-1">
        {options.map((option) => (
          <Button size="sm" variant={value === option.value ? 'default' : 'secondary'} aria-pressed={value === option.value}
            key={option.value}
            onClick={() => onChange(option.value)}
          >
            {option.icon}
            {option.label}
          </Button>
        ))}
      </div>
    </div>
  )
}

export function DiffSettings({ settings, onChange }: DiffSettingsProps) {
  const update = (key: keyof DiffSettings, value: any) => {
    onChange({ ...settings, [key]: value })
  }

  return (
    <div className="flex flex-wrap items-center gap-4">
      <RadioGroup
        label="Layout"
        value={settings.layout}
        options={[
          { value: 'stacked', label: 'Stacked', icon: <HugeiconsIcon icon={Rows3Icon} className="size-3" /> },
          { value: 'split', label: 'Split', icon: <HugeiconsIcon icon={Layout2ColumnIcon} className="size-3" /> },
        ]}
        onChange={(val) => update('layout', val)}
      />

      <RadioGroup
        label="Indicators"
        value={settings.indicatorStyle}
        options={[
          { value: 'bars', label: 'Bars', icon: <HugeiconsIcon icon={ListIcon} className="size-3" /> },
          { value: 'classic', label: 'Classic' },
          { value: 'none', label: 'None' },
        ]}
        onChange={(val) => update('indicatorStyle', val)}
      />

      <div className="flex items-center gap-3">
        <SettingToggle
          label="Line numbers"
          icon={<Icon icon={HashIcon} size="sm" />}
          value={settings.showLineNumbers}
          onChange={(val) => update('showLineNumbers', val)}
        />

        <SettingToggle
          label="Word wrap"
          icon={<Icon icon={TextAlignJustifyIcon} size="sm" />}
          value={settings.wordWrap}
          onChange={(val) => update('wordWrap', val)}
        />

        <SettingToggle
          label="Background"
          icon={<Icon icon={GitBranchIcon} size="sm" />}
          value={settings.showBackground}
          onChange={(val) => update('showBackground', val)}
        />
      </div>
    </div>
  )
}
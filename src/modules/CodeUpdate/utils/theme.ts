import type { Config } from '@/types'

/** 仓库更新图片的内置主题；经典原版使用独立模板，其余名称对应 data-theme。 */
export const CODE_UPDATE_THEMES = [
  { name: 'classic', label: '经典原版', description: '经焕新精修的暗黑磨砂玻璃布局' },
  { name: 'porcelain', label: '青瓷笺', description: '温润青瓷绿与暖金点缀的素雅浅色' },
  { name: 'midnight', label: '曜石深空', description: '工作室炭黑质感与冷调冰蓝高光' },
  { name: 'warmpaper', label: '暖笺手札', description: '米白棉纸与赤陶印色的出版级暖调' },
  { name: 'aurora', label: '极光暮夜', description: '深海墨蓝映衬青紫极光的静谧夜色' },
  { name: 'sakura', label: '绯樱晴雪', description: '晴雪纯白底色与绯樱晴叶的清透春意' },
  { name: 'twilight', label: '暮紫星夜', description: '绒感深靛夜空配柔紫与暖珊的点睛层次' },
  { name: 'blueprint', label: '晴空蓝图', description: '微细工程网格与克莱因蓝的利落明朗' }
] as const satisfies readonly { name: Config['CodeUpdate']['Theme']['Name'], label: string, description: string }[]

export const DEFAULT_CODE_UPDATE_THEME: Config['CodeUpdate']['Theme']['Name'] = 'porcelain'

/** 兼容旧版内置主题名，升级后自动过渡到风格对应的重制主题。 */
const LEGACY_THEME_ALIASES: Record<string, Config['CodeUpdate']['Theme']['Name']> = {
  ocean: 'porcelain',
  dark: 'midnight',
  sunset: 'warmpaper',
  forest: 'aurora',
  pink: 'sakura',
  lavender: 'twilight',
  light: 'blueprint'
}

const colorVariables = {
  Background: '--git-bg',
  Surface: '--git-surface',
  Text: '--git-text',
  Muted: '--git-muted',
  Accent: '--git-accent',
  Border: '--git-border'
} as const

function dimension (value: unknown, fallback: number, min: number, max: number) {
  const number = typeof value === 'number' || (typeof value === 'string' && value.trim() !== '') ? Number(value) : NaN
  return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.round(number))) : fallback
}

/** 未配置或无效主题使用青瓷笺；旧版主题名自动映射；新主题只输出校验后的颜色、尺寸变量。 */
export function resolveCodeUpdateTheme (value?: unknown) {
  const settings = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
  const rawName = typeof settings.Name === 'string' ? settings.Name.trim().toLowerCase() : DEFAULT_CODE_UPDATE_THEME
  const mappedName = Object.hasOwn(LEGACY_THEME_ALIASES, rawName) ? LEGACY_THEME_ALIASES[rawName] : rawName
  const theme = CODE_UPDATE_THEMES.find(theme => theme.name === mappedName) ?? CODE_UPDATE_THEMES.find(theme => theme.name === DEFAULT_CODE_UPDATE_THEME)!
  // 切回原版时保留用户的新主题设置，但不将这些覆盖项应用到原始样式。
  if (theme.name === 'classic') return { ...theme, style: '' }
  const variables: string[] = []
  for (const [key, variable] of Object.entries(colorVariables)) {
    const color = settings[key]
    if (typeof color === 'string' && /^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(color.trim())) {
      variables.push(`${variable}:${color.trim().toLowerCase()}`)
    }
  }
  variables.push(`--git-width:${dimension(settings.Width, 640, 520, 1000)}px`)
  variables.push(`--git-radius:${dimension(settings.Radius, 16, 0, 28)}px`)
  return { ...theme, style: variables.join(';') }
}

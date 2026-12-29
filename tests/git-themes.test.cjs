const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { createHarness, item, subscribe, project, plain } = require('./helpers/code-update.cjs')
const { displayFixtures, commitDisplayFixtures, commitDiffDisplayFixtures } = require('./helpers/git-theme-fixtures.cjs')

function declarations (style) {
  return Object.fromEntries(style.split(';').filter(value => value.trim()).map(value => {
    const index = value.indexOf(':')
    return [value.slice(0, index).trim(), value.slice(index + 1).trim()]
  }))
}

const imageCount = message => (Array.isArray(message) ? message : [message]).filter(value => value && typeof value === 'object' && value.type === 'image').length

function installPreviewRouter (h) {
  const commit = {
    sha: 'abcdef123456',
    commit: { message: 'feat: 统一主题', author: { name: 'Alice' }, committer: { name: 'Alice' } },
    author: { avatar_url: '' }, committer: { avatar_url: '' }, parents: []
  }
  const release = { id: 1, node_id: 'release-one', tag_name: 'v1', name: '版本一', body: '版本说明', draft: false, author: { login: 'Alice' } }
  const issues = [item(1), item(2, { labels: ['feature'] })]
  const pull = item(50, { html_url: 'https://github.com/owner/repo/pull/50' })
  h.router = url => {
    if (url.pathname.endsWith('/commits')) return { data: [commit] }
    if (url.pathname.includes('/commits/')) return { data: commit }
    if (url.pathname.endsWith('/releases')) return { data: [release] }
    if (url.pathname.endsWith('/issues')) return { data: issues }
    if (url.pathname.endsWith('/pulls')) return { data: [pull] }
    if (url.pathname.endsWith('/pulls/50')) return { data: pull }
    if (url.pathname.includes('/issues/')) return { data: issues.find(value => String(value.number) === url.pathname.split('/').at(-1)) }
    return { data: [] }
  }
}

test('经典原版、原有主题与 50 套 StyleKit 主题均可选择，未配置或非法配置默认青瓷笺', () => {
  const h = createHarness()
  const { CODE_UPDATE_THEMES, resolveCodeUpdateTheme } = h.load('@CodeUpdate/utils/theme')
  assert.deepEqual(plain(CODE_UPDATE_THEMES.map(value => value.name)), ['classic', 'porcelain', 'midnight', 'warmpaper', 'aurora', 'sakura', 'twilight', 'blueprint', 'dark', 'light', 'ocean', 'forest', 'sunset', 'lavender', 'pink', 'github-style', 'linear-style', 'notion-style', 'stripe-style', 'apple-style', 'developer-terminal', 'macos-vibrancy', 'data-dense', 'corporate-clean', 'minimalist-flat', 'dark-mode', 'fluent-design', 'material-design', 'shopify-clean', 'soft-ui', 'neumorphism', 'claymorphism', 'glassmorphism', 'liquid-glass', 'modern-gradient', 'neo-brutalist', 'neo-brutalist-soft', 'neo-brutalist-playful', 'swiss-style', 'editorial', 'natural-organic', 'scandinavian', 'japanese-fresh', 'korean-minimal', 'wabi-sabi', 'zen-garden', 'ink-wash', 'warm-dashboard', 'terracotta', 'e-ink', 'soft-utility', 'bauhaus', 'art-deco', 'mid-century-modern', 'retro-vintage', 'ukiyo-e-digital', 'risograph', 'paper-craft', 'distill-style', 'cyberpunk-neon', 'synthwave', 'sci-fi-hud', 'neon-gradient', 'frutiger-aero', 'vaporwave'])
  for (const preset of CODE_UPDATE_THEMES) {
    assert.ok(preset.label && preset.description)
    const theme = resolveCodeUpdateTheme({ Name: preset.name })
    assert.equal(theme.name, preset.name)
    assert.equal(theme.label, preset.label)
    if (preset.name === 'classic') assert.equal(theme.style, '')
    else {
      assert.equal(declarations(theme.style)['--git-width'], '640px')
      assert.equal(declarations(theme.style)['--git-radius'], '16px')
    }
  }
  const defaultTheme = resolveCodeUpdateTheme({ Name: 'porcelain' })
  for (const value of [undefined, null, '', 0, [], {}, { Name: '' }, { Name: null }, { Name: 'missing-theme' }, { Name: '__proto__' }, { Name: '" onclick="x' }]) {
    assert.equal(resolveCodeUpdateTheme(value).name, 'porcelain')
    assert.equal(resolveCodeUpdateTheme(value).style, defaultTheme.style)
  }
})

test('主题覆盖仅接受十六进制颜色，拒绝CSS注入与外部资源表达式', () => {
  const h = createHarness()
  const { resolveCodeUpdateTheme } = h.load('@CodeUpdate/utils/theme')
  const valid = declarations(resolveCodeUpdateTheme({
    Name: 'blueprint', Accent: '#aBc', Background: '#fffef8', Surface: '#fff', Text: '#15233b', Muted: '#526078', Border: '#dde4ef'
  }).style)
  for (const key of ['accent', 'bg', 'surface', 'text', 'muted', 'border']) assert.match(valid[`--git-${key}`], /^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/i, key)
  assert.equal(valid['--git-border-override'], '#dde4ef')
  const untrusted = resolveCodeUpdateTheme({
    Name: 'blueprint',
    Accent: '#fff; background-image: url(https://example.invalid/leak)',
    Background: 'url(file:///private.txt)',
    Surface: 'var(--unsafe)',
    Text: '</style><script>alert(1)</script>',
    Muted: '#12345',
    Border: '#ffffffffff'
  })
  const unsafeValues = declarations(untrusted.style)
  for (const key of ['accent', 'bg', 'surface', 'text', 'muted', 'border']) assert.equal(unsafeValues[`--git-${key}`], undefined)
  assert.equal(unsafeValues['--git-border-override'], undefined)
  assert.doesNotMatch(untrusted.style, /url\(|script|var\(|private\.txt/i)
  assert.equal(declarations(resolveCodeUpdateTheme({ Name: 'editorial' }).style)['--git-border-override'], undefined)
  assert.equal(declarations(resolveCodeUpdateTheme({ Name: 'editorial', Border: '#f00' }).style)['--git-border-override'], '#f00')
})

test('主题宽度圆角支持边界与数字文本，空值和非有限值回退且不超范围', () => {
  const h = createHarness()
  const { resolveCodeUpdateTheme } = h.load('@CodeUpdate/utils/theme')
  for (const [width, radius] of [[520, 0], [1000, 28], ['760', '20']]) {
    const style = declarations(resolveCodeUpdateTheme({ Name: 'blueprint', Width: width, Radius: radius }).style)
    assert.equal(style['--git-width'], `${width}px`)
    assert.equal(style['--git-radius'], `${radius}px`)
  }
  for (const value of [undefined, null, '', '   ', NaN, Infinity, -Infinity, 'invalid', '900px']) {
    const style = declarations(resolveCodeUpdateTheme({ Name: 'blueprint', Width: value, Radius: value }).style)
    assert.equal(style['--git-width'], '640px')
    assert.equal(style['--git-radius'], '16px')
  }
  for (const [width, radius] of [[-1, -1], [100000, 100000], [601.75, 16.9]]) {
    const style = declarations(resolveCodeUpdateTheme({ Name: 'blueprint', Width: width, Radius: radius }).style)
    const actualWidth = Number.parseFloat(style['--git-width'])
    const actualRadius = Number.parseFloat(style['--git-radius'])
    assert.ok(Number.isInteger(actualWidth) && actualWidth >= 520 && actualWidth <= 1000)
    assert.ok(Number.isInteger(actualRadius) && actualRadius >= 0 && actualRadius <= 28)
  }
})

test('未配置主题使用青瓷笺，显式经典原版保留独立原模板，两者均遵循分片配置', async () => {
  const h = createHarness({ config: { multiPage: 1 } })
  const { generateScreenshot } = h.load('@CodeUpdate/services/screenshot')
  const content = displayFixtures()
  const result = await generateScreenshot(content, 'default-preview')
  assert.equal(imageCount(result), 2)
  assert.equal(h.screenshots[0].template, 'CodeUpdate/index')
  assert.equal(h.screenshots[0].data.theme.name, 'porcelain')
  assert.equal(declarations(h.screenshots[0].data.theme.style)['--git-width'], '640px')
  assert.equal(h.screenshots[0].options.multiPage, true)
  h.config.CodeUpdate.Theme = { Name: 'classic', Width: 1000, Radius: 0, Accent: '#f00', Background: '#fff', Surface: '#eee', Text: '#111', Muted: '#333', Border: '#999' }
  const configured = plain(h.config.CodeUpdate.Theme)
  const automatic = await generateScreenshot(content, 'legacy-auto')
  assert.ok(Array.isArray(automatic))
  assert.equal(h.screenshots[1].template, 'CodeUpdate/classic')
  assert.equal(h.screenshots[1].data.theme.name, 'classic')
  assert.equal(h.screenshots[1].data.theme.style, '')
  assert.equal(h.screenshots[1].options.multiPage, true)
  assert.deepEqual(plain(h.config.CodeUpdate.Theme), configured)
})

test('新主题切回经典时不套用新配色与布局，再次选择新主题可恢复已存设置', async () => {
  const h = createHarness({ config: { multiPage: -1, Theme: { Name: 'aurora', Width: 720, Radius: 8, Accent: '#217754', Background: '#eff7f0' } } })
  const { generateScreenshot } = h.load('@CodeUpdate/services/screenshot')
  const configured = h.config.CodeUpdate.Theme
  const content = displayFixtures()
  await generateScreenshot(content, 'switch')
  assert.equal(h.screenshots[0].template, 'CodeUpdate/index')
  const originalStyle = h.screenshots[0].data.theme.style
  assert.equal(declarations(originalStyle)['--git-width'], '720px')
  assert.equal(declarations(originalStyle)['--git-accent'], '#217754')
  configured.Name = 'classic'
  await generateScreenshot(content, 'switch')
  assert.equal(h.screenshots[1].template, 'CodeUpdate/classic')
  assert.equal(h.screenshots[1].data.theme.style, '')
  assert.equal(configured.Width, 720)
  assert.equal(configured.Accent, '#217754')
  configured.Name = 'aurora'
  await generateScreenshot(content, 'switch')
  assert.equal(h.screenshots[2].template, 'CodeUpdate/index')
  assert.equal(h.screenshots[2].data.theme.style, originalStyle)
  assert.ok(h.screenshots.every(screenshot => screenshot.options.multiPage === false))
})

test('锅巴默认收起主题配色和布局设置，主题选择保留在折叠组外', () => {
  const h = createHarness()
  const schemas = h.load('@/modules/guoba/schemas/CodeUpdate').CodeUpdate
  const advancedTheme = schemas.find(schema => schema.component === 'GCollapse' && schema.label === '主题颜色与布局进阶配置')
  assert.ok(advancedTheme)
  assert.equal(advancedTheme.componentProps.defaultExpand, false)
  assert.notEqual(advancedTheme.componentProps.canExpand, false)
  assert.deepEqual(plain(advancedTheme.componentProps.schemas.map(schema => schema.field)), [
    'CodeUpdate.Theme.Accent',
    'CodeUpdate.Theme.Background',
    'CodeUpdate.Theme.Surface',
    'CodeUpdate.Theme.Text',
    'CodeUpdate.Theme.Muted',
    'CodeUpdate.Theme.Border',
    'CodeUpdate.Theme.Width',
    'CodeUpdate.Theme.Radius'
  ])
  const topLevelThemeFields = schemas.filter(schema => schema.field?.startsWith('CodeUpdate.Theme.'))
  assert.deepEqual(plain(topLevelThemeFields.map(schema => schema.field)), ['CodeUpdate.Theme.Name'])
})

test('默认YAML、锅巴和渲染器均使用青瓷笺，并保留经典原版及全部新主题入口', () => {
  const h = createHarness()
  const { resolveCodeUpdateTheme } = h.load('@CodeUpdate/utils/theme')
  const defaults = require('yaml').parse(fs.readFileSync(path.join(project, 'resources/config/default_config.yaml'), 'utf8'))
  const schemas = h.load('@/modules/guoba/schemas/CodeUpdate').CodeUpdate
  const selection = schemas.find(schema => schema.field === 'CodeUpdate.Theme.Name')
  assert.equal(defaults.CodeUpdate.Theme.Name, 'porcelain')
  assert.equal(selection.defaultValue, defaults.CodeUpdate.Theme.Name)
  assert.equal(resolveCodeUpdateTheme().name, defaults.CodeUpdate.Theme.Name)
  assert.equal(resolveCodeUpdateTheme({ Name: 'invalid' }).name, defaults.CodeUpdate.Theme.Name)
  assert.deepEqual(plain(selection.componentProps.options.map(option => option.value)), ['classic', 'porcelain', 'midnight', 'warmpaper', 'aurora', 'sakura', 'twilight', 'blueprint', 'dark', 'light', 'ocean', 'forest', 'sunset', 'lavender', 'pink', 'github-style', 'linear-style', 'notion-style', 'stripe-style', 'apple-style', 'developer-terminal', 'macos-vibrancy', 'data-dense', 'corporate-clean', 'minimalist-flat', 'dark-mode', 'fluent-design', 'material-design', 'shopify-clean', 'soft-ui', 'neumorphism', 'claymorphism', 'glassmorphism', 'liquid-glass', 'modern-gradient', 'neo-brutalist', 'neo-brutalist-soft', 'neo-brutalist-playful', 'swiss-style', 'editorial', 'natural-organic', 'scandinavian', 'japanese-fresh', 'korean-minimal', 'wabi-sabi', 'zen-garden', 'ink-wash', 'warm-dashboard', 'terracotta', 'e-ink', 'soft-utility', 'bauhaus', 'art-deco', 'mid-century-modern', 'retro-vintage', 'ukiyo-e-digital', 'risograph', 'paper-craft', 'distill-style', 'cyberpunk-neon', 'synthwave', 'sci-fi-hud', 'neon-gradient', 'frutiger-aero', 'vaporwave'])

  const { STYLEKIT_THEMES } = h.load('@CodeUpdate/utils/stylekitThemes')
  const css = fs.readFileSync(path.join(project, 'resources/CodeUpdate/stylekit-themes.css'), 'utf8')
  const html = fs.readFileSync(path.join(project, 'resources/CodeUpdate/index.html'), 'utf8')
  assert.equal(STYLEKIT_THEMES.length, 50)
  assert.ok(html.includes('CodeUpdate/stylekit-themes.css'))
  assert.doesNotMatch(css, /--git-(?:shadow|card-highlight):\s*none\b/)
  for (const preset of STYLEKIT_THEMES) {
    assert.ok(css.includes(`.container[data-theme="${preset.name}"]`), `${preset.name}: missing theme css`)
    const theme = resolveCodeUpdateTheme({ Name: preset.name, Accent: '#123456', Text: '#abcdef', Surface: '#112233', Border: '#fedcba', Background: '#221133' })
    assert.equal(theme.name, preset.name)
    const vars = declarations(theme.style)
    assert.equal(vars['--git-accent'], '#123456')
    assert.equal(vars['--git-text'], '#abcdef')
    assert.equal(vars['--git-surface'], '#112233')
    assert.equal(vars['--git-border'], '#fedcba')
    assert.equal(vars['--git-bg'], '#221133')
  }
})

test('截图每次读取主题和分片配置，达到阈值时返回全部分片', async () => {
  const h = createHarness({ config: { multiPage: 4, Theme: { Name: 'porcelain', Accent: '#135ace', Width: 720, Radius: 12 } } })
  const { generateScreenshot } = h.load('@CodeUpdate/services/screenshot')
  const content = displayFixtures()
  const result = await generateScreenshot(content, 'preview')
  assert.equal(imageCount(result), 2)
  assert.equal(h.screenshots[0].options.multiPage, true)
  assert.equal(h.screenshots[0].data.theme.name, 'porcelain')
  assert.equal(h.screenshots[0].data.renderInfo.repositories, 2)
  assert.equal(h.screenshots[0].data.renderInfo.updates, 4)
  assert.equal(declarations(h.screenshots[0].data.theme.style)['--git-width'], '720px')
  h.config.CodeUpdate.Theme = { Name: 'warmpaper' }
  h.config.CodeUpdate.multiPage = 5
  assert.equal(imageCount(await generateScreenshot(content, 'preview')), 1)
  assert.equal(h.screenshots[1].options.multiPage, false)
  assert.equal(h.screenshots[1].data.theme.name, 'warmpaper')
})

test('公共提交卡片按平台、仓库和分支区分，保留原顺序、其他动态与原始分片计数', async () => {
  const h = createHarness({ config: { multiPage: 6 } })
  const { generateScreenshot } = h.load('@CodeUpdate/services/screenshot')
  const [first, second, third, fourth, development, release] = commitDisplayFixtures()
  const otherRepo = { ...fourth, name: { ...fourth.name, repo: 'KaguyaJs/Other-Plugin' } }
  const otherProvider = { ...fourth, name: { ...fourth.name, source: 'Gitee' } }
  const content = [first, release, development, second, otherRepo, { ...third, name: { ...third.name, source: 'github' } }, otherProvider, fourth]
  const original = plain(content)
  await generateScreenshot(content, 'grouped')
  const { data, options } = h.screenshots[0]
  assert.deepEqual(plain(content), original)
  assert.deepEqual(data.lifeData, original)
  assert.equal(data.renderInfo.updates, 8)
  assert.equal(data.renderInfo.repositories, 3)
  assert.equal(data.renderCards.length, 5)
  assert.deepEqual(data.renderCards[0].commits.map(value => value.name.sha), ['F15D6C0', '977665B', '509CE77', 'A26C8D1'])
  assert.equal(data.renderCards[1].release, true)
  assert.equal(data.renderCards[2].name.branch, 'dev')
  assert.equal(data.renderCards[2].commits.length, 1)
  assert.equal(data.renderCards[3].name.repo, 'KaguyaJs/Other-Plugin')
  assert.equal(data.renderCards[4].name.source, 'Gitee')
  assert.equal(options.multiPage, true, '分片阈值继续按八条更新计算')
})

test('全部主题将同分支四条提交显示为一张卡片，逐条详情和其他分支完整保留', async () => {
  const h = createHarness({ config: { multiPage: -1 } })
  const { CODE_UPDATE_THEMES } = h.load('@CodeUpdate/utils/theme')
  const { generateScreenshot } = h.load('@CodeUpdate/services/screenshot')
  const template = require('art-template')
  const content = commitDisplayFixtures()
  for (const preset of CODE_UPDATE_THEMES) {
    h.config.CodeUpdate.Theme = { Name: preset.name }
    await generateScreenshot(content, preset.name)
    const { data, template: name } = h.screenshots.at(-1)
    const html = template(path.join(project, 'resources', `${name}.html`), { ...data, pluResPath: path.join(project, 'resources'), sys: { scale: '', copyright: 'fixture' } })
    assert.equal((html.match(/class="item /g) || []).length, 3, `${preset.name}: 公共提交、独立 dev 提交、发布各一张`)
    assert.equal((html.match(/class="commit-entry"/g) || []).length, 4, `${preset.name}: 四条提交详情`)
    assert.equal((html.match(/class="branch-ref"/g) || []).length, preset.name === 'classic' ? 1 : 3)
    assert.ok(html.includes('4 COMMITS') && html.includes('按提交顺序'))
    for (const sha of ['F15D6C0', '977665B', '509CE77', 'A26C8D1', 'D12A640']) assert.ok(html.includes(sha), `${preset.name}: ${sha}`)
    for (const text of ['Lin', 'Alice', '12 分钟前', '5 分钟前', '中文翻译', '+86', '-24', 'RELEASE', '多条提交共用一张卡片']) {
      if (text === 'RELEASE' && preset.name === 'classic') continue
      assert.ok(html.includes(text), `${preset.name}: ${text}`)
    }
    assert.ok(html.indexOf('F15D6C0') < html.indexOf('977665B') && html.indexOf('977665B') < html.indexOf('509CE77'))
  }
})

test('所有主题的合并、单条提交和PR共用简洁diff，保留真实文件数与安全转义', async () => {
  const h = createHarness({ config: { multiPage: -1 } })
  const { CODE_UPDATE_THEMES } = h.load('@CodeUpdate/utils/theme')
  const { generateScreenshot } = h.load('@CodeUpdate/services/screenshot')
  const template = require('art-template')
  const resources = path.join(project, 'resources')
  const content = [...commitDiffDisplayFixtures(), displayFixtures()[2]]
  content[0].diff.files[0].filename = '<img src=x>.ts'
  content[0].diff.files[0].lines[3].text = '+<script>alert("code")</script>'
  for (const preset of CODE_UPDATE_THEMES) {
    h.config.CodeUpdate.Theme = { Name: preset.name }
    await generateScreenshot(content, preset.name)
    const { data, template: name } = h.screenshots.at(-1)
    const source = fs.readFileSync(path.join(resources, `${name}.html`), 'utf8')
    for (const useString of [false, true]) {
      const values = { ...data, _res_path: resources, pluResPath: useString ? pathToFileURL(resources).href : resources, sys: { scale: '', copyright: 'fixture' } }
      const html = useString ? template.render(source, values) : template(path.join(resources, `${name}.html`), values)
      assert.equal((html.match(/class="pr-diff"/g) || []).length, 5, preset.name)
      for (const text of ['8 个文件 · 仅列出 1 个', '1 个文件', 'resources/logo.png', '未提供文本diff']) assert.ok(html.includes(text), `${preset.name}: ${text}`)
      assert.doesNotMatch(html, /代码 Diff|已展开|已收起|至少|查看完整 Diff|提交原文|PR原文|diff-heading|diff-state|diff-link/)
      assert.doesNotMatch(html, /Diff暂不可用|<script>|<img src=x>/)
      assert.deepEqual(data.lifeData[2].stats, { files: 3, additions: 48, deletions: 16 })
      assert.match(html, /(?:&lt;|&#60;)script(?:&gt;|&#62;)/)
      assert.match(html, /(?:&lt;|&#60;)img src=x(?:&gt;|&#62;)\.ts/)
      assert.equal((html.match(/class="commit-entry"/g) || []).length, 4)
    }
  }
})

test('共享diff模板区分真实零文件、未知总数和不可用，不将显示上限当作总数', () => {
  const template = require('art-template')
  const filename = path.join(project, 'resources/CodeUpdate/diff.html')
  const sample = commitDiffDisplayFixtures()[1].diff
  const exact = template(filename, { diff: sample })
  assert.match(exact, /8 个文件 · 仅列出 1 个/)
  const unknown = template(filename, { diff: { ...sample, fileCount: null } })
  assert.match(unknown, /文件总数未知 · 已列出 1 个/)
  const empty = template(filename, { diff: { ...sample, fileCount: 0, hasMoreFiles: false, files: [] } })
  assert.match(empty, />0 个文件</)
  assert.doesNotMatch(empty, /文件总数未知|已列出|仅列出/)
  const unavailable = template(filename, { diff: { ...sample, unavailable: 'Diff暂不可用，请查看PR原文' } })
  assert.match(unavailable, />Diff暂不可用</)
  for (const html of [exact, unknown, empty, unavailable]) {
    assert.doesNotMatch(html, /代码 Diff|已展开|已收起|至少|查看完整 Diff|提交原文|PR原文|<a\b/)
  }
})

test('所有主题的提交、合并及PR在统计不完整时只显示已知值', async () => {
  const h = createHarness({ config: { multiPage: -1 } })
  const { CODE_UPDATE_THEMES } = h.load('@CodeUpdate/utils/theme')
  const { generateScreenshot } = h.load('@CodeUpdate/services/screenshot')
  const template = require('art-template')
  const resources = path.join(project, 'resources')
  const [first, second, , , development] = commitDisplayFixtures()
  const pull = displayFixtures()[2]
  first.stats = { additions: 2 }
  second.stats = { files: 5 }
  development.stats = { deletions: 3 }
  pull.stats = { files: 9 }
  delete pull.diff
  for (const preset of CODE_UPDATE_THEMES) {
    h.config.CodeUpdate.Theme = { Name: preset.name }
    await generateScreenshot([first, second, development, pull], preset.name)
    const { data, template: name } = h.screenshots.at(-1)
    const html = template(path.join(resources, `${name}.html`), { ...data, _res_path: resources, pluResPath: resources, sys: { scale: '', copyright: 'fixture' } })
    const stats = [...html.matchAll(/<div class="stats">([\s\S]*?)<\/div>/g)].map(match => match[1].replace(/\s+/g, ' ').trim())
    assert.equal(stats.length, 4, preset.name)
    assert.match(stats[0], /class="additions">\+2</)
    assert.doesNotMatch(stats[0], /个文件|deletions/)
    assert.match(stats[1], /class="file-count">5<\/span> 个文件/)
    assert.doesNotMatch(stats[1], /additions|deletions/)
    assert.match(stats[2], /class="deletions">-3</)
    assert.doesNotMatch(stats[2], /个文件|additions/)
    assert.match(stats[3], /class="file-count">9<\/span> 个文件发生了变化/)
    assert.doesNotMatch(stats[3], /影响行数|additions|deletions/)
  }
})

test('模板字符串渲染兼容没有filename的Yunzai后端，资源URL与子模板文件路径分别解析', async () => {
  const h = createHarness({ config: { multiPage: -1 } })
  const { CODE_UPDATE_THEMES } = h.load('@CodeUpdate/utils/theme')
  const { generateScreenshot } = h.load('@CodeUpdate/services/screenshot')
  const template = require('art-template')
  const resources = path.join(project, 'resources')
  for (const preset of CODE_UPDATE_THEMES) {
    h.config.CodeUpdate.Theme = { Name: preset.name }
    await generateScreenshot(commitDisplayFixtures(), preset.name)
    const { data, template: name } = h.screenshots.at(-1)
    const source = fs.readFileSync(path.join(resources, `${name}.html`), 'utf8')
    for (const pluResPath of [resources, pathToFileURL(resources).href]) {
      const html = template.render(source, { ...data, _res_path: resources, pluResPath, sys: { scale: '', copyright: 'fixture' } })
      assert.equal((html.match(/class="commit-entry"/g) || []).length, 4, preset.name)
      assert.equal((html.match(/class="item /g) || []).length, 3, preset.name)
      assert.ok(html.includes(`${pluResPath}/CodeUpdate/icon/branch.svg`))
      for (const sha of ['F15D6C0', '977665B', '509CE77', 'A26C8D1']) assert.ok(html.includes(sha), `${preset.name}: ${sha}`)
    }
  }
})

test('多个推送组主动推送只汇总一次，去重后全部分片与活动链接同次回复', async () => {
  const h = createHarness({ config: { multiPage: 1, Activity: { BatchSize: 1, InitialLimit: 20, SendLinks: true } } })
  subscribe(h, 'commits', { branch: 'main' }, 1)
  subscribe(h, 'commits', { branch: 'main' }, 2)
  subscribe(h, 'commits', { branch: 'dev' }, 3)
  subscribe(h, 'releases', { includeDrafts: true }, 1)
  subscribe(h, 'releases', { includeDrafts: false }, 2)
  subscribe(h, 'issues', { labels: ['bug'] }, 1)
  subscribe(h, 'issues', {}, 2)
  subscribe(h, 'issues', { labels: ['feature'] }, 3)
  subscribe(h, 'pulls', {}, 2)
  installPreviewRouter(h)
  const replies = []
  const result = await h.load('@CodeUpdate').CodeUpdate(false, { user_id: 999, reply: async message => { replies.push(message); return true } })
  assert.equal(result, 1)
  assert.equal(h.screenshots.length, 1)
  assert.equal(h.screenshots[0].template, 'CodeUpdate/index')
  assert.equal(h.screenshots[0].data.theme.name, 'porcelain')
  assert.equal(h.screenshots[0].options.multiPage, true)
  const visible = h.screenshots[0].data.lifeData
  assert.equal(visible.length, 6)
  assert.deepEqual(visible.filter(value => value.name.branch).map(value => value.name.branch).sort(), ['dev', 'main'])
  assert.equal(visible.filter(value => value.release).length, 1)
  assert.deepEqual(visible.filter(value => value.activity).map(value => `${value.detail.kind}:${value.detail.number}`).sort(), ['Issue:1', 'Issue:2', 'PR:50'])
  const imageReplies = replies.filter(message => imageCount(message))
  assert.equal(imageReplies.length, 1)
  assert.deepEqual(plain(imageReplies[0].filter(value => typeof value === 'object')), [{ type: 'image', file: 'page1' }, { type: 'image', file: 'page2' }])
  const links = imageReplies[0].filter(value => typeof value === 'string').join('\n').trim().split('\n').sort()
  assert.deepEqual(plain(links), ['https://github.com/owner/repo/issues/1', 'https://github.com/owner/repo/issues/2', 'https://github.com/owner/repo/pull/50'])
  assert.equal(h.deliveries.length, 0)
  assert.equal(h.store.size, 0)
  assert.equal(h.redisWrites.length, 0)
})

for (const theme of ['classic', 'blueprint']) {
  for (const [threshold, pages, label] of [[4, 1, '低于阈值'], [3, 2, '等于阈值'], [-1, 1, '关闭分片']]) {
    test(`${theme}主动汇总在${label}时按配置渲染，所有图片一次回复`, async () => {
      const h = createHarness({ config: { multiPage: threshold, Theme: { Name: theme } } })
      subscribe(h, 'issues', {}, 1)
      subscribe(h, 'issues', { labels: ['bug'] }, 2)
      subscribe(h, 'pulls', {}, 3)
      installPreviewRouter(h)
      const replies = []
      const result = await h.load('@CodeUpdate').CodeUpdate(false, { user_id: 999, reply: async message => { replies.push(message); return true } })
      assert.equal(result, 1)
      assert.equal(h.screenshots.length, 1)
      assert.equal(h.screenshots[0].template, theme === 'classic' ? 'CodeUpdate/classic' : 'CodeUpdate/index')
      assert.equal(h.screenshots[0].data.lifeData.length, 3)
      assert.equal(h.screenshots[0].options.multiPage, pages > 1)
      const imageReplies = replies.filter(message => imageCount(message))
      assert.equal(imageReplies.length, 1)
      assert.equal(imageCount(imageReplies[0]), pages)
      assert.equal(h.deliveries.length, 0)
      assert.equal(h.store.size, 0)
      assert.equal(h.redisWrites.length, 0)
    })
  }
}

test('手动合并图渲染失败仅报告一次失败，不推进自动状态或降级成逐组发送', async () => {
  const h = createHarness({ config: { multiPage: 1, Activity: { BatchSize: 1 } } })
  subscribe(h, 'issues', {}, 1)
  subscribe(h, 'pulls', {}, 2)
  installPreviewRouter(h)
  h.render = false
  const replies = []
  const result = await h.load('@CodeUpdate').CodeUpdate(false, { user_id: 999, reply: async message => { replies.push(message); return true } })
  assert.equal(result, false)
  assert.equal(h.screenshots.length, 1)
  assert.equal(h.deliveries.length, 0)
  assert.equal(h.redisWrites.length, 0)
  assert.equal(replies.filter(message => typeof message === 'string' && message.includes('截图失败')).length, 1)
})

test('合并渲染抛异常时回复失败并释放检查锁，下次预览可恢复且自动状态不变', async () => {
  const h = createHarness({ config: { multiPage: 1, Activity: { BatchSize: 1 } } })
  subscribe(h, 'issues', {}, 1)
  subscribe(h, 'pulls', {}, 2)
  installPreviewRouter(h)
  h.renderError = new Error('fixture browser screenshot failed')
  const replies = []
  const event = { user_id: 999, reply: async message => { replies.push(message); return true } }
  const { CodeUpdate } = h.load('@CodeUpdate')
  assert.equal(await CodeUpdate(false, event), false)
  assert.equal(h.screenshots.length, 1)
  assert.equal(replies.filter(message => typeof message === 'string' && message.includes('截图失败')).length, 1)
  assert.equal(h.redisWrites.length, 0)
  assert.equal(h.deliveries.length, 0)
  h.renderError = undefined
  assert.equal(await CodeUpdate(false, event), 1)
  assert.equal(h.screenshots.length, 2)
  assert.equal(replies.filter(message => imageCount(message)).length, 1)
  assert.equal(h.redisWrites.length, 0)
})

test('所有主题兼容四类卡片与代码差异，缺少主题数据的旧模板调用仍能渲染', () => {
  const h = createHarness()
  const { CODE_UPDATE_THEMES, resolveCodeUpdateTheme } = h.load('@CodeUpdate/utils/theme')
  const template = require('art-template')
  const data = { lifeData: displayFixtures(), pluResPath: path.join(project, 'resources'), sys: { scale: '', copyright: 'fixture' } }
  for (const preset of CODE_UPDATE_THEMES) {
    const filename = path.join(project, 'resources/CodeUpdate', preset.name === 'classic' ? 'classic.html' : 'index.html')
    const html = template(filename, { ...data, theme: resolveCodeUpdateTheme({ Name: preset.name }), renderInfo: { repositories: 2, updates: 4 } })
    if (preset.name === 'classic') {
      assert.match(html, /CodeUpdate\/classic\.css/)
      assert.match(html, /Git仓库更新推送/)
      assert.doesNotMatch(html, /header-kicker|--git-width|--git-accent/)
    } else assert.match(html, new RegExp(`data-theme="${preset.name}"`))
    for (const text of ['PR #128', 'Issue #64', 'release-card', '已折叠 2 个文件', 'diff-add', 'diff-delete', '中文翻译']) assert.ok(html.includes(text), `${preset.name}: ${text}`)
  }
  for (const filename of ['classic.html', 'index.html']) {
    const html = template(path.join(project, 'resources/CodeUpdate', filename), data)
    if (filename === 'index.html') {
      assert.match(html, /data-theme="porcelain"/)
      assert.match(html, /青瓷笺/)
    } else assert.match(html, /CodeUpdate\/classic\.css/)
  }
})

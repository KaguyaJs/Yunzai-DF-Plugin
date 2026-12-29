const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { pathToFileURL } = require('node:url')
const template = require('art-template')
const puppeteer = require('puppeteer')
const { createHarness, project } = require('./helpers/code-update.cjs')
const { displayFixtures, commitDisplayFixtures, commitDiffDisplayFixtures } = require('./helpers/git-theme-fixtures.cjs')

const escapeHtml = value => String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character])

async function main () {
  const args = process.argv.slice(2).filter(value => value !== '--')
  const output = path.resolve((args[0] === '--output' ? args[1] : args[0]) || path.join(os.tmpdir(), 'yunzai-df-git-themes'))
  await fs.mkdir(output, { recursive: true })
  const harness = createHarness()
  const { CODE_UPDATE_THEMES, resolveCodeUpdateTheme } = harness.load('@CodeUpdate/utils/theme')
  const { groupCommitCards } = harness.load('@CodeUpdate/utils/cards')
  const newThemeCount = CODE_UPDATE_THEMES.filter(preset => preset.name !== 'classic').length
  const data = {
    lifeData: displayFixtures(),
    _res_path: path.join(project, 'resources'),
    pluResPath: pathToFileURL(path.join(project, 'resources')).href,
    sys: { scale: '', copyright: 'Created By Yunzai &amp; DF-Plugin' },
    renderInfo: { repositories: 2, updates: 4 }
  }
  const browser = await puppeteer.launch({
    headless: true,
    args: ['--allow-file-access-from-files', '--disable-background-networking', '--disable-component-update', '--no-first-run'],
    defaultViewport: { width: 1200, height: 900, deviceScaleFactor: 1 }
  })
  const reports = []
  try {
    const page = await browser.newPage()
    const blockedRequests = []
    const failedRequests = []
    const errors = []
    await page.setRequestInterception(true)
    page.on('request', request => {
      if (/^(?:file|data|about|blob):/.test(request.url())) void request.continue()
      else {
        blockedRequests.push(request.url())
        void request.abort()
      }
    })
    page.on('requestfailed', request => failedRequests.push({ url: request.url(), type: request.resourceType(), error: request.failure()?.errorText }))
    page.on('response', response => { if (response.status() >= 400) failedRequests.push({ url: response.url(), status: response.status() }) })
    page.on('pageerror', error => errors.push(error.message))
    const cases = [
      ...CODE_UPDATE_THEMES.map(preset => ({ ...preset, themeName: preset.name, scale: 1, overview: true })),
      { ...CODE_UPDATE_THEMES.find(preset => preset.name === 'classic'), name: 'classic-2x', themeName: 'classic', scale: 2 },
      { ...CODE_UPDATE_THEMES.find(preset => preset.name === 'blueprint'), name: 'blueprint-2x', themeName: 'blueprint', scale: 2 },
      { name: 'blueprint-compact', label: '晴空蓝图 · 紧凑', themeName: 'blueprint', scale: 1, settings: { Width: 520, Radius: 0 }, longContent: true },
      {
        name: 'midnight-wide', label: '曜石深空 · 自定义', themeName: 'midnight', scale: 1,
        settings: { Width: 1000, Radius: 28, Background: '#10232f', Surface: '#172f3e', Text: '#e7f3fa', Muted: '#a5c1d1', Accent: '#7ce0ca', Border: '#365563' }
      },
      ...CODE_UPDATE_THEMES.map(preset => ({ ...preset, name: `${preset.name}-commits`, themeName: preset.name, scale: 1, grouped: true })),
      { name: 'porcelain-commits-focus', label: '青瓷笺 · 连续提交', themeName: 'porcelain', scale: 1, grouped: true, focused: true },
      { name: 'classic-commits-2x', label: '经典原版 · 连续提交', themeName: 'classic', scale: 2, grouped: true },
      { name: 'sakura-commits-compact', label: '绯樱晴雪 · 紧凑', themeName: 'sakura', scale: 1, settings: { Width: 520, Radius: 0 }, grouped: true, longCommits: true },
      { name: 'midnight-commits-wide', label: '曜石深空 · 宽版', themeName: 'midnight', scale: 2, settings: { Width: 1000, Radius: 28 }, grouped: true },
      { name: 'warmpaper-commits-backlog', label: '暖笺手札 · 提交积压', themeName: 'warmpaper', scale: 1, grouped: true, backlog: true },
      { name: 'classic-commits-diff', label: '经典原版 · 提交diff', themeName: 'classic', scale: 1, grouped: true, commitDiff: true },
      { name: 'porcelain-commits-diff', label: '青瓷笺 · 提交diff', themeName: 'porcelain', scale: 1, grouped: true, commitDiff: true, focused: true },
      { name: 'blueprint-commits-diff-compact', label: '晴空蓝图 · 紧凑提交diff', themeName: 'blueprint', scale: 1, settings: { Width: 520, Radius: 0 }, grouped: true, commitDiff: true },
      { name: 'porcelain-commit-diff', label: '青瓷笺 · 单条提交diff', themeName: 'porcelain', scale: 1, commitDiff: true, single: true },
      { name: 'classic-commit-fallback', label: '经典原版 · diff回退', themeName: 'classic', scale: 1, commitDiff: true, single: true, fallback: true },
      { name: 'porcelain-commit-fallback', label: '青瓷笺 · diff回退', themeName: 'porcelain', scale: 1, commitDiff: true, single: true, fallback: true }
    ]
    for (const preset of cases) {
      const classic = preset.themeName === 'classic'
      const theme = resolveCodeUpdateTheme({ Name: preset.themeName, ...preset.settings })
      const htmlPath = path.join(output, `${preset.name}.html`)
      const imagePath = path.join(output, `${preset.name}.png`)
      await page.setViewport({ width: preset.scale > 1 ? 1440 : 1200, height: 900, deviceScaleFactor: 1 })
      // The original stylesheet has its own default scale; runtime always overrides it too.
      const sys = { ...data.sys, scale: `style="transform:scale(${preset.scale})"` }
      let lifeData = structuredClone(preset.commitDiff ? commitDiffDisplayFixtures() : preset.grouped ? commitDisplayFixtures() : data.lifeData)
      if (preset.single) {
        const index = preset.fallback ? 2 : 4
        lifeData = lifeData.slice(index, index + 1)
      }
      if (preset.focused) lifeData = lifeData.filter(item => item.name.branch === 'main')
      if (preset.longCommits) {
        for (const item of lifeData.filter(item => item.name.branch === 'main')) {
          item.name.repo = 'VeryLongOrganizationName/a-repository-name-that-is-deliberately-long-for-layout-verification'
          item.name.branch = 'feature/very-long-branch-name-without-extra-spaces-to-check-wrapping'
        }
        lifeData[1].time_info = '<span>VeryLongAuthorNameWithoutSpacesForLayoutVerification</span> 编写于 <span>18 分钟前</span>，并由 <span>AnotherVeryLongCommitterNameWithoutSpaces</span> 提交于 <span>12 分钟前</span>'
        lifeData[2].text += '<pre><code>src/modules/CodeUpdate/services/a-very-long-filename-without-spaces-for-verifying-commit-card-overflow.ts</code></pre>'
      }
      if (preset.backlog) {
        lifeData = Array.from({ length: 20 }, (_, index) => ({
          ...lifeData[index % 4],
          name: { ...lifeData[index % 4].name, sha: `ABC${String(index).padStart(4, '0')}` }
        }))
      }
      if (preset.longContent) {
        lifeData[0].name.repo = 'VeryLongOrganizationName/a-repository-name-that-is-deliberately-long-for-layout-verification'
        lifeData[0].name.branch = 'feature/very-long-branch-name-without-extra-spaces-to-check-wrapping'
        lifeData[2].diff.files[0].filename = 'packages/a-really-long-package-name/src/modules/CodeUpdate/services/aggregate-all-configured-repositories-into-one-image.ts'
        lifeData[2].diff.files[0].lines[3].text += '.map((repository) => repository.subscriptions.filter((subscription) => subscription.enabled))'
      }
      const renderCards = groupCommitCards(lifeData)
      const templatePath = path.join(project, 'resources/CodeUpdate', classic ? 'classic.html' : 'index.html')
      await fs.writeFile(htmlPath, template(templatePath, {
        ...data,
        lifeData,
        renderCards,
        sys,
        theme,
        renderInfo: { repositories: new Set(lifeData.map(item => JSON.stringify([item.name.source.toLowerCase(), item.name.repo]))).size, updates: lifeData.length }
      }))
      await page.goto(pathToFileURL(htmlPath).href, { waitUntil: 'networkidle0' })
      await page.evaluate(async () => {
        await document.fonts.ready
        await Promise.all([...document.images].map(image => image.complete ? Promise.resolve() : new Promise(resolve => { image.onload = resolve; image.onerror = resolve })))
      })
      const metrics = await page.evaluate(() => {
        const container = document.querySelector('#container')
        const bounds = container.getBoundingClientRect()
        const selectors = '.item, .text, .repo-name, .branch, .branch-ref, .desc, .activity-body, .release-assets, .pr-diff, .diff-file, .diff-line, .diff-file-heading, .activity-labels, .commit-list, .commit-entry, .commit-entry-body, .commit-entry-footer, .commit-entry-extras, .commit-sha, .time-info'
        const overflow = [...container.querySelectorAll(selectors)].filter(element => {
          const rect = element.getBoundingClientRect()
          return rect.right > bounds.right + 1 || rect.left < bounds.left - 1 || element.scrollWidth > element.clientWidth + 1
        }).map(element => element.className)
        return {
          width: Math.round(bounds.width), height: Math.round(bounds.height),
          cards: container.querySelectorAll('.item').length,
          commitEntries: container.querySelectorAll('.commit-entry').length,
          borderRadius: getComputedStyle(container.querySelector('.item')).borderRadius,
          colors: Object.fromEntries(['bg', 'surface', 'text', 'muted', 'accent', 'border'].map(name => [name, getComputedStyle(container).getPropertyValue(`--git-${name}`).trim()])),
          loadedFonts: [...document.fonts].map(font => ({ family: font.family, status: font.status })),
          brokenImages: [...container.querySelectorAll('img')].filter(image => !image.complete || image.naturalWidth === 0).map(image => image.src),
          overflow
        }
      })
      if (classic) {
        assert.ok(metrics.width >= 500 * preset.scale && metrics.width <= 630 * preset.scale, `${preset.name}: original responsive container width`)
        assert.ok(Object.values(metrics.colors).every(color => color === ''), `${preset.name}: original palette must not depend on new theme variables`)
      } else assert.equal(metrics.width, (preset.settings?.Width ?? 640) * preset.scale, `${preset.name}: expected card width including rendering scale`)
      assert.equal(metrics.borderRadius, `${preset.settings?.Radius ?? 16}px`, `${preset.name}: configured card radius`)
      for (const [option, color] of Object.entries({ Background: 'bg', Surface: 'surface', Text: 'text', Muted: 'muted', Accent: 'accent', Border: 'border' })) {
        if (preset.settings?.[option]) assert.equal(metrics.colors[color], preset.settings[option], `${preset.name}: ${option} override`)
      }
      assert.equal(metrics.cards, renderCards.length, `${preset.name}: every rendered card must be present`)
      assert.equal(metrics.commitEntries, preset.grouped ? preset.backlog ? 20 : 4 : 0, `${preset.name}: every grouped commit must be present`)
      for (const family of classic ? ['font', 'Orbitron-Bold'] : ['DF Sans', 'DF Mono']) assert.ok(metrics.loadedFonts.some(font => font.family.replace(/["']/g, '') === family && font.status === 'loaded'), `${preset.name}: ${family} must load`)
      assert.deepEqual(metrics.brokenImages, [], `${preset.name}: local artwork must load`)
      assert.deepEqual(metrics.overflow, [], `${preset.name}: content must remain within the image`)
      assert.deepEqual(failedRequests, [], `${preset.name}: styles, fonts and local assets must load`)
      const container = await page.$('#container')
      await container.screenshot({ path: imagePath })
      reports.push({ name: preset.name, label: preset.label, description: preset.description, scale: preset.scale, overview: !!preset.overview, image: imagePath, ...metrics })
    }

    const { STYLEKIT_THEMES } = harness.load('@CodeUpdate/utils/stylekitThemes')
    const customColors = { Surface: '#112233', Text: '#f2f2f2', Border: '#abcdef', Background: '#0f172a', Accent: '#e4b863' }
    const restoredShadowThemes = new Set(['apple-style', 'developer-terminal', 'data-dense', 'corporate-clean', 'material-design', 'shopify-clean', 'scandinavian', 'japanese-fresh', 'korean-minimal', 'ink-wash', 'soft-utility', 'dark-mode'])
    for (const preset of STYLEKIT_THEMES) {
      const htmlPath = path.join(output, `${preset.name}-custom-colors.html`)
      await page.setViewport({ width: 1200, height: 900, deviceScaleFactor: 1 })
      await fs.writeFile(htmlPath, template(path.join(project, 'resources/CodeUpdate/index.html'), {
        ...data,
        lifeData: data.lifeData,
        renderCards: groupCommitCards(data.lifeData),
        sys: { ...data.sys, scale: '' },
        theme: resolveCodeUpdateTheme({ Name: preset.name, ...customColors }),
        renderInfo: { repositories: 2, updates: data.lifeData.length }
      }))
      await page.goto(pathToFileURL(htmlPath).href, { waitUntil: 'networkidle0' })
      const computed = await page.evaluate(() => {
        const container = document.querySelector('#container')
        const item = container.querySelector('.item')
        const heads = [...container.querySelectorAll('.desc .head')]
        const containerStyle = getComputedStyle(container)
        const hr = container.querySelector('.desc hr')
        return {
          itemBg: getComputedStyle(item).backgroundColor,
          borderTop: getComputedStyle(item).borderTopColor,
          borderBottom: getComputedStyle(item).borderBottomColor,
          statsBorderTop: getComputedStyle(container.querySelector('.stats')).borderTopColor,
          hrBorderTop: hr ? getComputedStyle(hr).borderTopColor : null,
          repoColor: getComputedStyle(container.querySelector('.repo-name')).color,
          headColors: [...new Set(heads.map(el => getComputedStyle(el).color))],
          headCount: heads.length,
          containerBg: containerStyle.backgroundColor,
          bgImage: containerStyle.backgroundImage,
          itemShadow: getComputedStyle(item).boxShadow,
          shadowListValid: CSS.supports('box-shadow', `${containerStyle.getPropertyValue('--git-shadow').trim()}, ${containerStyle.getPropertyValue('--git-card-highlight').trim()}`)
        }
      })
      assert.equal(computed.itemBg, 'rgb(17, 34, 51)', `${preset.name}: custom Surface applies to card background`)
      assert.equal(computed.borderTop, 'rgb(171, 205, 239)', `${preset.name}: custom Border applies to card top border`)
      assert.equal(computed.borderBottom, 'rgb(171, 205, 239)', `${preset.name}: custom Border applies to card bottom border`)
      assert.equal(computed.statsBorderTop, 'rgb(171, 205, 239)', `${preset.name}: custom Border applies to stats divider`)
      if (computed.hrBorderTop !== null) assert.equal(computed.hrBorderTop, 'rgb(171, 205, 239)', `${preset.name}: custom Border applies to content hr`)
      assert.equal(computed.repoColor, 'rgb(242, 242, 242)', `${preset.name}: custom Text applies to repo name`)
      assert.ok(computed.headCount > 0 && computed.headColors.length === 1 && computed.headColors[0] === 'rgb(242, 242, 242)', `${preset.name}: custom Text applies to commit headings`)
      assert.equal(computed.containerBg, 'rgb(15, 23, 42)', `${preset.name}: custom Background applies to container`)
      assert.ok(computed.shadowListValid, `${preset.name}: combined shadow variables form a valid box-shadow list`)
      if (restoredShadowThemes.has(preset.name)) assert.notEqual(computed.itemShadow, 'none', `${preset.name}: card shadow/highlight is not lost`)
      if (preset.name === 'frutiger-aero') assert.doesNotMatch(computed.bgImage, /rgb\(184, 230, 252\)|rgb\(126, 200, 232\)|rgb\(95, 179, 204\)/, 'frutiger-aero: gradient stops follow custom Background')
    }

    const editorialDefaultPath = path.join(output, 'editorial-default-borders.html')
    await fs.writeFile(editorialDefaultPath, template(path.join(project, 'resources/CodeUpdate/index.html'), {
      ...data,
      lifeData: data.lifeData,
      renderCards: groupCommitCards(data.lifeData),
      sys: { ...data.sys, scale: '' },
      theme: resolveCodeUpdateTheme({ Name: 'editorial' }),
      renderInfo: { repositories: 2, updates: data.lifeData.length }
    }))
    await page.goto(pathToFileURL(editorialDefaultPath).href, { waitUntil: 'networkidle0' })
    const editorialDefault = await page.evaluate(() => {
      const item = document.querySelector('.item')
      return {
        top: getComputedStyle(item).borderTopColor,
        bottom: getComputedStyle(item).borderBottomColor,
        stats: getComputedStyle(document.querySelector('.stats')).borderTopColor
      }
    })
    assert.deepEqual(editorialDefault, { top: 'rgb(28, 28, 28)', bottom: 'rgb(220, 216, 208)', stats: 'rgb(220, 216, 208)' }, 'editorial default keeps dark top border and light bottom/divider borders')

    assert.deepEqual(errors, [], 'templates must not cause browser exceptions')
    assert.deepEqual(blockedRequests, [], 'the fixture must render entirely from local resources')
    const overviewHtml = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>仓库推送主题</title><style>
*{box-sizing:border-box}body{margin:0;background:#eef1f4;color:#1b2826;font-family:"Microsoft YaHei",system-ui,sans-serif}.overview{width:1760px;padding:38px 38px 34px}.eyebrow{font-size:12px;letter-spacing:3px;color:#5a6f6b;font-weight:700}h1{margin:10px 0 8px;font-size:34px;letter-spacing:1px}header p{margin:0;color:#5a6f6b;font-size:15px}.themes{display:grid;grid-template-columns:repeat(5,1fr);gap:20px;margin-top:28px}.theme{background:#fff;border:1px solid #d7e0dc;border-radius:18px;overflow:hidden;box-shadow:0 8px 24px #1836300d}.theme h2{font-size:17px;margin:0 0 6px}.theme p{font-size:12px;color:#5a6f6b;margin:0;line-height:1.5}.theme-title{padding:15px 16px 13px}.preview{height:580px;overflow:hidden;background:#dce4e1}.preview img{width:100%;display:block}footer{margin-top:24px;color:#5a6f6b;font-size:13px}
</style><div class="overview"><header><div class="eyebrow">GIT UPDATE · CLASSIC + ${newThemeCount} THEMES</div><h1>${newThemeCount + 1} 款主题，随心挑选</h1><p>默认青瓷笺，包含精修经典原版、原有 14 套主题及 50 套 StyleKit 精选视觉主题；非原版主题支持自定义配色、宽度与圆角</p></header><div class="themes">${reports.filter(report => report.overview).map(report => `<section class="theme"><div class="theme-title"><h2>${escapeHtml(report.label)}</h2><p>${escapeHtml(report.description)}</p></div><div class="preview"><img src="${escapeHtml(pathToFileURL(report.image).href)}" alt="${escapeHtml(report.label)}"></div></section>`).join('')}</div><footer>主题预览 · 完整长图分别保存在各主题 PNG 中</footer></div></html>`
    const overviewPath = path.join(output, 'overview.html')
    await fs.writeFile(overviewPath, overviewHtml)
    await page.setViewport({ width: 1800, height: 1000, deviceScaleFactor: 1 })
    await page.goto(pathToFileURL(overviewPath).href, { waitUntil: 'networkidle0' })
    const overview = await page.$('.overview')
    await overview.screenshot({ path: path.join(output, 'overview.png') })
    await fs.writeFile(path.join(output, 'report.json'), JSON.stringify({ themes: reports, blockedRequests, failedRequests, errors }, null, 2))
    console.log(JSON.stringify({ output, overview: path.join(output, 'overview.png'), themes: reports.map(({ name, width, height, cards }) => ({ name, width, height, cards })) }, null, 2))
  } finally {
    await browser.close()
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })

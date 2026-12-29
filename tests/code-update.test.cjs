const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createHarness, item, subscribe, project, plain } = require('./helpers/code-update.cjs')

function deferred () {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

function installRouter (harness, data) {
  harness.router = url => {
    const route = url.pathname.match(/\/(pulls|issues)(?:\/([^/]+))?(?:\/comments)?$/)
    if (!route) return { data: [] }
    const [full, method, number] = route
    if (full.endsWith('/comments')) return { data: data.comments || [] }
    if (number) return { data: (data[method] || []).find(value => String(value.number) === number) }
    return { data: data[method] || [] }
  }
}

test('完整流程：首次静默建基线，多个Issue与PR按群的标签筛选发送', async () => {
  const h = createHarness()
  subscribe(h, 'issues', { labels: ['bug'] }, 1)
  subscribe(h, 'issues', { labels: ['feature'] }, 2)
  subscribe(h, 'pulls', {}, 1)
  const data = { issues: [item(1)], pulls: [item(10)] }
  installRouter(h, data)
  const { CodeUpdate } = h.load('@CodeUpdate')
  assert.equal(await CodeUpdate(true), 0)
  assert.equal(h.deliveries.length, 0)
  assert.equal(h.store.size, 2)
  h.setNow('2026-11-10T08:02:00Z')
  data.issues.push(item(2, { created_at: '2026-11-10T08:01:00Z', updated_at: '2026-11-10T08:01:00Z' }))
  data.issues.push(item(3, { labels: ['feature'], created_at: '2026-11-10T08:01:01Z', updated_at: '2026-11-10T08:01:01Z' }))
  data.pulls[0] = item(10, { state: 'closed', merged_at: '2026-11-10T08:01:30Z', updated_at: '2026-11-10T08:01:30Z', changed_files: 3, additions: 20, deletions: 4 })
  assert.equal(await CodeUpdate(true), 1)
  assert.equal(h.deliveries.length, 2)
  const first = h.screenshots.find(value => value.data.saveId === '1')
  const second = h.screenshots.find(value => value.data.saveId === '2')
  assert.deepEqual(first.data.lifeData.map(value => value.detail.number).sort(), ['10', '2'])
  assert.deepEqual(second.data.lifeData.map(value => value.detail.number), ['3'])
  assert.equal(first.options.multiPage, true)
  assert.ok(h.deliveries[0].message.some(value => typeof value === 'string' && value.includes('https://github.com/')))
  assert.equal(await CodeUpdate(true), 0)
  assert.equal(h.deliveries.length, 2)
})

test('按接收者重试旧事件，新活动不会覆盖失败的消息', async () => {
  const h = createHarness()
  subscribe(h, 'issues', {}, 1)
  subscribe(h, 'issues', {}, 2)
  const data = { issues: [] }
  installRouter(h, data)
  const { CodeUpdate } = h.load('@CodeUpdate')
  await CodeUpdate(true)
  h.failures.add('Group:2')
  h.setNow('2026-11-10T08:02:00Z')
  data.issues = [item(1, { created_at: '2026-11-10T08:01:00Z', updated_at: '2026-11-10T08:01:00Z' })]
  await CodeUpdate(true)
  h.failures.clear()
  h.setNow('2026-11-10T08:04:00Z')
  data.issues.push(item(2, { created_at: '2026-11-10T08:03:00Z', updated_at: '2026-11-10T08:03:00Z' }))
  await CodeUpdate(true)
  const recent = h.screenshots.slice(-2)
  assert.deepEqual(recent.find(value => value.data.saveId === '1').data.lifeData.map(value => value.detail.number), ['2'])
  assert.deepEqual(recent.find(value => value.data.saveId === '2').data.lifeData.map(value => value.detail.number), ['1', '2'])
  const journal = [...h.store.values()].map(JSON.parse)[0]
  assert.deepEqual(journal.pending, {})
})

test('积压活动分批发送，成功的批次独立确认', async () => {
  const h = createHarness({ config: { Activity: { BatchSize: 2 } } })
  subscribe(h)
  const data = { issues: [] }
  installRouter(h, data)
  const { CodeUpdate } = h.load('@CodeUpdate')
  await CodeUpdate(true)
  data.issues = [1, 2, 3, 4, 5].map(number => item(number, { created_at: `2026-11-10T08:01:0${number}Z`, updated_at: `2026-11-10T08:01:0${number}Z` }))
  h.setNow('2026-11-10T08:02:00Z')
  h.failDelivery = () => h.deliveries.length === 2
  await CodeUpdate(true)
  assert.equal(Object.keys(JSON.parse([...h.store.values()][0]).pending).length, 3)
  h.failDelivery = () => false
  await CodeUpdate(true)
  assert.deepEqual(h.screenshots.map(value => value.data.lifeData.length), [2, 2, 2, 1])
  assert.equal(h.deliveries.length, 4)
  assert.deepEqual(JSON.parse([...h.store.values()][0]).pending, {})
})

test('PR 请求中止只输出一行错误，脱敏后的请求和原始堆栈留在 debug，检查进度不变', async () => {
  const h = createHarness()
  subscribe(h, 'pulls')
  const { CodeUpdate } = h.load('@CodeUpdate')
  await CodeUpdate(true)
  const before = [...h.store]
  h.setNow('2026-11-10T08:02:00Z')
  h.logs.length = 0
  h.config.CodeUpdate.repos[0].ApiUrl = 'https://user:secret@example.invalid/repos?token=private-token'
  h.router = url => {
    const error = new Error(`request to ${url} aborted\nAuthorization: Bearer fixture-token`)
    error.name = 'AbortError'
    throw error
  }
  await CodeUpdate(true)
  assert.deepEqual([...h.store], before)
  const errors = h.logs.filter(log => log.name === 'error')
  assert.equal(errors.length, 1)
  assert.equal(errors[0].args.length, 1)
  assert.match(errors[0].args[0], /GitHub.*owner\/repo.*pulls.*超时.*网络.*代理/)
  assert.doesNotMatch(errors[0].args[0], /https?:|[\r\n]|AbortError|\[stack\]/)
  const debug = h.logs.filter(log => log.name === 'debug').flatMap(log => log.args).join('\n')
  assert.match(debug, /https:\/\/example\.invalid\/repos\/owner\/repo\/pulls\?.*page=1/)
  assert.match(debug, /AbortError:.*\n[\s\S]*at h\.router/)
  assert.match(debug, /保留上次检查进度/)
  assert.doesNotMatch(h.logs.flatMap(log => log.args).join('\n'), /private-token|fixture-token|user:secret/)
})

test('读取 Git 接口响应时中止也只报告一次，异常中的 Gitee 令牌不会写入日志', async () => {
  const h = createHarness()
  h.config.CodeUpdate.repos = [{ provider: 'Gitee', token: 'private-token' }]
  subscribe(h, 'issues', { provider: 'Gitee' })
  h.router = url => ({
    get data () {
      throw Object.assign(new Error(`body aborted at ${url}`), { name: 'AbortError' })
    }
  })
  await h.load('@CodeUpdate').CodeUpdate(true)
  const errors = h.logs.filter(log => log.name === 'error')
  assert.equal(errors.length, 1)
  assert.match(errors[0].args[0], /Gitee owner\/repo issues.*超时/)
  const debug = h.logs.filter(log => log.name === 'debug').map(log => log.args[0]).join('\n')
  assert.match(debug, /AbortError: body aborted.*access_token=REDACTED/)
  assert.doesNotMatch(debug, /private-token/)
  assert.equal(h.store.size, 0)
})

test('并发检查失败按仓库类型分别给出 HTTP 状态和处理建议，URL 仅在 debug 展示', async () => {
  const h = createHarness()
  subscribe(h, ['commits', 'releases', 'issues'], { branch: ['main'] })
  h.router = url => {
    if (url.pathname.includes('/commits/')) return { status: 401 }
    if (url.pathname.endsWith('/releases')) return { status: 429 }
    return false
  }
  await h.load('@CodeUpdate').CodeUpdate(true)
  const errors = h.logs.filter(log => log.name === 'error')
  assert.equal(errors.length, 3)
  for (const { args } of errors) {
    assert.equal(args.length, 1)
    assert.doesNotMatch(args[0], /https?:|[\r\n]/)
  }
  const messages = errors.map(log => log.args[0]).join('\n')
  assert.match(messages, /commits.*401.*令牌/)
  assert.match(messages, /releases.*429.*频率/)
  assert.match(messages, /issues.*网络/)
  assert.equal(h.store.size, 0)
})

test('仓库更新截图异常只在 debug 打印多行详情和堆栈', async () => {
  const h = createHarness()
  subscribe(h, 'issues')
  installRouter(h, { issues: [item(1)] })
  h.renderError = new Error('模板加载失败\n渲染器内部详情')
  await h.load('@CodeUpdate').CodeUpdate(false, { user_id: 999, reply: async () => true })
  const errors = h.logs.filter(log => log.name === 'error')
  assert.equal(errors.length, 1)
  assert.equal(errors[0].args.length, 1)
  assert.match(errors[0].args[0], /截图失败.*模板加载失败/)
  assert.doesNotMatch(errors[0].args[0], /[\r\n]|渲染器内部详情/)
  assert.ok(h.logs.some(log => log.name === 'debug' && /渲染器内部详情\n\s+at /.test(log.args[0])))
})

test('网络失败时仍发送已有待投递事件，并保留原检查时间', async () => {
  const h = createHarness()
  subscribe(h)
  const data = { issues: [] }
  installRouter(h, data)
  const { CodeUpdate } = h.load('@CodeUpdate')
  await CodeUpdate(true)
  h.failures.add('Group:10001')
  h.setNow('2026-11-10T08:02:00Z')
  data.issues = [item(1, { updated_at: '2026-11-10T08:01:00Z' })]
  await CodeUpdate(true)
  const key = [...h.store.keys()][0]
  const checkedAt = JSON.parse(h.store.get(key)).checkedAt
  h.router = () => ({ status: 500 })
  h.failures.clear()
  h.setNow('2026-11-10T08:04:00Z')
  assert.equal(await CodeUpdate(true), 1)
  assert.equal(JSON.parse(h.store.get(key)).checkedAt, checkedAt)
  assert.deepEqual(JSON.parse(h.store.get(key)).pending, {})
})

test('截图与Redis写入失败均可恢复，消息在持久化之前不发送', async () => {
  const h = createHarness()
  subscribe(h)
  const data = { issues: [] }
  installRouter(h, data)
  const { CodeUpdate } = h.load('@CodeUpdate')
  await CodeUpdate(true)
  data.issues = [item(1, { updated_at: '2026-11-10T08:01:00Z' })]
  h.setNow('2026-11-10T08:02:00Z')
  h.failWrite = true
  await CodeUpdate(true)
  assert.equal(h.deliveries.length, 0)
  assert.deepEqual(JSON.parse([...h.store.values()][0]).items, {})
  h.failWrite = false
  h.render = false
  await CodeUpdate(true)
  assert.equal(h.deliveries.length, 0)
  assert.equal(Object.keys(JSON.parse([...h.store.values()][0]).pending).length, 1)
  h.render = true
  await CodeUpdate(true)
  assert.equal(h.deliveries.length, 1)
})

test('手动预览不改变自动推送状态，限制条目数量并沿用订阅筛选', async () => {
  const h = createHarness({ config: { Activity: { InitialLimit: 1 } } })
  subscribe(h, 'issues', { labels: ['bug'] })
  const data = { issues: [item(1), item(2, { labels: ['feature'] }), item(3, { updated_at: '2026-11-10T07:59:00Z' })] }
  installRouter(h, data)
  const { CodeUpdate } = h.load('@CodeUpdate')
  const replies = []
  assert.equal(await CodeUpdate(false, { user_id: 999, reply: async value => replies.push(value) }), 1)
  assert.equal(h.store.size, 0)
  assert.equal(h.deliveries.length, 0)
  assert.deepEqual(h.screenshots[0].data.lifeData.map(value => value.detail.number), ['3'])
  assert.ok(Array.isArray(replies.at(-1)))
  await CodeUpdate(true)
  assert.equal(h.deliveries.length, 0)
})

test('首次推送尊重上限，关闭首次推送仍保存机器人及草稿的基线', async () => {
  const h = createHarness({ config: { FirstAdd: true, Activity: { InitialLimit: 1 } } })
  subscribe(h, 'pulls')
  const data = { pulls: [item(1), item(2, { draft: true }), item(3, { user: { login: 'robot[bot]' } })] }
  installRouter(h, data)
  await h.load('@CodeUpdate').CodeUpdate(true)
  assert.equal(h.screenshots[0].data.lifeData.length, 1)
  const journal = JSON.parse([...h.store.values()][0])
  assert.equal(Object.keys(journal.items).length, 3)
  data.pulls[1] = item(2, { draft: false, updated_at: '2026-11-10T08:01:00Z' })
  h.setNow('2026-11-10T08:02:00Z')
  await h.load('@CodeUpdate').CodeUpdate(true)
  assert.equal(h.screenshots.at(-1).data.lifeData[0].detail.actions[0], '转为正式')
})

test('正文、标签、新代码、重开、关闭和草稿状态分别识别，单纯更新时间不会触发', () => {
  const h = createHarness()
  const utils = h.load('@CodeUpdate/utils/activity')
  const original = utils.normalizeActivityItem(item(1), 'pulls')
  const before = utils.activitySnapshot(original)
  const cases = [
    [{ body: '新正文' }, ['edited']],
    [{ labels: ['bug', 'feature'] }, ['labeled']],
    [{ labels: [] }, ['unlabeled']],
    [{ head: { sha: 'bbbb' } }, ['synchronize']],
    [{ state: 'closed', closed_at: '2026-11-10T08:00:00Z' }, ['closed']],
    [{ draft: true }, ['converted_to_draft']],
    [{ updated_at: '2026-11-10T08:00:00Z' }, []]
  ]
  for (const [changes, expected] of cases) assert.deepEqual(plain(utils.detectActivityActions(utils.normalizeActivityItem(item(1, changes), 'pulls'), before)), expected)
  assert.deepEqual(plain(utils.detectActivityActions(original, { ...before, state: 'closed' })), ['reopened'])
})

test('同一条目多条新评论逐条发送，回看窗口内已发送评论不重复', async () => {
  const h = createHarness()
  subscribe(h, 'issues', { events: ['commented'] })
  const data = { issues: [item(1)], comments: [] }
  installRouter(h, data)
  const { CodeUpdate } = h.load('@CodeUpdate')
  await CodeUpdate(true)
  h.setNow('2026-11-10T08:02:00Z')
  data.issues[0] = item(1, { comments: 2, updated_at: '2026-11-10T08:01:30Z' })
  data.comments = [100, 101].map(id => ({ id, body: `评论${id}`, html_url: `https://github.com/owner/repo/issues/1#issuecomment-${id}`, created_at: '2026-11-10T08:01:00Z', user: { login: 'bob' } }))
  await CodeUpdate(true)
  assert.equal(h.screenshots[0].data.lifeData.length, 2)
  h.setNow('2026-11-10T08:03:00Z')
  data.issues[0] = item(1, { comments: 3, updated_at: '2026-11-10T08:02:10Z' })
  data.comments.push({ id: 102, body: '第三条评论', created_at: '2026-11-10T08:02:10Z', user: { login: 'bob' } })
  await CodeUpdate(true)
  assert.equal(h.screenshots.at(-1).data.lifeData.length, 1)
  assert.match(h.screenshots.at(-1).data.lifeData[0].text, /第三条评论/)
  assert.equal(JSON.parse([...h.store.values()][0]).items['1'].lastCommentId, '102')
})

test('作者、排除标签、机器人和目标分支筛选可组合使用', () => {
  const h = createHarness()
  const utils = h.load('@CodeUpdate/utils/activity')
  const rule = { provider: 'GitHub', repo: 'owner/repo', type: 'pulls', labels: ['BUG'], authors: ['ALICE'], baseBranches: ['main'] }
  const event = utils.makeActivityEvent(rule, utils.normalizeActivityItem(item(1), 'pulls'), ['opened'])
  assert.equal(utils.matchesActivity(event, rule), true)
  for (const changes of [{ excludeLabels: ['bug'] }, { authors: ['bob'] }, { baseBranches: ['dev'] }, { excludeAuthors: ['alice'] }]) assert.equal(utils.matchesActivity(event, { ...rule, ...changes }), false)
  event.item.bot = true
  assert.equal(utils.matchesActivity(event, rule), false)
  assert.equal(utils.matchesActivity(event, { ...rule, excludeBots: false }), true)
})

test('标签筛选仍能收到移除该标签的事件', async () => {
  const h = createHarness()
  subscribe(h, 'issues', { labels: ['bug'], events: ['unlabeled'] })
  const data = { issues: [item(1)] }
  installRouter(h, data)
  const { CodeUpdate } = h.load('@CodeUpdate')
  await CodeUpdate(true)
  data.issues[0] = item(1, { labels: [], updated_at: '2026-11-10T08:01:00Z' })
  h.setNow('2026-11-10T08:02:00Z')
  await CodeUpdate(true)
  assert.equal(h.screenshots[0].data.lifeData[0].detail.actions[0], '移除标签')
})

test('更新时间相同的新增评论仍被获取，时间边界不丢失', async () => {
  const h = createHarness()
  subscribe(h, 'issues', { events: ['commented'] })
  const data = { issues: [item(1, { comments: 1, updated_at: '2026-11-10T08:00:00Z' })], comments: [] }
  installRouter(h, data)
  const { CodeUpdate } = h.load('@CodeUpdate')
  await CodeUpdate(true)
  data.comments = [{ id: 100, body: '边界评论', created_at: '2026-11-10T08:00:00Z', user: { login: 'bob' } }]
  h.setNow('2026-11-10T08:00:30Z')
  await CodeUpdate(true)
  assert.equal(h.screenshots[0].data.lifeData.length, 1)
})

test('GitHub分页包含已关闭记录、排除PR，并只请求一次相同数据源', async () => {
  const h = createHarness()
  h.router = url => Number(url.searchParams.get('page')) === 1
    ? { data: [item(1, { pull_request: {} })], link: '<https://api.github.com/next>; rel="next"' }
    : { data: [item(2, { state: 'closed' })], link: '<https://api.github.com/prev>; rel="prev"' }
  const api = h.load('@/modules/GitApi').default
  const result = await api.getActivityItems('GitHub', 'owner/repo', 'issues', { pageSize: 1, maxPages: 5, since: '2026-11-10T07:00:00Z' })
  assert.deepEqual(plain(result).map(value => value.number), [2])
  assert.equal(h.requests.length, 2)
  assert.equal(h.requests[0].url.searchParams.get('state'), 'all')
  assert.equal(h.requests[0].url.searchParams.get('since'), '2026-11-10T07:00:00Z')
  assert.equal(h.requests[0].headers.Authorization, 'Bearer fixture-token')
})

test('分页上限或后续页面失败不会建立或推进基线', async () => {
  for (const failSecond of [false, true]) {
    const h = createHarness({ config: { Activity: { PageSize: 1, MaxPages: failSecond ? 2 : 1 } } })
    subscribe(h)
    h.router = url => Number(url.searchParams.get('page')) === 1 ? { data: [item(1)], link: '<https://api.github.com/next>; rel="next"' } : { status: 500 }
    await h.load('@CodeUpdate').CodeUpdate(true)
    assert.equal(h.store.size, 0)
    assert.equal(h.deliveries.length, 0)
  }
})

test('增量扫描回看时间边界；PR不发送不受支持的since参数', async () => {
  const h = createHarness()
  h.router = () => ({ data: [item(1, { updated_at: '2026-11-10T06:00:00Z' })], link: '<https://api.github.com/next>; rel="next"' })
  const result = await h.load('@/modules/GitApi').default.getActivityItems('GitHub', 'owner/repo', 'pulls', { pageSize: 100, maxPages: 3, since: '2026-11-10T07:00:00Z' })
  assert.deepEqual(plain(result), [])
  assert.equal(h.requests.length, 1)
  assert.equal(h.requests[0].url.searchParams.has('since'), false)
})

test('Gitea使用limit及recentupdate，Gitee令牌和PR评论路径正确', async () => {
  const h = createHarness()
  h.config.CodeUpdate.repos.push({ provider: 'MyGitea', ApiUrl: 'https://git.example/api/v1/repos', token: 'gitea-token' }, { provider: 'Gitee', ApiUrl: 'https://gitee.com/api/v5/repos', token: 'gitee-token' })
  const api = h.load('@/modules/GitApi').default
  await api.getActivityItems('MyGitea', 'owner/repo', 'pulls', { pageSize: 20, maxPages: 2 })
  assert.equal(h.requests[0].url.searchParams.get('limit'), '20')
  assert.equal(h.requests[0].url.searchParams.get('sort'), 'recentupdate')
  await api.getActivityComments('Gitee', 'owner/repo', 'pulls', '5', { pageSize: 20, maxPages: 2, since: '2026-11-10T07:00:00Z' })
  assert.match(h.requests.at(-1).url.pathname, /\/pulls\/5\/comments$/)
  assert.equal(h.requests.at(-1).url.searchParams.get('access_token'), 'gitee-token')
  assert.equal(api.supportsActivity('CNB'), false)
})

test('合并状态不明确时获取详情，详情失败不误报关闭', async () => {
  const h = createHarness()
  subscribe(h, 'pulls')
  const data = { pulls: [item(1)] }
  installRouter(h, data)
  const { CodeUpdate } = h.load('@CodeUpdate')
  await CodeUpdate(true)
  const before = [...h.store.values()][0]
  data.pulls[0] = item(1, { state: 'closed', merged_at: undefined, updated_at: '2026-11-10T08:01:00Z' })
  h.router = url => /\/pulls\/1$/.test(url.pathname) ? { status: 500 } : { data: data.pulls }
  h.setNow('2026-11-10T08:02:00Z')
  await CodeUpdate(true)
  assert.equal([...h.store.values()][0], before)
  assert.equal(h.deliveries.length, 0)
  h.router = url => /\/pulls\/1$/.test(url.pathname) ? { data: item(1, { state: 'closed', merged: true, updated_at: '2026-11-10T08:01:00Z' }) } : { data: data.pulls }
  await CodeUpdate(true)
  assert.equal(h.screenshots[0].data.lifeData[0].detail.state, 'merged')
})

test('取消订阅后清理过期投递，有效活动记录不会被无效数据清理误删', async () => {
  const h = createHarness()
  subscribe(h)
  const data = { issues: [] }
  installRouter(h, data)
  const module = h.load('@CodeUpdate')
  await module.CodeUpdate(true)
  h.failures.add('Group:10001')
  h.setNow('2026-11-10T08:02:00Z')
  data.issues = [item(1, { updated_at: '2026-11-10T08:01:00Z' })]
  await module.CodeUpdate(true)
  assert.ok((await module.getAllRedisKey()).includes([...h.store.keys()][0]))
  h.config.CodeUpdate.List[0].Group = []
  await module.CodeUpdate(true)
  assert.deepEqual(JSON.parse([...h.store.values()][0]).pending, {})
})

test('原有Commit和Release自动去重与手动预览保持可用', async () => {
  const h = createHarness()
  subscribe(h, 'commits', { branch: 'main' })
  subscribe(h, 'releases')
  const commit = {
    sha: 'abcdef', commit: { message: 'feat: 新功能', author: { name: 'alice', date: '2026-11-10T08:00:00Z' }, committer: { name: 'alice', date: '2026-11-10T08:00:00Z' } }, author: { avatar_url: '' }, committer: { avatar_url: '' }, parents: []
  }
  const previousCommit = plain(commit)
  const release = { id: 1, tag_name: 'v1', name: '版本1', body: '发布正文', published_at: '2026-11-10T08:00:00Z', author: { login: 'alice' } }
  h.router = url => ({ data: url.pathname.endsWith('/commits') ? [commit, previousCommit] : url.pathname.includes('/commits/') ? commit : [release] })
  const { CodeUpdate } = h.load('@CodeUpdate')
  await CodeUpdate(true)
  assert.equal(h.deliveries.length, 0)
  commit.sha = 'abcdef2'
  commit.parents = [{ sha: previousCommit.sha }]
  release.id = 2
  assert.equal(await CodeUpdate(true), 1)
  assert.equal(h.screenshots[0].data.lifeData.length, 2)
  assert.equal(await CodeUpdate(true), 0)
  assert.equal(await CodeUpdate(false, { user_id: 1, reply: async () => true }), 1)
})

test('卡片格式化处理翻译、Markdown和不可信HTML，模板兼容四种数据', async () => {
  const h = createHarness({ config: { Translate: true } })
  const utils = h.load('@CodeUpdate/utils/activity')
  const event = utils.makeActivityEvent({ provider: 'GitHub', repo: 'owner/repo', type: 'pulls' }, utils.normalizeActivityItem(item(1, { title: '<script>标题</script>', body: '<script>alert(1)</script>\n\n[坏链接](javascript:alert(1))\n\n![截图](https://example.com/a.png)\n\n**加粗**' }), 'pulls'), ['opened'])
  const info = await h.load('@CodeUpdate/utils/formatActivity').formatActivityInfo(event)
  assert.match(info.text, /&lt;script&gt;/)
  assert.doesNotMatch(info.text, /<script|href="javascript:|<img/i)
  assert.match(info.text, /<strong>加粗<\/strong>/)
  assert.equal(info.translate.label, '测试翻译')
  const template = require('art-template')
  const format = h.load('@CodeUpdate/utils/format')
  const commit = await format.formatCommitInfo({ sha: 'abcde', commit: { message: 'fix: 修复', author: { name: 'alice' }, committer: { name: 'alice' } } }, 'GitHub', 'owner/repo', 'main')
  const release = await format.formatReleaseInfo({ tag_name: 'v1', author: { login: 'alice' } }, 'GitHub', 'owner/repo')
  const issue = { ...plain(info), detail: { ...plain(info.detail), kind: 'Issue', baseBranch: '', headBranch: '' } }
  const html = template(path.join(project, 'resources/CodeUpdate/index.html'), { pluResPath: path.join(project, 'resources'), sys: { scale: '', copyright: 'test' }, lifeData: [commit, release, plain(info), issue] })
  for (const value of ['PR #1', 'Issue #1', 'release-card', 'activity-state']) assert.ok(html.includes(value), value)
})

function releaseItem (changes = {}) {
  return {
    id: 1, node_id: 'RELEASE_1', tag_name: 'v1', name: '版本1', body: '发布正文',
    draft: false, prerelease: false, created_at: '2026-11-10T07:00:00Z', published_at: '2026-11-10T08:00:00Z',
    html_url: 'https://github.com/owner/repo/releases/tag/v1', author: { login: 'alice' }, assets: [], ...changes
  }
}

test('Release分页跳过前置草稿，不因平台限制每页数量漏掉正式发布', async () => {
  const h = createHarness({ config: { FirstAdd: true } })
  subscribe(h, 'releases')
  h.router = url => ({ data: url.searchParams.get('page') === '1'
    ? [releaseItem({ id: 2, node_id: 'DRAFT_2', draft: true, tag_name: undefined })]
    : [releaseItem()] })
  await h.load('@CodeUpdate').CodeUpdate(true)
  assert.equal(h.requests.length, 2)
  assert.equal(h.requests[0].url.searchParams.get('per_page'), '100')
  assert.equal(h.screenshots[0].data.lifeData[0].draft, false)
  assert.equal(h.screenshots[0].data.lifeData[0].name.tag, 'v1')
})

test('Release草稿和正式订阅按群独立筛选、去重、重试并保留有效清理键', async () => {
  const h = createHarness({ config: { FirstAdd: true } })
  subscribe(h, 'releases', { includeDrafts: true }, 1)
  subscribe(h, 'releases', { includeDrafts: false }, 2)
  const draft = releaseItem({ id: 2, node_id: 'DRAFT_2', draft: true, tag_name: undefined, published_at: null })
  const published = releaseItem()
  h.router = () => ({ data: [draft, published] })
  const module = h.load('@CodeUpdate')
  h.failures.add('Group:1')
  await module.CodeUpdate(true)
  assert.equal(h.requests.length, 1)
  assert.equal(h.screenshots.find(value => value.data.saveId === '1').data.lifeData[0].draft, true)
  assert.equal(h.screenshots.find(value => value.data.saveId === '2').data.lifeData[0].draft, false)
  h.failures.clear()
  await module.CodeUpdate(true)
  assert.deepEqual(h.deliveries.map(value => value.target), ['Group:1', 'Group:2', 'Group:1'])
  assert.equal(await module.CodeUpdate(true), 0)
  const keys = await module.getAllRedisKey()
  for (const key of h.store.keys()) assert.ok(keys.includes(key), key)
  const estimates = plain(h.load('@/utils/gitRequestEstimate').estimateGitRequests(h.config.CodeUpdate, [], 2))
  assert.equal(estimates[0].methods.releases, 1)
})

test('同一接收者的草稿与正式订阅合并相同Release卡片，分批重试和手动预览均不重复', async () => {
  const h = createHarness({ config: { FirstAdd: true, Activity: { BatchSize: 1 } } })
  subscribe(h, 'releases', { includeDrafts: true }, 1)
  subscribe(h, 'releases', { includeDrafts: false }, 1)
  subscribe(h, 'issues', {}, 1)
  h.router = url => ({ data: url.pathname.endsWith('/releases') ? [releaseItem()] : [item(1)] })
  const { CodeUpdate } = h.load('@CodeUpdate')
  h.failures.add('Group:1')
  await CodeUpdate(true)
  assert.equal(h.screenshots[0].data.lifeData.length, 1)
  assert.equal(h.screenshots[0].data.lifeData[0].release, true)
  h.failures.clear()
  await CodeUpdate(true)
  const delivered = h.screenshots.slice(1).flatMap(value => value.data.lifeData)
  assert.equal(delivered.filter(value => value.release).length, 1)
  assert.equal(delivered.filter(value => value.activity).length, 1)
  const cursors = [...h.store].filter(([key]) => key.includes(':delivery:') && key.includes('Releases'))
  assert.equal(cursors.length, 2)
  assert.equal(cursors[0][1], cursors[1][1])
  assert.equal(await CodeUpdate(true), 0)
  const beforePreview = h.screenshots.length
  const beforeState = plain([...h.store])
  await CodeUpdate(false, { user_id: 1, reply: async () => true })
  assert.equal(h.screenshots.slice(beforePreview).flatMap(value => value.data.lifeData).filter(value => value.release).length, 1)
  assert.deepEqual(plain([...h.store]), beforeState)
})

test('无标签草稿沿用首次基线，正文与附件修改和同ID转为正式会推送，时间和附件顺序不触发', async () => {
  const h = createHarness()
  subscribe(h, 'releases', { includeDrafts: true })
  const draft = releaseItem({ draft: true, tag_name: undefined, published_at: null })
  h.router = url => ({ data: url.searchParams.get('page') === '1' ? [draft] : [] })
  const { CodeUpdate } = h.load('@CodeUpdate')
  assert.equal(await CodeUpdate(true), 0)
  draft.updated_at = '2026-11-10T08:01:00Z'
  assert.equal(await CodeUpdate(true), 0)
  draft.body = '新的草稿正文'
  assert.equal(await CodeUpdate(true), 1)
  draft.assets = [
    { id: 1, name: 'a.zip', size: 1024, browser_download_url: 'https://example.com/a.zip' },
    { id: 2, name: 'b.zip', size: 2048 }
  ]
  assert.equal(await CodeUpdate(true), 1)
  draft.assets.reverse()
  assert.equal(await CodeUpdate(true), 0)
  draft.assets[0].updated_at = '2026-11-10T08:01:30Z'
  draft.assets[0].download_count = 100
  assert.equal(await CodeUpdate(true), 0)
  draft.assets[0].digest = 'sha256:new-content'
  assert.equal(await CodeUpdate(true), 1)
  const cursor = plain([...h.store])
  await CodeUpdate(false, { user_id: 1, reply: async () => true })
  assert.deepEqual(plain([...h.store]), cursor)
  draft.draft = false
  draft.tag_name = 'v1'
  draft.published_at = '2026-11-10T08:02:00Z'
  assert.equal(await CodeUpdate(true), 1)
  assert.equal(h.screenshots.at(-1).data.lifeData[0].draft, false)
  assert.equal(await CodeUpdate(true), 0)
})

test('仅草稿或尚无Release的静默基线不会吞掉未来的首次正式发布', async () => {
  for (const onlyDrafts of [true, false]) {
    const h = createHarness()
    subscribe(h, 'releases')
    const data = onlyDrafts ? [releaseItem({ draft: true, published_at: null })] : []
    h.router = url => ({ data: url.searchParams.get('page') === '1' ? data : [] })
    const { CodeUpdate } = h.load('@CodeUpdate')
    assert.equal(await CodeUpdate(true), 0)
    data.splice(0, data.length, releaseItem())
    assert.equal(await CodeUpdate(true), 1)
    assert.equal(await CodeUpdate(true), 0)
  }
})

test('Release分页失败、异常响应或重复页时保留游标；恢复后正常推送', async () => {
  for (const failure of ['network', 'repeated', 'invalid']) {
    const h = createHarness({ config: { FirstAdd: true } })
    subscribe(h, 'releases', { includeDrafts: true })
    h.router = url => url.searchParams.get('page') === '1'
      ? { data: [releaseItem({ draft: true })] }
      : failure === 'network' ? { status: 500 } : { data: failure === 'repeated' ? [releaseItem({ draft: true })] : {} }
    const { CodeUpdate } = h.load('@CodeUpdate')
    assert.equal(await CodeUpdate(true), 0)
    assert.equal(h.store.size, 0)
    assert.equal(h.deliveries.length, 0)
    h.router = () => ({ data: [releaseItem()] })
    assert.equal(await CodeUpdate(true), 1)
  }
})

test('Release各平台分页参数、认证和预发布转正式处理正确', async () => {
  const h = createHarness({ config: { FirstAdd: true } })
  h.config.CodeUpdate.repos.push({ provider: 'MyGitea', ApiUrl: 'https://gitea.example/api/v1/repos' }, { provider: 'Gitee', token: 'fixture-token' }, { provider: 'CNB' })
  h.router = () => ({ data: [releaseItem({ prerelease: true })] })
  const api = h.load('@/modules/GitApi').default
  for (const [provider, size] of [['GitHub', 'per_page'], ['Gitee', 'per_page'], ['MyGitea', 'limit'], ['CNB', 'page_size']]) {
    await api.getRepositoryData(provider, 'owner/repo', 'releases')
    const { url, headers } = h.requests.at(-1)
    assert.equal(url.searchParams.get(size), '100')
    assert.equal(url.searchParams.get('page'), '1')
    if (provider === 'Gitee') assert.equal(url.searchParams.get('access_token'), h.config.CodeUpdate.repos.find(value => value.provider === 'Gitee').token)
    if (provider === 'GitHub') assert.ok(headers.Authorization)
    if (provider === 'CNB') assert.equal(url.pathname, '/owner/repo/-/git/releases')
  }
  subscribe(h, 'releases')
  const { CodeUpdate } = h.load('@CodeUpdate')
  await CodeUpdate(true)
  assert.equal(h.screenshots.at(-1).data.lifeData[0].prerelease, true)
  h.router = () => ({ data: [releaseItem()] })
  assert.equal(await CodeUpdate(true), 1)
  assert.equal(h.screenshots.at(-1).data.lifeData[0].prerelease, false)
  assert.equal(await CodeUpdate(true), 0)
})

test('Release旧ID游标及接收者记录升级不重推，后续预发布与正式状态变化仍会推送', async () => {
  for (const legacyProvider of [false, true]) {
    const h = createHarness({ config: { FirstAdd: true } })
    subscribe(h, 'releases', {}, 1)
    const release = releaseItem({ prerelease: true })
    h.router = () => ({ data: [release] })
    const redis = h.load('@CodeUpdate/utils/redis').redisHeler
    const key = redis.getRedisKey('GitHub', 'releases', 'owner/repo')
    const source = legacyProvider ? redis.getLegacyRedisKey('github', 'releases', 'owner/repo') : key
    h.store.set(source, JSON.stringify([{ shacode: release.node_id }]))
    h.store.set(redis.getDeliveryKey(source, 'Group:1'), JSON.stringify([{ shacode: release.node_id }]))
    if (legacyProvider) h.config.CodeUpdate.List[0].repos[0].provider = 'github'
    const { CodeUpdate } = h.load('@CodeUpdate')
    assert.equal(await CodeUpdate(true), 0)
    assert.equal(h.deliveries.length, 0)
    assert.equal(JSON.parse(h.store.get(key))[0].shacode, `${release.node_id}:prerelease`)
    assert.equal(JSON.parse(h.store.get(redis.getDeliveryKey(key, 'Group:1')))[0].shacode, `${release.node_id}:prerelease`)
    release.prerelease = false
    assert.equal(await CodeUpdate(true), 1)
    assert.equal(h.screenshots.at(-1).data.lifeData[0].prerelease, false)
    release.prerelease = true
    assert.equal(await CodeUpdate(true), 1)
    assert.equal(await CodeUpdate(true), 0)
  }
})

test('Release正文按字符阈值折叠并遵守发送链接设置，附件按数量折叠', async () => {
  for (const [bodyLimit, sendLinks] of [[4, false], [4, true], [0, true]]) {
    const h = createHarness({ config: { Release: { BodyLimit: bodyLimit }, Activity: { SendLinks: sendLinks } } })
    subscribe(h, 'releases')
    h.router = () => ({ data: [releaseItem({ body: '发布😀正文后缀' })] })
    const replies = []
    await h.load('@CodeUpdate').CodeUpdate(false, { user_id: 999, reply: async message => replies.push(message) })
    const info = h.screenshots[0].data.lifeData[0]
    const collapsed = bodyLimit === 4
    assert.equal(info.bodyCollapsed, collapsed)
    assert.match(info.text, /发布😀/)
    assert.equal(info.text.includes('后缀'), !collapsed)
    assert.equal(info.text.includes('正文已折叠，完整内容请查看原文'), collapsed)
    const template = require('art-template')
    const html = template(path.join(project, 'resources/CodeUpdate/index.html'), { pluResPath: path.join(project, 'resources'), sys: { scale: '', copyright: 'test' }, lifeData: [plain(info)] })
    assert.equal(html.includes('正文已折叠，完整内容请查看原文'), collapsed)
    const message = replies.at(-1)
    const links = Array.isArray(message) ? message.filter(value => typeof value === 'string').join('\n') : ''
    assert.equal(links.includes('https://github.com/owner/repo/releases/tag/v1'), collapsed && sendLinks)
  }
  const assets = Array.from({ length: 8 }, (_, index) => ({ name: `file-${index}.zip`, size: 1024 ** 2, browser_download_url: `https://example.com/${index}.zip` }))
  const template = require('art-template')
  for (const [limit, count] of [[undefined, 5], [2, 2], [0, 0], [-1, 8], [8, 8], [20, 8], [-2, 5], [1.5, 5]]) {
    const h = createHarness({ config: { Release: { ShowAssets: true, AssetLimit: limit } } })
    const info = await h.load('@CodeUpdate/utils/format').formatReleaseInfo(releaseItem({ assets }), 'GitHub', 'owner/repo')
    assert.equal(info.assets.files.length, count)
    assert.equal(info.assets.hidden, assets.length - count)
    assert.equal(info.assets.total, assets.length)
    if (count) assert.equal(info.assets.files[0].size, '1 MB')
    const html = template(path.join(project, 'resources/CodeUpdate/index.html'), { pluResPath: path.join(project, 'resources'), sys: { scale: '', copyright: 'test' }, lifeData: [plain(info)] })
    if (count < assets.length) assert.ok(html.includes(`已折叠 ${assets.length - count} 个文件`))
    else assert.ok(!html.includes('已折叠'))
    assert.equal((html.match(/class="release-asset-name"/g) || []).length, count)
  }
  for (const [show, values] of [[false, assets], [true, []], [true, undefined]]) {
    const h = createHarness({ config: { Release: { ShowAssets: show } } })
    const info = await h.load('@CodeUpdate/utils/format').formatReleaseInfo(releaseItem({ assets: values }), 'GitHub', 'owner/repo')
    assert.equal(info.assets, undefined)
  }
})

test('Release草稿日期、附件名称转义和无效下载链接兼容', async () => {
  const h = createHarness()
  const info = await h.load('@CodeUpdate/utils/format').formatReleaseInfo(releaseItem({
    draft: true, tag_name: undefined, name: null, published_at: null, updated_at: '2026-11-10T08:01:00Z',
    assets: [{ name: '<script>file.zip</script>', size: -1, browser_download_url: 'javascript:alert(1)' }, { name: 'empty.zip', size: 0 }]
  }), 'GitHub', 'owner/repo')
  assert.match(info.time_info, /草稿更新于.*2026-11-10T08:01:00Z/)
  assert.match(info.text, /未命名发布/)
  assert.equal(info.assets.files[0].url, '')
  assert.equal(info.assets.files[0].size, '大小未知')
  assert.equal(info.assets.files[1].size, '0 B')
  const html = require('art-template')(path.join(project, 'resources/CodeUpdate/index.html'), { pluResPath: path.join(project, 'resources'), sys: { scale: '', copyright: 'test' }, lifeData: [plain(info)] })
  assert.match(html, /草稿 · 未发布/)
  assert.match(html, /&#60;script&#62;file.zip&#60;\/script&#62;/)
  assert.doesNotMatch(html, /<script>|javascript:/)
})

test('默认配置与锅巴表单覆盖所有活动设置和筛选项', () => {
  const defaults = require('yaml').parse(fs.readFileSync(path.join(project, 'resources/config/default_config.yaml'), 'utf8'))
  const h = createHarness()
  const schemas = h.load('@/modules/guoba/schemas/CodeUpdate').CodeUpdate
  const fields = new Set()
  const walk = values => values.forEach(value => { if (value.field) fields.add(value.field); if (value.componentProps?.schemas) walk(value.componentProps.schemas) })
  walk(schemas)
  for (const key of Object.keys(defaults.CodeUpdate.Activity)) assert.ok(fields.has(`CodeUpdate.Activity.${key}`), key)
  for (const key of Object.keys(defaults.CodeUpdate.Commit)) assert.ok(fields.has(`CodeUpdate.Commit.${key}`), key)
  for (const key of Object.keys(defaults.CodeUpdate.Release)) assert.ok(fields.has(`CodeUpdate.Release.${key}`), key)
  for (const key of ['events', 'labels', 'excludeLabels', 'authors', 'excludeAuthors', 'excludeBots', 'includeDrafts', 'baseBranches']) assert.ok(fields.has(key), key)
})

test('无效时间或损坏记录不会静默推进游标或覆盖数据', async () => {
  const h = createHarness()
  subscribe(h)
  installRouter(h, { issues: [item(1, { updated_at: 'invalid' })] })
  const { CodeUpdate } = h.load('@CodeUpdate')
  await CodeUpdate(true)
  assert.equal(h.store.size, 0)
  const redis = h.load('@CodeUpdate/utils/redis').redisHeler
  const key = redis.getActivityKey(redis.getRedisKey('GitHub', 'issues', 'owner/repo', ''))
  h.store.set(key, '{broken')
  await CodeUpdate(true)
  assert.equal(h.store.get(key), '{broken')
  assert.equal(h.deliveries.length, 0)
})

function commit (sha, parents = []) {
  return { sha, commit: { message: `fix: ${sha}`, author: { name: 'alice', date: '2026-11-10T08:00:00Z' }, committer: { name: 'alice' } }, parents: parents.map(sha => ({ sha })) }
}

test('手动检查仓库更新时，即使没有新动态也记录各类型和分支的请求', async () => {
  const h = createHarness({ config: { Auto: false } })
  subscribe(h, ['commits', 'releases', 'pulls', 'issues'], { branch: ['main', 'dev'] }, 1)
  subscribe(h, ['commits', 'pulls'], { branch: ['main'] }, 2)
  h.router = url => {
    if (url.pathname.includes('/commits/')) return { data: commit('abcdef') }
    if (url.pathname.endsWith('/releases')) return { data: [releaseItem()] }
    return { data: [] }
  }
  const { GitRepoUpdate } = h.load('@/apps/CodeUpdate')
  const replies = []
  await new GitRepoUpdate().check({ msg: '#检查仓库更新', user_id: 999, reply: async message => replies.push(message) })
  assert.equal(replies.at(-1), '检查完成，没有发现仓库有更新')
  assert.deepEqual(h.requests.map(({ url }) => url.pathname.split('/owner/repo/')[1]).sort(), [
    'commits/dev', 'commits/main', 'issues', 'pulls', 'releases'
  ])
  const requests = h.logs.filter(log => log.name === 'debug' && log.args[0].startsWith('请求 '))
  assert.deepEqual(requests.map(log => log.args[0]).sort(), [
    '请求 GitHub commits: owner/repo:dev',
    '请求 GitHub commits: owner/repo:main',
    '请求 GitHub issues: owner/repo',
    '请求 GitHub pulls: owner/repo',
    '请求 GitHub releases: owner/repo'
  ])
})

test('一个仓库同时监听四种类型，多分支独立去重且每种活动只查询一次', async () => {
  const h = createHarness({ config: { FirstAdd: true } })
  subscribe(h, ['commits', 'releases', 'pulls', 'issues'], { branch: ['main', 'feature/a'], labels: ['bug'] }, 1)
  subscribe(h, ['commits', 'pulls', 'issues'], { branch: ['feature/a'], labels: ['feature'] }, 2)
  h.router = url => {
    if (url.pathname.includes('/commits/')) return { data: commit(decodeURIComponent(url.pathname.split('/commits/')[1])) }
    if (url.pathname.endsWith('/releases')) return { data: [{ id: 1, tag_name: 'v1', author: { login: 'alice' } }] }
    const number = url.pathname.match(/\/pulls\/(\d+)$/)?.[1]
    if (number) return { data: item(Number(number), Number(number) === 2 ? { labels: ['feature'] } : {}) }
    return { data: [item(1), item(2, { labels: ['feature'] })] }
  }
  const module = h.load('@CodeUpdate')
  assert.equal(await module.CodeUpdate(true), 1)
  assert.equal(h.requests.filter(value => !/\/(pulls|issues)\/\d+$/.test(value.url.pathname)).length, 5)
  assert.ok(h.requests.some(value => value.url.pathname.endsWith('/commits/feature%2Fa')))
  assert.equal(h.screenshots.find(value => value.data.saveId === '1').data.lifeData.length, 5)
  assert.equal(h.screenshots.find(value => value.data.saveId === '2').data.lifeData.length, 3)
  assert.equal(await module.CodeUpdate(true), 0)
  assert.equal(h.deliveries.length, 2)
})

test('空分支总是自动解析默认分支、保留原游标身份，五分钟后发现默认分支变化', async () => {
  const h = createHarness({ config: { AutoBranch: false } })
  subscribe(h, 'commits', { branch: [] })
  let branch = 'main'
  h.router = url => ({ data: url.pathname.endsWith('/owner/repo') ? { default_branch: branch } : commit(decodeURIComponent(url.pathname.split('/commits/')[1])) })
  const module = h.load('@CodeUpdate')
  await module.CodeUpdate(true)
  assert.equal(h.requests[1].url.pathname.endsWith('/commits/main'), true)
  assert.ok(h.store.has('fixture:CodeUpdate:GitHub:owner/repo'))
  branch = 'dev'
  h.setNow('2026-11-10T08:04:00Z')
  await module.CodeUpdate(true)
  assert.equal(h.requests.filter(value => value.url.pathname.endsWith('/owner/repo')).length, 1)
  h.setNow('2026-11-10T08:06:00Z')
  await module.CodeUpdate(true)
  assert.equal(h.requests.at(-1).url.pathname.endsWith('/commits/dev'), true)
  assert.equal(h.deliveries.length, 1)
  assert.equal(h.screenshots[0].data.lifeData[0].name.branch, 'dev')
})

test('默认分支失败不请求不明确的提交、不推进游标，下次可恢复，其他类型继续检查', async () => {
  const h = createHarness()
  subscribe(h, ['commits', 'issues'])
  h.router = url => url.pathname.endsWith('/issues') ? { data: [] } : { status: 500 }
  const module = h.load('@CodeUpdate')
  await module.CodeUpdate(true)
  assert.equal(h.requests.some(value => value.url.pathname.includes('/commits')), false)
  assert.equal(h.store.size, 1)
  h.router = url => ({ data: url.pathname.endsWith('/owner/repo') ? { default_branch: 'main' } : url.pathname.includes('/commits/') ? commit('abc') : [] })
  await module.CodeUpdate(true)
  assert.equal(h.store.size, 3)
})

test('all每次刷新并跨接收者共享一次分支发现，新增分支独立初始化', async () => {
  const h = createHarness()
  subscribe(h, ['commits', 'issues'], { branch: ['all', 'ignored'] }, 1)
  subscribe(h, 'commits', { branch: 'all' }, 2)
  const names = ['main', 'dev']
  let changed = false
  h.router = url => {
    if (url.pathname.endsWith('/branches')) return { data: Number(url.searchParams.get('page')) === 1 ? names.map(name => ({ name })) : [] }
    if (url.pathname.endsWith('/issues')) return { data: [] }
    if (url.pathname.endsWith('/commits')) {
      const sha = url.searchParams.get('sha')
      const previous = sha.replace(/-true$/, '-false')
      return { data: [commit(sha, [previous]), commit(previous)], link: '<https://example.com/last>; rel="last"' }
    }
    const name = decodeURIComponent(url.pathname.split('/commits/')[1])
    return { data: commit(`${name}-${changed}`, changed ? [`${name}-false`] : []) }
  }
  const module = h.load('@CodeUpdate')
  await module.CodeUpdate(true)
  assert.equal(h.requests.filter(value => value.url.pathname.endsWith('/branches')).length, 2)
  assert.equal(h.requests.length, 5)
  names.push('feature/new')
  changed = true
  await module.CodeUpdate(true)
  assert.equal(h.requests.filter(value => value.url.pathname.endsWith('/branches')).length, 4)
  assert.equal(h.deliveries.length, 2)
  assert.equal(h.screenshots[0].data.lifeData.length, 2)
  assert.ok(h.store.has('fixture:CodeUpdate:GitHub:owner/repo:feature/new'))
  const active = await module.getAllRedisKey()
  for (const key of h.store.keys()) assert.ok(active.includes(key), key)
})

test('all后续页失败不会使用部分分支列表，清理拒绝删除记录且其他类型仍工作', async () => {
  const h = createHarness()
  subscribe(h, ['commits', 'issues'], { branch: ['all'] })
  h.router = url => url.pathname.endsWith('/issues')
    ? { data: [] }
    : Number(url.searchParams.get('page')) === 1
      ? { data: [{ name: 'main' }], link: '<https://api.github.com/next>; rel="next"' }
      : { status: 500 }
  const module = h.load('@CodeUpdate')
  await module.CodeUpdate(true)
  assert.equal(h.requests.some(value => value.url.pathname.includes('/commits')), false)
  assert.equal(h.store.size, 1)
  await assert.rejects(module.getAllRedisKey(), /本次不清理/)
  assert.equal(h.store.size, 1)
})

test('分支发现完整分页、去重并使用各提供商参数，默认Api地址仍带令牌', async () => {
  const h = createHarness()
  h.config.CodeUpdate.repos[0].ApiUrl = ''
  h.router = url => Number(url.searchParams.get('page')) === 1
    ? { data: [{ name: 'main' }], link: '<https://api.github.com/next>; rel="next"' }
    : { data: [{ name: 'main' }, { name: 'feature/a' }], link: '<https://api.github.com/prev>; rel="prev"' }
  const api = h.load('@/modules/GitApi').default
  assert.deepEqual(plain(await api.getBranches('GitHub', 'owner/repo')), ['main', 'feature/a'])
  assert.equal(h.requests[0].headers.Authorization, 'Bearer fixture-token')
  h.config.CodeUpdate.repos.push({ provider: 'MyGitea', ApiUrl: 'https://gitea.example/api/v1/repos' }, { provider: 'Gitee', token: 'gitee-token' })
  await api.getBranches('MyGitea', 'owner/repo')
  assert.equal(h.requests.at(-1).url.searchParams.get('limit'), '100')
  await api.getBranches('Gitee', 'owner/repo')
  assert.equal(h.requests.at(-1).url.searchParams.get('access_token'), 'gitee-token')
  await api.getRepositoryData('Gitee', 'owner/repo', 'commits', 'feature/a')
  assert.equal(h.requests.at(-1).url.pathname.endsWith('/commits/feature%2Fa'), true)
})

test('单个、多个、默认加指定分支及本地扫描兼容，显式分支无需访问默认分支接口', async () => {
  const h = createHarness()
  subscribe(h, 'commits', { branch: 'main,dev' })
  subscribe(h, 'commits', { branch: ['', 'dev'] }, 2)
  h.localRepos.push({ provider: 'github', repo: 'owner/local', type: 'commit', branch: 'local' }, { provider: 'github', repo: 'owner/ignored', type: 'commit', branch: 'main' })
  h.config.CodeUpdate.List.push({ Group: [3], AutoPath: true, Exclude: ['owner/ignored:main'], repos: [] })
  h.router = url => ({ data: url.pathname.includes('/commits/') ? commit('abc') : { default_branch: 'main' } })
  await h.load('@CodeUpdate').CodeUpdate(true)
  assert.equal(h.requests.filter(value => !value.url.pathname.includes('/commits/')).length, 1)
  assert.equal(h.requests.filter(value => value.url.pathname.includes('/commits/')).length, 4)
  assert.equal(h.requests.some(value => value.url.pathname.includes('ignored')), false)
  assert.equal(h.config.CodeUpdate.List[0].repos[0].branch, 'main,dev')
})

test('初始化自动合并兼容的旧类型和分支，保留不同筛选与群策略，保存后写永久标记', async () => {
  const h = createHarness({ config: { AutoBranch: false, AutoBranchTips: 'old' } })
  const repo = { provider: 'GitHub', repo: 'owner/repo' }
  h.config.CodeUpdate.List = [
    {
      Group: [1],
      note: '原备注',
      repos: [
        { ...repo, type: 'commit', branch: 'main' },
        { ...repo, type: 'commits', branch: 'dev' },
        { ...repo, type: 'releases' },
        { ...repo, type: 'pulls', events: ['merged'] },
        { ...repo, type: 'issues', labels: ['bug'] }
      ]
    },
    { QQ: [2], repos: [{ ...repo, type: 'issues' }] }
  ]
  const migration = h.load('@/config/codeUpdateMigration')
  let saved
  const config = await h.loadConfig(async () => {
    assert.equal(h.store.has(migration.CODE_UPDATE_MIGRATION_KEY), false)
    saved = plain(h.config.CodeUpdate)
  })
  assert.equal(config.CodeUpdate.List[0].repos.length, 3)
  assert.deepEqual(saved.List[0].repos[0].type, ['commits', 'releases'])
  assert.deepEqual(saved.List[0].repos[0].branch, ['main', 'dev'])
  assert.deepEqual(saved.List[0].repos[1].events, ['merged'])
  assert.deepEqual(saved.List[0].repos[2].labels, ['bug'])
  assert.equal(saved.List[0].note, '原备注')
  assert.equal(saved.AutoBranch, undefined)
  assert.equal(h.redisWrites.at(-1).key, migration.CODE_UPDATE_MIGRATION_KEY)
  assert.equal(h.redisWrites.at(-1).options, undefined)
  h.config.CodeUpdate.List[0].repos.push({ ...repo, type: 'issues' })
  await h.loadConfig(async () => assert.fail('有标记时不应再次迁移保存'))
  assert.equal(h.config.CodeUpdate.List[0].repos.at(-1).type, 'issues')
})

test('迁移合并指定及默认提交分支，all优先，保留空的类型数组且拒绝未知类型', () => {
  const h = createHarness()
  const migration = h.load('@/config/codeUpdateMigration')
  const repo = { provider: 'GitHub', repo: 'owner/repo' }
  const merged = migration.migrateRepositoryList([{ ...repo, type: 'commit' }, { ...repo, type: 'commits', branch: 'dev' }])
  assert.deepEqual(plain(merged[0].branch), ['', 'dev'])
  const all = migration.migrateRepositoryList([...plain(merged), { ...repo, type: 'commits', branch: 'all' }])
  assert.deepEqual(plain(all[0].branch), ['all'])
  assert.deepEqual(plain(migration.normalizeRepository({ ...repo, type: [] }).type), [])
  assert.throws(() => migration.migrateRepositoryList([{ ...repo, type: 'unsupported' }]), /不支持/)
})

test('保存、读取Redis或写迁移标记失败都不标记成功；已保存配置可在下次启动重试', async () => {
  for (const failure of ['save', 'read', 'marker']) {
    const h = createHarness()
    subscribe(h, 'issues', { type: 'issues' })
    const { migrateCodeUpdateConfig, CODE_UPDATE_MIGRATION_KEY: key } = h.load('@/config/codeUpdateMigration')
    let fail = true
    let saves = 0
    const storage = {
      get: async name => { if (fail && failure === 'read') throw new Error('read'); return h.store.get(name) ?? null },
      copy: async (name, value) => { if (!h.store.has(name)) h.store.set(name, value) },
      set: async (name, value) => { if (fail && failure === 'marker') throw new Error('marker'); h.store.set(name, value); return 'OK' }
    }
    const save = async () => { saves++; if (fail && failure === 'save') throw new Error('save') }
    await assert.rejects(migrateCodeUpdateConfig(h.config.CodeUpdate, save, storage))
    assert.equal(h.store.has(key), false)
    fail = false
    assert.equal(await migrateCodeUpdateConfig(h.config.CodeUpdate, save, storage), true)
    assert.deepEqual(plain(h.config.CodeUpdate.List[0].repos[0].type), ['issues'])
    const count = saves
    assert.equal(await migrateCodeUpdateConfig(h.config.CodeUpdate, save, storage), false)
    assert.equal(saves, count)
  }
})

test('初始化保存失败记录错误但继续兼容旧配置，下一次启动自动重试', async () => {
  const h = createHarness()
  subscribe(h, 'issues', { type: 'issues' })
  const migration = h.load('@/config/codeUpdateMigration')
  await h.loadConfig(async () => { throw new Error('fixture save failure') })
  assert.equal(h.store.has(migration.CODE_UPDATE_MIGRATION_KEY), false)
  assert.ok(h.logs.some(value => value.name === 'error' && value.args[0].includes('下次启动将重试')))
  await h.loadConfig()
  assert.equal(h.store.has(migration.CODE_UPDATE_MIGRATION_KEY), true)
})

test('迁移衔接旧发布分支和大小写游标，不覆盖现有记录，活动积压仍可重试', async () => {
  const h = createHarness()
  subscribe(h, 'issues', {}, 1)
  const data = { issues: [] }
  installRouter(h, data)
  const module = h.load('@CodeUpdate')
  await module.CodeUpdate(true)
  h.failures.add('Group:1')
  h.setNow('2026-11-10T08:02:00Z')
  data.issues = [item(1, { updated_at: '2026-11-10T08:01:00Z' })]
  await module.CodeUpdate(true)
  const journal = [...h.store.entries()][0]
  h.config.CodeUpdate.List[0].repos.push({ provider: 'github', repo: 'owner/other', type: 'releases', branch: 'main' })
  h.store.set('fixture:CodeUpdate:githubReleases:owner/other:main', JSON.stringify([{ shacode: '1' }]))
  h.store.set('fixture:CodeUpdate:githubReleases:owner/other:main:delivery:Group:1', JSON.stringify([{ shacode: '1' }]))
  await h.loadConfig()
  const cursor = 'fixture:CodeUpdate:GitHubReleases:owner/other'
  assert.equal(h.store.get(cursor), JSON.stringify([{ shacode: '1' }]))
  assert.equal(h.store.get(`${cursor}:delivery:Group:1`), JSON.stringify([{ shacode: '1' }]))
  assert.equal(h.store.get(journal[0]), journal[1])
  h.failures.clear()
  h.router = url => ({ data: url.pathname.endsWith('/releases') ? [{ id: 1, tag_name: 'v1', author: { login: 'alice' } }] : data.issues })
  await module.CodeUpdate(true)
  assert.equal(h.screenshots.at(-1).data.lifeData.length, 1)
  assert.equal(h.screenshots.at(-1).data.lifeData[0].detail.kind, 'Issue')
  const fresh = createHarness()
  fresh.config.CodeUpdate.List = [{ repos: [{ provider: 'github', repo: 'owner/repo', type: 'releases', branch: 'main' }] }]
  fresh.store.set('fixture:CodeUpdate:githubReleases:owner/repo:main', JSON.stringify([{ shacode: 'old' }]))
  fresh.store.set('fixture:CodeUpdate:GitHubReleases:owner/repo', JSON.stringify([{ shacode: 'current' }]))
  await fresh.loadConfig()
  assert.equal(fresh.store.get('fixture:CodeUpdate:GitHubReleases:owner/repo'), JSON.stringify([{ shacode: 'current' }]))
})

test('锅巴监听类型为多选、分支为标签输入，旧默认分支开关已移除', () => {
  const h = createHarness()
  const fields = new Map()
  const walk = values => values.forEach(value => { if (value.field) fields.set(value.field, value); if (value.componentProps?.schemas) walk(value.componentProps.schemas) })
  walk(h.load('@/modules/guoba/schemas/CodeUpdate').CodeUpdate)
  assert.equal(fields.get('type').component, 'Select')
  assert.equal(fields.get('type').componentProps.mode, 'multiple')
  assert.equal(fields.get('branch').componentProps.mode, 'tags')
  assert.equal(fields.has('CodeUpdate.AutoBranch'), false)
})

test('锅巴深层设置可保存，更新单个Activity字段保留其他设置和监听列表', async () => {
  const h = createHarness()
  subscribe(h, ['commits', 'issues'], { branch: ['all'] })
  let saves = 0
  const config = await h.loadConfig(async () => { saves++ })
  const before = plain(config.CodeUpdate)
  await config.modify('CodeUpdate', 'Activity.PageSize', 20)
  assert.equal(config.CodeUpdate.Activity.PageSize, 20)
  assert.equal(config.CodeUpdate.Activity.BodyLimit, before.Activity.BodyLimit)
  assert.deepEqual(plain(config.CodeUpdate.List), before.List)
  assert.equal(saves, 2)
  await assert.rejects(config.modify('CodeUpdate', '__proto__.polluted', true), /无效/)
  h.configFacade = config
  const { configInfo } = h.load('@/modules/guoba').supportGuoba()
  const updated = await configInfo.setConfigData({ 'CodeUpdate.Activity.PageSize': 30, 'CodeUpdate.Activity.BatchSize': 3 }, { Result: { ok: () => 'saved' } })
  assert.equal(updated, 'saved')
  assert.equal(config.CodeUpdate.Activity.PageSize, 30)
  assert.equal(config.CodeUpdate.Activity.BatchSize, 3)
  assert.deepEqual(plain(config.CodeUpdate.List), before.List)
})

test('维护期间配置对象、数组和锅巴设置在修改内存之前被拒绝，磁盘保存也被阻止', async () => {
  const h = createHarness()
  let saves = 0
  const config = await h.loadConfig(async () => { saves++ })
  h.configFacade = config
  const { configInfo } = h.load('@/modules/guoba').supportGuoba()
  const lifecycle = h.load('@/utils/lifecycle')
  const finishMaintenance = deferred()
  const before = plain(config.config)
  const initialSaves = saves
  const cleaning = lifecycle.withMaintenance(async () => { await finishMaintenance.promise })
  try {
    await assert.rejects(config.modify('CodeUpdate', 'Activity.PageSize', 20), /维护/)
    await assert.rejects(config.modifyarr('CodeUpdate', 'List', { Group: [123], repos: [] }), /维护/)
    await assert.rejects(config.modifyarr('MissingConfig', 'items', 'value'), /维护/)
    await assert.rejects(config.configSave(), /维护/)
    await assert.rejects(configInfo.setConfigData({ 'CodeUpdate.Activity.PageSize': 30, 'CodeUpdate.Activity.BatchSize': 3 }, { Result: { ok: () => 'saved' } }), /维护/)
    assert.deepEqual(plain(config.config), before)
    assert.equal(saves, initialSaves)
  } finally {
    finishMaintenance.resolve()
    await cleaning
  }
  await config.modify('CodeUpdate', 'Activity.PageSize', 20)
  assert.equal(config.CodeUpdate.Activity.PageSize, 20)
  assert.equal(saves, initialSaves + 1)
})

test('锅巴已接受的多字段保存完成后才进入维护，异步保存后续字段不会被维护中断', async () => {
  const h = createHarness()
  const firstSaving = deferred()
  const resumeSaving = deferred()
  let blockNext = false
  let saves = 0
  const config = await h.loadConfig(async () => {
    saves++
    if (blockNext) {
      blockNext = false
      firstSaving.resolve()
      await resumeSaving.promise
    }
  })
  h.configFacade = config
  const { configInfo } = h.load('@/modules/guoba').supportGuoba()
  const lifecycle = h.load('@/utils/lifecycle')
  const initialSaves = saves
  let observed
  blockNext = true
  const saving = configInfo.setConfigData({ 'CodeUpdate.Activity.PageSize': 25, 'CodeUpdate.Activity.BatchSize': 3 }, { Result: { ok: () => 'saved' } })
  await firstSaving.promise
  const cleaning = lifecycle.withMaintenance(async () => { observed = plain(config.CodeUpdate.Activity) })
  try {
    const before = plain(config.config)
    await assert.rejects(config.modify('CodeUpdate', 'Activity.BodyLimit', 999), /维护/)
    assert.deepEqual(plain(config.config), before)
    assert.equal(observed, undefined)
  } finally {
    resumeSaving.resolve()
  }
  assert.equal(await saving, 'saved')
  await cleaning
  assert.equal(observed.PageSize, 25)
  assert.equal(observed.BatchSize, 3)
  assert.equal(saves, initialSaves + 2)
})

test('分支接口限制每页数量且没有Link时继续分页，忽略分页的接口不能误判为完整列表', async () => {
  const h = createHarness()
  h.config.CodeUpdate.repos.push({ provider: 'MyGitea', ApiUrl: 'https://gitea.example/api/v1/repos' })
  h.router = url => ({ data: Number(url.searchParams.get('page')) < 3 ? [{ name: Number(url.searchParams.get('page')) === 1 ? 'main' : 'dev' }] : [] })
  const api = h.load('@/modules/GitApi').default
  assert.deepEqual(plain(await api.getBranches('MyGitea', 'owner/repo')), ['main', 'dev'])
  assert.equal(h.requests.length, 3)
  h.router = () => ({ data: [{ name: 'main' }] })
  assert.equal(await api.getBranches('MyGitea', 'owner/repo'), false)
})

test('清理命令在分支查询失败时回复取消，确认失败也结束等待且保留全部记录', async () => {
  const h = createHarness()
  subscribe(h, 'commits', { branch: ['all'] })
  const active = 'fixture:CodeUpdate:GitHub:owner/repo:main'
  const stale = 'fixture:CodeUpdate:GitHub:owner/old:main'
  h.store.set(active, 'active')
  h.store.set(stale, 'stale')
  h.router = () => ({ status: 500 })
  const { DFUpdate } = h.load('@/apps/update')
  const app = new DFUpdate()
  const replies = []
  app.e = { msg: '#DF清理无效数据', user_id: 1, self_id: 2, group_id: 3, isMaster: true, reply: async value => replies.push(value) }
  await app.clear(app.e)
  assert.match(replies.at(-1), /清理已取消/)
  assert.equal(app.context, null)

  h.router = url => ({ data: url.searchParams.get('page') === '1' ? [{ name: 'other' }] : [] })
  await app.clear(app.e)
  const original = app.e
  assert.equal(app.context, 'confirmMaintenance', replies.at(-1))
  h.router = () => ({ status: 500 })
  app.e.msg = '#确认清理'
  await app.confirmMaintenance(original)
  assert.match(replies.at(-1), /操作失败/)
  assert.equal(app.context, null)
  assert.deepEqual(plain(app.finishes), ['confirmMaintenance'])
  assert.equal(original.dfMaintenance, undefined)
  assert.deepEqual([...h.store], [[active, 'active'], [stale, 'stale']])

  // A later successful confirmation rechecks subscriptions and keeps keys that became active.
  h.router = url => ({ data: url.searchParams.get('page') === '1' ? [{ name: 'other' }] : [] })
  await app.clear(app.e)
  h.config.CodeUpdate.List[0].repos[0].branch = ['main']
  await app.confirmMaintenance(app.e)
  assert.deepEqual([...h.store.keys()], [active])
  assert.match(replies.at(-1), /成功清理1个/)
  assert.equal(app.context, null)
})

test('手动检查全部分支在发现分支前给出提示，失败后回复原因并释放检查锁', async () => {
  const h = createHarness()
  subscribe(h, 'commits', { branch: ['all'] })
  const replies = []
  h.router = () => {
    assert.match(replies[0], /正在检查/)
    return { status: 500 }
  }
  const { CodeUpdate } = h.load('@CodeUpdate')
  assert.equal(await CodeUpdate(true, { user_id: 1, reply: async value => replies.push(value) }), false)
  assert.match(replies.at(-1), /分支列表失败/)
  assert.equal(h.store.size, 0)
  h.config.CodeUpdate.List[0].repos[0].branch = ['main']
  h.router = () => ({ data: commit('abc') })
  assert.equal(await CodeUpdate(true), 0)
  assert.equal(h.store.size, 2)
})

function diffRouter (h, data) {
  h.router = url => {
    if (url.pathname.endsWith('/files')) {
      const page = Number(url.searchParams.get('page'))
      const size = Number(url.searchParams.get('per_page'))
      const last = Math.ceil(data.files.length / size)
      const link = (number, rel) => `<${url.origin}${url.pathname}?per_page=${size}&page=${number}>; rel="${rel}"`
      if (data.failAfterFirstPage && page > 1) return { status: 500 }
      return {
        data: data.files.slice((page - 1) * size, page * size),
        link: page < last ? `${link(page + 1, 'next')}, ${link(last, 'last')}` : link(1, 'first')
      }
    }
    if (url.pathname.endsWith('.diff')) return { text: data.raw || '' }
    if (url.pathname.endsWith('/comments')) return { data: data.comments || [] }
    const number = url.pathname.match(/\/pulls\/(\d+)$/)?.[1]
    if (number) return { data: data.pulls.find(value => String(value.number) === number) }
    return { data: url.pathname.endsWith('/pulls') ? data.pulls : data.issues || [] }
  }
}

const SMALL_PATCH = '@@ -1,2 +1,2 @@\n-oldValue()\n+newValue()\n unchanged()'

test('PR diff默认关闭，开启后展示增删代码和行号，多群共享一次diff查询', async () => {
  for (const enabled of [false, true]) {
    const h = createHarness({ config: { FirstAdd: true, Activity: { ShowDiff: enabled } } })
    subscribe(h, 'pulls', {}, 1)
    subscribe(h, 'pulls', {}, 2)
    const data = { pulls: [item(1, { html_url: 'https://github.com/owner/repo/pull/1', changed_files: 1, additions: 1, deletions: 1 })], files: [{ filename: 'src/main.ts', status: 'modified', additions: 1, deletions: 1, patch: SMALL_PATCH }] }
    diffRouter(h, data)
    await h.load('@CodeUpdate').CodeUpdate(true)
    assert.equal(h.deliveries.length, 2)
    assert.equal(h.requests.filter(value => value.url.pathname.endsWith('/files')).length, enabled ? 1 : 0)
    const info = h.screenshots[0].data.lifeData[0]
    if (!enabled) { assert.equal(info.diff, undefined); continue }
    assert.equal(info.diff.collapsed, false)
    assert.equal(info.diff.url, 'https://github.com/owner/repo/pull/1/files')
    assert.deepEqual(info.diff.files[0].lines.map(line => [line.kind, line.oldNumber, line.newNumber]), [
      ['hunk', undefined, undefined], ['delete', 1, undefined], ['add', undefined, 1], ['context', 2, 2]
    ])
    assert.ok(h.deliveries[0].message.some(value => typeof value === 'string' && value.includes('/pull/1/files')))
  }
})

test('PR超过文件或行数上限时保留准确摘要，完整diff链接只随消息发送', async () => {
  for (const byFiles of [true, false]) {
    const h = createHarness({ config: { FirstAdd: true, Activity: { ShowDiff: true, DiffMaxFiles: 2, DiffMaxLines: byFiles ? 40 : 2 } } })
    subscribe(h, 'pulls')
    const data = {
      pulls: [item(1, { html_url: 'https://github.com/owner/repo/pull/1', changed_files: byFiles ? 8 : 1 })],
      files: Array.from({ length: byFiles ? 8 : 1 }, (_, index) => ({ filename: `src/file${index}.ts`, additions: 1, deletions: 1, patch: SMALL_PATCH }))
    }
    diffRouter(h, data)
    await h.load('@CodeUpdate').CodeUpdate(true)
    const info = h.screenshots[0].data.lifeData[0]
    assert.equal(info.diff.collapsed, true)
    assert.equal(info.diff.fileCount, byFiles ? 8 : 1)
    assert.equal(info.diff.files.length, byFiles ? 2 : 1)
    assert.ok(info.diff.files.every(file => file.lines.length === 0))
    assert.equal(h.requests.filter(({ url }) => url.pathname.endsWith('/files')).length, 1)
    assert.ok(h.deliveries[0].message.some(value => typeof value === 'string' && value.includes(info.diff.url)))
    const template = require('art-template')
    const html = template(path.join(project, 'resources/CodeUpdate/index.html'), { pluResPath: '', sys: { scale: '', copyright: '' }, lifeData: [info] })
    assert.match(html, byFiles ? /8 个文件/ : /1 个文件/)
    assert.match(html, /src\/file0.ts/)
    assert.doesNotMatch(html, /至少|代码\s*Diff|已收起|已展开|查看完整\s*Diff|PR原文|\/pull\/1\/files|oldValue|newValue/i)
  }
})

test('PR缺少文件统计时分页确认总数，无法读到最后一页时只展示已取得的文件', async () => {
  for (const failAfterFirstPage of [false, true]) {
    const h = createHarness({ config: { FirstAdd: true, Activity: { ShowDiff: true } } })
    subscribe(h, 'pulls')
    const files = Array.from({ length: 11 }, (_, index) => ({ filename: `src/file${index}.ts`, patch: SMALL_PATCH }))
    diffRouter(h, { pulls: [item(1)], files, failAfterFirstPage })
    await h.load('@CodeUpdate').CodeUpdate(true)
    const info = h.screenshots[0].data.lifeData[0]
    assert.equal(info.diff.fileCount, failAfterFirstPage ? null : 11)
    assert.equal(info.diff.files.length, 3)
    assert.equal(info.diff.collapsed, true)
    const template = require('art-template')
    const html = template(path.join(project, 'resources/CodeUpdate/index.html'), { pluResPath: '', sys: { scale: '', copyright: '' }, lifeData: [info] })
    assert.match(html, failAfterFirstPage ? /文件总数未知 · 已列出 3 个/ : /11 个文件 · 仅列出 3 个/)
    assert.doesNotMatch(html, /至少|4 个文件/)
  }
})

test('diff获取失败或PR的源、目标和文件总数变化时仍推送，但不展示其他版本的diff', async () => {
  for (const changed of ['request', 'head', 'base', 'count']) {
    const h = createHarness({ config: { FirstAdd: true, Activity: { ShowDiff: true } } })
    subscribe(h, 'pulls')
    let filesFetched = false
    h.router = url => {
      if (url.pathname.endsWith('/files')) {
        filesFetched = true
        return changed === 'request' ? { status: 500 } : { data: [{ filename: 'main.ts', patch: SMALL_PATCH }] }
      }
      const current = item(1, {
        head: { sha: filesFetched && changed === 'head' ? 'new-head' : 'old-head' },
        base: { ref: 'main', sha: changed === 'count' ? undefined : filesFetched && changed === 'base' ? 'new-base' : 'old-base' },
        changed_files: filesFetched && changed === 'count' ? 1 : 8
      })
      return { data: /\/pulls\/1$/.test(url.pathname) ? current : [current] }
    }
    await h.load('@CodeUpdate').CodeUpdate(true)
    assert.equal(h.deliveries.length, 1)
    assert.match(h.screenshots[0].data.lifeData[0].diff.unavailable, /暂不可用/, changed)
    assert.equal(h.screenshots[0].data.lifeData[0].diff.files.length, 0, changed)
    assert.ok(Object.keys(JSON.parse([...h.store.values()][0]).items).includes('1'))
  }
})

test('失败消息保存当时diff，PR出现后续代码时重试不会替换旧内容', async () => {
  const h = createHarness({ config: { FirstAdd: true, Activity: { ShowDiff: true } } })
  subscribe(h, 'pulls', {}, 1)
  subscribe(h, 'pulls', {}, 2)
  const data = { pulls: [item(1)], files: [{ filename: 'main.ts', patch: SMALL_PATCH }] }
  diffRouter(h, data)
  h.failures.add('Group:2')
  const { CodeUpdate } = h.load('@CodeUpdate')
  await CodeUpdate(true)
  const journal = JSON.parse([...h.store.values()][0])
  assert.match(Object.values(journal.pending)[0].event.diff.files[0].lines[2].text, /newValue/)
  data.pulls[0] = item(1, { head: { sha: 'bbbb' }, updated_at: '2026-11-10T08:01:00Z' })
  data.files[0].patch = '@@ -1 +1 @@\n-old\n+laterCode'
  h.setNow('2026-11-10T08:02:00Z')
  h.failures.clear()
  await CodeUpdate(true)
  assert.equal(h.requests.filter(value => value.url.pathname.endsWith('/files')).length, 1)
  assert.equal(h.deliveries.length, 3)
  assert.match(h.screenshots.at(-1).data.lifeData[0].diff.files[0].lines[2].text, /newValue/)
  assert.deepEqual(JSON.parse([...h.store.values()][0]).pending, {})
})

test('静默基线、过滤掉的PR、Issue和普通评论均不请求diff，手动预览遵守条目上限', async () => {
  const h = createHarness({ config: { Activity: { ShowDiff: true, InitialLimit: 1 } } })
  subscribe(h, 'pulls', { events: ['opened', 'commented'] })
  subscribe(h, 'issues')
  const data = { pulls: [item(1), item(2)], issues: [item(3)], files: [{ filename: 'main.ts', patch: SMALL_PATCH }], comments: [] }
  diffRouter(h, data)
  const { CodeUpdate } = h.load('@CodeUpdate')
  await CodeUpdate(true)
  assert.equal(h.requests.some(value => value.url.pathname.endsWith('/files')), false)
  const before = [...h.store]
  await CodeUpdate(false, { user_id: 1, reply: async () => true })
  assert.deepEqual([...h.store], before)
  assert.equal(h.requests.filter(value => value.url.pathname.endsWith('/files')).length, 1)
  const preview = h.screenshots.at(-1).data.lifeData
  assert.equal(preview.filter(info => info.detail.kind === 'PR').length, 1)
  h.requests.length = 0
  data.pulls[0] = item(1, { comments: 1, updated_at: '2026-11-10T08:01:00Z' })
  data.comments = [{ id: 1, body: '普通评论', created_at: '2026-11-10T08:01:00Z', user: { login: 'alice' } }]
  h.setNow('2026-11-10T08:02:00Z')
  await CodeUpdate(true)
  assert.equal(h.requests.some(value => value.url.pathname.endsWith('/files')), false)
  assert.equal(h.screenshots.at(-1).data.lifeData[0].diff, undefined)
  const filtered = createHarness({ config: { FirstAdd: true, Activity: { ShowDiff: true } } })
  subscribe(filtered, 'pulls', { labels: ['missing-label'] })
  diffRouter(filtered, data)
  await filtered.load('@CodeUpdate').CodeUpdate(true)
  assert.equal(filtered.requests.some(value => value.url.pathname.endsWith('/files')), false)
})

test('Gitee和Gitcode文件diff兼容路径字段、令牌及分页，新增文件的行号从1开始', async () => {
  const h = createHarness({ config: { Activity: { ShowDiff: true } } })
  h.config.CodeUpdate.repos.push({ provider: 'Gitee', token: 'gitee-token' })
  h.router = url => ({ data: Number(url.searchParams.get('page')) === 1 ? [{ new_path: 'new.ts', old_path: 'old.ts', renamed_file: true, diff: '@@ -0,0 +1,2 @@\n+first\n+second' }] : [] })
  const api = h.load('@/modules/GitApi').default
  const raw = await api.getPullRequestDiff('Gitee', 'owner/repo', '1', 3)
  assert.equal(h.requests[0].url.searchParams.get('access_token'), 'gitee-token')
  assert.equal(h.requests.length, 2)
  const utils = h.load('@CodeUpdate/utils/activity')
  const event = utils.makeActivityEvent({ provider: 'Gitee', repo: 'owner/repo', type: 'pulls' }, utils.normalizeActivityItem(item(1), 'pulls'), ['opened'])
  const diff = h.load('@CodeUpdate/utils/diff').normalizePullRequestDiff(raw, event)
  assert.equal(diff.files[0].filename, 'new.ts')
  assert.equal(diff.files[0].previousFilename, 'old.ts')
  assert.equal(diff.files[0].status, '重命名')
  assert.deepEqual(plain(diff.files[0].lines).slice(1).map(line => line.newNumber), [1, 2])
  await api.getPullRequestDiff('Gitcode', 'owner/repo', '1', 3)
  assert.ok(h.requests.at(-1).url.pathname.endsWith('/pulls/1/files'))
})

test('Gitea从原始diff获取代码，解析重命名、带空格和转义Unicode路径及二进制文件', async () => {
  const h = createHarness({ config: { Activity: { ShowDiff: true, DiffMaxFiles: 3 } } })
  h.config.CodeUpdate.repos.push({ provider: 'MyGitea', ApiUrl: 'https://gitea.example/api/v1/repos' })
  const raw = String.raw`diff --git "a/old name.ts" "b/new name.ts"
similarity index 80%
rename from old name.ts
rename to new name.ts
--- "a/old name.ts"
+++ "b/new name.ts"
@@ -1 +1 @@
-old
+new
diff --git "a/\346\226\260.ts" "b/\346\226\260.ts"
new file mode 100644
--- /dev/null
+++ "b/\346\226\260.ts"
@@ -0,0 +1 @@
+hello
diff --git a/logo.png b/logo.png
Binary files a/logo.png and b/logo.png differ
`
  h.router = () => ({ text: raw })
  const data = await h.load('@/modules/GitApi').default.getPullRequestDiff('MyGitea', 'owner/repo', '1', 3)
  assert.ok(h.requests[0].url.pathname.endsWith('/pulls/1.diff'))
  const utils = h.load('@CodeUpdate/utils/activity')
  const event = utils.makeActivityEvent({ provider: 'MyGitea', repo: 'owner/repo', type: 'pulls' }, utils.normalizeActivityItem(item(1), 'pulls'), ['opened'])
  const diff = h.load('@CodeUpdate/utils/diff').normalizePullRequestDiff(data, event)
  assert.deepEqual(plain(diff.files).map(file => file.filename), ['new name.ts', '新.ts', 'logo.png'])
  assert.equal(diff.files[0].previousFilename, 'old name.ts')
  assert.equal(diff.files[1].status, '新增')
  assert.equal(diff.files[2].missingPatch, true)
})

test('Gitea巨大diff在读取上限处停止，长代码行及过量diff不会撑大渲染数据', async () => {
  const h = createHarness({ config: { Activity: { ShowDiff: true, DiffMaxLines: 5 } } })
  h.config.CodeUpdate.repos.push({ provider: 'MyGitea', ApiUrl: 'https://gitea.example/api/v1/repos' })
  let chunks = 0
  h.router = () => ({ chunks: ['diff --git a/big.ts b/big.ts\n--- a/big.ts\n+++ b/big.ts\n@@ -0,0 +1,200000 @@\n' + '+x\n'.repeat(200000), 'must-not-be-read'], onChunk: () => chunks++ })
  const data = await h.load('@/modules/GitApi').default.getPullRequestDiff('MyGitea', 'owner/repo', '1', 3)
  assert.equal(data.truncated, true)
  assert.ok(Buffer.byteLength(data.text) <= 512 * 1024)
  assert.equal(chunks, 1)
  const utils = h.load('@CodeUpdate/utils/activity')
  const event = utils.makeActivityEvent({ provider: 'MyGitea', repo: 'owner/repo', type: 'pulls' }, utils.normalizeActivityItem(item(1), 'pulls'), ['opened'])
  const normalize = h.load('@CodeUpdate/utils/diff').normalizePullRequestDiff
  assert.equal(normalize(data, event).collapsed, true)
  const long = normalize({ kind: 'files', hasMore: false, files: [{ filename: 'long.ts', patch: '@@ -0,0 +1 @@\n+' + 'x'.repeat(50000) }] }, event)
  assert.equal(long.collapsed, true)
  assert.ok(long.files[0].lines.every(line => line.text.length <= 161))
  assert.ok(JSON.stringify(long).length < 2000)
})

test('diff代码和文件名安全转义且保留原文，关闭展示后不渲染已保存的diff', async () => {
  const h = createHarness({ config: { Translate: true, Activity: { ShowDiff: true } } })
  const utils = h.load('@CodeUpdate/utils/activity')
  const event = utils.makeActivityEvent({ provider: 'GitHub', repo: 'owner/repo', type: 'pulls' }, utils.normalizeActivityItem(item(1), 'pulls'), ['opened'])
  event.diff = h.load('@CodeUpdate/utils/diff').normalizePullRequestDiff({ kind: 'files', hasMore: false, files: [{ filename: '<img src=x>.ts', patch: '@@ -0,0 +1 @@\n+<script>alert("test")</script>' }] }, event)
  const format = h.load('@CodeUpdate/utils/formatActivity').formatActivityInfo
  const info = plain(await format(event))
  assert.match(info.diff.files[0].lines[1].text, /<script>/)
  const template = require('art-template')
  const html = template(path.join(project, 'resources/CodeUpdate/index.html'), { pluResPath: '', sys: { scale: '', copyright: '' }, lifeData: [info] })
  assert.doesNotMatch(html, /<script>|<img src=x>/)
  assert.match(html, /(?:&lt;|&#60;)script(?:&gt;|&#62;)/)
  assert.match(html, /(?:&lt;|&#60;)img src=x(?:&gt;|&#62;).ts/)
  h.config.CodeUpdate.Activity.ShowDiff = false
  assert.equal((await format(event)).diff, undefined)
})

test('文件API的大JSON响应也受读取上限保护，平台省略的补丁自动收起', async () => {
  const h = createHarness({ config: { Activity: { ShowDiff: true } } })
  let reads = 0
  h.router = () => ({ chunks: [JSON.stringify([{ filename: 'large.ts', patch: 'x'.repeat(600000) }]), 'must-not-read'], onChunk: () => reads++ })
  assert.equal(await h.load('@/modules/GitApi').default.getPullRequestDiff('GitHub', 'owner/repo', '1', 3), false)
  assert.equal(reads, 1)
  const utils = h.load('@CodeUpdate/utils/activity')
  const event = utils.makeActivityEvent({ provider: 'GitHub', repo: 'owner/repo', type: 'pulls' }, utils.normalizeActivityItem(item(1), 'pulls'), ['opened'])
  const diff = h.load('@CodeUpdate/utils/diff').normalizePullRequestDiff({ kind: 'files', hasMore: false, files: [{ filename: 'partial.ts', additions: 30, deletions: 0, patch: '@@ -0,0 +1 @@\n+onlyOneLine' }] }, event)
  assert.equal(diff.collapsed, true)
})

test('请求估算解析五/六段Cron、秒级任务、范围及周/月日历限制', () => {
  const { cronChecksPerHour } = createHarness().load('@/utils/gitRequestEstimate')
  const now = new Date('2026-11-11T12:00:00')
  for (const [cron, expected] of [
    ['0 */30 * * * *', 2], ['*/30 * * * *', 2], ['*/15 * * * * *', 240],
    ['* * * * * *', 3600], ['0 0 */6 * * *', 1 / 6], ['0 0 9,17 * * *', 1 / 12]
  ]) assert.equal(cronChecksPerHour(cron, now), expected, cron)
  let weekdays = 0
  for (let day = 0; day < 366; day++) {
    const date = new Date(now)
    date.setDate(date.getDate() + day)
    if (date.getDay() > 0 && date.getDay() < 6) weekdays++
  }
  assert.equal(cronChecksPerHour('0 0 9-17 * * MON-FRI', now), weekdays * 9 / (366 * 24))
  assert.equal(cronChecksPerHour('0 0 12 1 * *', now), 12 / (366 * 24))
  assert.throws(() => cronChecksPerHour('bad cron', now))
})

test('按平台估算去重后的多类型多分支仓库，包含本地扫描并尊重排除项', () => {
  const h = createHarness()
  const rule = { provider: 'GitHub', repo: 'owner/repo', type: ['commits', 'releases', 'pulls', 'issues'], branch: ['main', 'dev'] }
  h.config.CodeUpdate.List.push(
    { Group: [1, 2], AutoPath: true, Exclude: ['owner/excluded:main'], repos: [rule] },
    { QQ: [3], repos: [{ ...rule, provider: 'github', labels: ['bug'] }, { provider: 'Gitee', repo: 'owner/repo', type: ['commits', 'releases'] }] }
  )
  const local = [
    { provider: 'github', repo: 'owner/repo', type: 'commit', branch: 'main' },
    { provider: 'GitHub', repo: 'owner/local', type: 'commit', branch: 'main' },
    { provider: 'Gitee', repo: 'owner/excluded', type: 'commit', branch: 'main' }
  ]
  const estimates = plain(h.load('@/utils/gitRequestEstimate').estimateGitRequests(h.config.CodeUpdate, local, 2))
  const github = estimates.find(value => value.provider.toLowerCase() === 'github')
  const gitee = estimates.find(value => value.provider === 'Gitee')
  assert.equal(github.repositories, 2)
  assert.deepEqual(github.methods, { commits: 3, releases: 1, pulls: 1, issues: 1 })
  assert.equal(github.perCheck, 6)
  assert.equal(github.perHour, 12)
  assert.equal(gitee.repositories, 1)
  assert.equal(gitee.defaultBranches, 1)
  assert.equal(gitee.defaultPerHour, 2)
  assert.equal(gitee.perHour, 6)
  assert.equal(h.requests.length, 0)
})

test('默认分支查询共享去重并使用五分钟缓存，关闭自动检查时为零', () => {
  const h = createHarness()
  subscribe(h, 'commits', {}, 1)
  subscribe(h, 'commits', {}, 2)
  const { estimateGitRequests } = h.load('@/utils/gitRequestEstimate')
  let [value] = estimateGitRequests(h.config.CodeUpdate, [], 120)
  assert.equal(value.defaultBranches, 1)
  assert.equal(value.defaultPerHour, 12)
  assert.equal(value.perHour, 132)
  const rates = h.load('@/utils/gitRequestEstimate').cronRequestRates('0 */4 * * * *')
  assert.equal(rates.checksPerHour, 15)
  assert.equal(rates.defaultChecksPerHour, 7.5)
  const clustered = h.load('@/utils/gitRequestEstimate').cronRequestRates('0 0-9 12 * * *')
  assert.equal(clustered.checksPerHour, 10 / 24)
  assert.equal(clustered.defaultChecksPerHour, 2 / 24)
  h.config.CodeUpdate.Auto = false
  ;[value] = estimateGitRequests(h.config.CodeUpdate, [], 120)
  assert.equal(value.perHour, 0)
})

test('all估算先标记未知分支，使用已获取快照后按实际分支去重并计入发现接口', () => {
  const h = createHarness()
  subscribe(h, ['commits', 'releases'], { branch: ['all'] }, 1)
  subscribe(h, 'commits', { branch: ['all'] }, 2)
  subscribe(h, 'commits', { branch: ['main'] }, 3)
  const { estimateGitRequests } = h.load('@/utils/gitRequestEstimate')
  const [unknown] = estimateGitRequests(h.config.CodeUpdate, [], 2)
  assert.equal(unknown.allBranches, 1)
  assert.equal(unknown.unresolvedAllBranches, 1)
  assert.equal(unknown.perHour, 6)
  const [resolved] = estimateGitRequests(h.config.CodeUpdate, [], 2, [
    { provider: 'GitHub', repo: 'owner/repo', type: 'commits', branch: 'main' },
    { provider: 'github', repo: 'owner/repo', type: 'commits', branch: 'main' },
    { provider: 'GitHub', repo: 'owner/repo', type: 'commits', branch: 'dev' },
    { provider: 'GitHub', repo: 'owner/repo', type: 'releases' }
  ])
  assert.equal(resolved.repositories, 1)
  assert.equal(resolved.unresolvedAllBranches, 0)
  assert.equal(resolved.methods.commits, 2)
  assert.equal(resolved.perHour, 8)
})

function requestEstimateLogs (harness) {
  return harness.logs.filter(log => typeof log.args[0] === 'string' && log.args[0].includes('[DF:仓库请求估算]'))
}

function requestEstimateRow (report, label) {
  const line = report.replace(/\x1b\[[0-9;]*m/g, '').split('\n').find(line => line.trim().split(/\s+/)[0] === label)
  assert.ok(line, `缺少 ${label} 统计行`)
  return line.trim().split(/\s+/)
}

test('七段Cron仅在年份为通配符时兼容，定时任务与请求量估算使用相同的六段表达式', () => {
  const h = createHarness()
  const { normalizeCodeUpdateCron } = h.load('@/config/codeUpdateCron')
  const { cronRequestRates } = h.load('@/utils/gitRequestEstimate')
  const { GitRepoUpdate } = h.load('@/apps/CodeUpdate')
  for (const cron of ['0 */30 * * * *', '*/30 * * * *', '0 */30 * * * ? *', '  0  */30 * * * ? *  ']) {
    h.config.CodeUpdate.Cron = cron
    assert.equal(new GitRepoUpdate().task.cron, normalizeCodeUpdateCron(cron))
    assert.equal(cronRequestRates(cron).checksPerHour, 2)
  }
  assert.equal(normalizeCodeUpdateCron('0 */30 * * * ? *'), '0 */30 * * * ?')
  assert.equal(normalizeCodeUpdateCron('0 */30 * * * ? 2026'), '0 */30 * * * ? 2026')
  assert.throws(() => cronRequestRates('0 */30 * * * ? 2026'), /Invalid cron expression/)
})

test('无效七段Cron日志包含原始配置与格式提示，手动检查仍能推送', async () => {
  const h = createHarness({ config: { FirstAdd: true, Cron: '0 */30 * * * ? 2026' } })
  subscribe(h, 'issues')
  installRouter(h, { issues: [item(1)] })
  const replies = []
  assert.equal(await h.load('@CodeUpdate').CodeUpdate(true, { user_id: 999, reply: async message => { replies.push(message); return true } }), 1)
  assert.equal(h.deliveries.length, 1)
  const warning = requestEstimateLogs(h).find(log => log.name === 'warn')
  assert.ok(warning)
  assert.match(warning.args[0], /CodeUpdate\.Cron="0 \*\/30 \* \* \* \? 2026"/)
  assert.match(warning.args[0], /5.*6.*通配年份/)
})

test('请求量日志一次输出多行，处理关闭/空配置/无效Cron并避免重复刷屏', () => {
  const h = createHarness({ config: { Auto: false, Cron: 'bad cron' } })
  const { logGitRequestEstimate } = h.load('@/utils/gitRequestEstimate')
  const logger = Object.fromEntries(['info', 'warn'].map(name => [name, message => h.logs.push({ name, args: [message] })]))
  logGitRequestEstimate(h.config.CodeUpdate, [], logger)
  assert.equal(h.logs.length, 1)
  assert.equal(h.logs[0].name, 'info')
  assert.match(h.logs[0].args[0], /自动检查已关闭.*CodeUpdate\.Auto=false/)
  assert.match(h.logs[0].args[0], /当前没有需要监听的仓库/)
  assert.ok(h.logs[0].args[0].includes('\n'))
  const count = h.logs.length
  logGitRequestEstimate(h.config.CodeUpdate, [], logger)
  assert.equal(h.logs.length, count)
  logGitRequestEstimate(h.config.CodeUpdate, [], logger, { force: true })
  assert.equal(h.logs.length, count * 2)
  h.config.CodeUpdate.Auto = true
  logGitRequestEstimate(h.config.CodeUpdate, [], logger)
  assert.ok(h.logs.some(log => log.name === 'warn' && log.args[0].includes('无法计算请求量')))
  assert.equal(h.requests.length, 0)
})

test('统计日志开关关闭时跳过无效Cron和所有输出，强制不越过开关且重新开启恢复报告', () => {
  const h = createHarness({ config: { RequestEstimateLog: false, Cron: 'bad cron' } })
  subscribe(h, 'commits', { branch: ['main'] })
  const { logGitRequestEstimate } = h.load('@/utils/gitRequestEstimate')
  const logger = Object.fromEntries(['info', 'warn'].map(name => [name, message => h.logs.push({ name, args: [message] })]))
  let cronReads = 0
  Object.defineProperty(h.config.CodeUpdate, 'Cron', {
    configurable: true,
    get () {
      cronReads++
      throw new Error('关闭统计日志时不应读取或解析Cron')
    }
  })
  logGitRequestEstimate(h.config.CodeUpdate, [], logger)
  logGitRequestEstimate(h.config.CodeUpdate, [], logger, { force: true })
  assert.equal(h.logs.length, 0)
  assert.equal(cronReads, 0)
  h.config.CodeUpdate.RequestEstimateLog = true
  Object.defineProperty(h.config.CodeUpdate, 'Cron', { configurable: true, writable: true, value: '0 */30 * * * *' })
  logGitRequestEstimate(h.config.CodeUpdate, [], logger)
  assert.equal(h.logs.length, 1)
  assert.equal(h.logs[0].name, 'info')
  assert.deepEqual(requestEstimateRow(h.logs[0].args[0], 'GitHub'), ['GitHub', '1', '1', '0', '0', '0', '1', '0', '2'])
  h.config.CodeUpdate.RequestEstimateLog = false
  logGitRequestEstimate(h.config.CodeUpdate, [], logger)
  assert.equal(h.logs.length, 1)
  h.config.CodeUpdate.RequestEstimateLog = true
  logGitRequestEstimate(h.config.CodeUpdate, [], logger)
  assert.equal(h.logs.length, 2)
  assert.equal(h.requests.length, 0)
})

test('旧配置没有日志开关时仍输出，关闭自动检查仍展示每轮请求量和合计', () => {
  const h = createHarness({ config: { Auto: false, Cron: 'bad cron' } })
  delete h.config.CodeUpdate.RequestEstimateLog
  subscribe(h, ['commits', 'releases', 'pulls', 'issues'], { branch: ['main'] })
  h.config.CodeUpdate.List.push({ Group: [2], repos: [{ provider: 'Gitee', repo: 'owner/other', type: ['commits'], branch: ['main'] }] })
  const logger = Object.fromEntries(['info', 'warn'].map(name => [name, message => h.logs.push({ name, args: [message] })]))
  h.load('@/utils/gitRequestEstimate').logGitRequestEstimate(h.config.CodeUpdate, [], logger)
  assert.equal(h.logs.length, 1)
  const report = h.logs[0].args[0]
  assert.match(report, /自动检查已关闭.*CodeUpdate\.Auto=false/)
  assert.match(report, /预计自动访问[^\n]*0 次\/小时/)
  assert.deepEqual(requestEstimateRow(report, 'GitHub'), ['GitHub', '1', '1', '1', '1', '1', '4', '0', '0'])
  assert.deepEqual(requestEstimateRow(report, 'Gitee'), ['Gitee', '1', '1', '0', '0', '0', '1', '0', '0'])
  assert.deepEqual(requestEstimateRow(report, '合计'), ['合计', '2', '2', '1', '1', '1', '5', '0', '0'])
  assert.equal(h.requests.length, 0)
})

test('月度Cron的正数请求频率保留有效位，彩色多行报告仍只调用一次logger', () => {
  const h = createHarness({ config: { Cron: '0 0 12 1 * *' } })
  subscribe(h, 'commits', { branch: ['main'] })
  const logger = Object.fromEntries(['info', 'warn'].map(name => [name, message => h.logs.push({ name, args: [message] })]))
  for (const color of ['cyan', 'green', 'yellow']) logger[color] = value => `\x1b[36m${value}\x1b[0m`
  h.load('@/utils/gitRequestEstimate').logGitRequestEstimate(h.config.CodeUpdate, [], logger)
  assert.equal(h.logs.length, 1)
  const report = h.logs[0].args[0]
  assert.ok(report.includes('\x1b['))
  const row = requestEstimateRow(report, 'GitHub')
  assert.ok(Number(row.at(-1)) > 0 && Number(row.at(-1)) < 0.01)
  const plainReport = report.replace(/\x1b\[[0-9;]*m/g, '')
  const checksPerHour = plainReport.match(/([0-9.e+-]+) 轮\/小时/)
  const requestsPerHour = plainReport.match(/预计自动访问[^\n]*?([0-9.e+-]+) 次\/小时/)
  assert.ok(checksPerHour && requestsPerHour)
  assert.equal(checksPerHour[1], row.at(-1))
  assert.equal(requestsPerHour[1], row.at(-1))
  assert.equal(h.requests.length, 0)
})

test('完整更新扫描后输出all实际请求量，分支变化时重新输出且统计不增加请求', async () => {
  const h = createHarness()
  subscribe(h, ['commits', 'releases'], { branch: ['all'] })
  let names = ['main', 'dev']
  h.router = url => {
    if (url.pathname.endsWith('/branches')) return { data: names.map(name => ({ name })), link: '<https://example.com/last>; rel="last"' }
    if (url.pathname.endsWith('/releases')) return { data: [] }
    return { data: { sha: 'fixture-sha' } }
  }
  const { CodeUpdate } = h.load('@CodeUpdate')
  assert.equal(await CodeUpdate(true), 0)
  assert.equal(h.requests.length, 4)
  const platformLogs = () => requestEstimateLogs(h)
  assert.equal(platformLogs().length, 1)
  assert.deepEqual(requestEstimateRow(platformLogs()[0].args[0], 'GitHub'), ['GitHub', '1', '2', '1', '0', '0', '4', '0', '8'])
  assert.match(platformLogs()[0].args[0], /预计自动访问[^\n]*8 次\/小时/)
  assert.equal(await CodeUpdate(true), 0)
  assert.equal(platformLogs().length, 1)
  names.push('feature')
  assert.equal(await CodeUpdate(true), 0)
  assert.equal(platformLogs().length, 2)
  assert.deepEqual(requestEstimateRow(platformLogs().at(-1).args[0], 'GitHub'), ['GitHub', '1', '3', '1', '0', '0', '5', '0', '10'])
  assert.match(platformLogs().at(-1).args[0], /预计自动访问[^\n]*10 次\/小时/)
  assert.equal(h.requests.length, 13)
})

test('all仓库暂无分支时仍输出发现接口的用量，查询失败时标记分支未知', async () => {
  for (const failed of [false, true]) {
    const h = createHarness()
    subscribe(h, 'commits', { branch: ['all'] })
    h.router = () => failed ? { status: 500 } : { data: [] }
    assert.equal(await h.load('@CodeUpdate').CodeUpdate(true), false)
    assert.equal(h.requests.length, 1)
    const logs = requestEstimateLogs(h)
    assert.equal(logs.length, 1)
    const report = logs[0].args[0]
    assert.match(report, failed ? /预计自动访问[^\n]*至少 2 次\/小时/ : /预计自动访问[^\n]*2 次\/小时/)
    assert.deepEqual(requestEstimateRow(report, 'GitHub'), ['GitHub', '1', '0', '0', '0', '0', failed ? '≥1' : '1', '0', failed ? '≥2' : '2'])
    assert.equal(report.includes('分支数待远程检查'), failed)
  }
})

test('本地全部Git仓库扫描完成后才输出完整平台估算，重新扫描不会叠加仓库', async () => {
  const root = path.resolve(project, 'tests/virtual-git-root')
  let release
  const gate = new Promise(resolve => { release = resolve })
  const fileSystem = {
    access: async filename => {
      if (filename === path.join(root, '.git')) throw new Error('not a repo')
      if (filename === path.join(root, 'b', '.git')) await gate
    },
    readdir: async filename => filename === root ? ['a', 'b'].map(name => ({ name, isDirectory: () => true })) : []
  }
  const h = createHarness({ fileSystem, exec: async (command, cwd) => {
    if (command.includes('rev-parse')) return 'main'
    if (command.includes('config')) return 'origin'
    return cwd.endsWith(`${path.sep}a`) ? 'https://github.com/owner/a.git' : 'https://gitee.com/owner/b.git'
  } })
  h.config.CodeUpdate.List.push({ AutoPath: true, repos: [], Group: [1] })
  h.config.AutoPath = false // Trigger the full scan explicitly so the test can control completion.
  const git = h.load('../src/utils/GitRepo')
  h.logs.length = 0
  const scanning = git.loadLocalPlugins(root)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(git.Loading, true)
  assert.equal(h.logs.some(log => log.args[0].includes('[DF:仓库请求估算]')), false)
  release()
  await scanning
  assert.equal(git.Loading, false)
  assert.equal(git.PluginPath.length, 2)
  const completed = h.logs.findIndex(log => log.args[0].includes('本地Git仓库载入完成'))
  const firstEstimate = h.logs.findIndex(log => log.args[0].includes('[DF:仓库请求估算]'))
  assert.ok(completed >= 0 && firstEstimate > completed)
  assert.equal(requestEstimateLogs(h).length, 1)
  const report = requestEstimateLogs(h)[0].args[0]
  assert.deepEqual(requestEstimateRow(report, 'GitHub'), ['GitHub', '1', '1', '0', '0', '0', '1', '0', '2'])
  assert.deepEqual(requestEstimateRow(report, 'Gitee'), ['Gitee', '1', '1', '0', '0', '0', '1', '0', '2'])
  await git.loadLocalPlugins(root)
  assert.equal(git.PluginPath.length, 2)
  assert.equal(h.requests.length, 0)
})

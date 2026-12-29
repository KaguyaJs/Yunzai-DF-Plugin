import { timeAgo, Data } from '@/utils'
import config from '@/config'
import { ResPath } from '@/dir'
import fs from 'node:fs'
import path from 'node:path'
import { FacePoke } from '@/modules'
import { getCodeUpdateTranslateName, translateCodeUpdateTextInfo } from './translate'
import { markdown } from './markdown'
import { releaseAssets } from './release'
import { integerOption, safeActivityUrl } from './activity'
import { commitDiffOptions, displayCodeDiff } from './diff'
import { commitDiffStats } from './diffStats'
import {
  GitCommitDataType,
  GitReleaseDataType,
  ReleaseInfo,
  CommitInfo,
  CodeDiff
} from '@/types'

const COMMIT_TYPES = new Set([
  'pr', 'feat', 'fix', 'docs', 'style',
  'refactor', 'perf', 'test', 'build',
  'ci', 'chore', 'revert'
])
const EMOJI_MAP = Data.getJSON<Record<string, string>>('Emoji.json', 'json', false) || {}
const PROVIDER_ICON_MAP: Record<string, string> = config.CodeUpdate.repos
  .reduce((acc, item) => {
    if (item?.provider) acc[String(item.provider).toLowerCase()] = item.icon || ''
    return acc
  }, {} as Record<string, string>)
const ICON_DIR = path.resolve(`${ResPath}/CodeUpdate/icon`)
const ICON_FILES = fs.readdirSync(ICON_DIR)

/**
 * 格式化提交信息
 *
 * 将 Git 提交数据转换为统一的提交信息格式，包括作者信息、提交时间、
 * 文件变更统计等详细信息。
 *
 * @param data - Git 提交数据
 * @param source - 代码源标识（如 GitHub、Gitee 等）
 * @param repo - 仓库名称
 * @param branch - 分支名称（可选）
 * @returns 格式化后的提交信息对象
 *
 * @example
 * ```typescript
 * const commitInfo = await formatCommitInfo(
 *   gitData,
 *   'GitHub',
 *   'my-repo',
 *   'main'
 * )
 * ```
 */
export async function formatCommitInfo (
  data: GitCommitDataType[number],
  source: string,
  repo: string,
  branch?: string,
  diff?: CodeDiff
): Promise<CommitInfo> {
  const { author, committer, commit, stats, files, sha } = data
  const message = await formatMessageInfo(commit.message)
  const diffOptions = commitDiffOptions()
  const commitStats = commitDiffStats(data)
  const renderedDiff = diffOptions.showDiff && diff && !diff.unavailable ? displayCodeDiff(diff, diffOptions, commitStats.files) : undefined
  const fileCount = renderedDiff ? renderedDiff.fileCount ?? undefined : commitStats.files ?? files?.length

  const authorName = (commit.author?.name && `<span>${commit.author.name}</span>`) ?? ''
  const committerName = (commit.committer?.name && `<span>${commit.committer.name}</span>`) ?? ''
  const authorTime = (commit.author?.date && `<span>${timeAgo(commit.author.date)}</span>`) ?? ''
  const committerTime = (commit.committer?.date && `<span>${timeAgo(commit.committer.date)}</span>`) ?? ''

  const timeInfo =
    authorName === committerName
      ? `${authorName} 提交于 ${authorTime}`
      : `${authorName} 编写于 ${authorTime}，并由 ${committerName} 提交于 ${committerTime}`

  return {
    url: safeActivityUrl(data.html_url),
    bodyCollapsed: message.bodyCollapsed,
    diff: renderedDiff,
    avatar: {
      is: author?.avatar_url !== committer?.avatar_url,
      author: author?.avatar_url,
      committer: committer?.avatar_url,
    },
    name: {
      source,
      repo,
      branch,
      sha: sha.slice(0, 5).toUpperCase(),
      authorStart: commit.author?.name?.[0] ?? '?',
      committerStart: commit.committer?.name?.[0] ?? '?',
    },
    time_info: timeInfo,
    icon: await getIcon(source),
    text: message.text,
    translate: getTranslateInfo(message.translated),
    stats: commitStats.files !== undefined || (stats && (files || renderedDiff))
      ? { ...commitStats, files: fileCount }
      : false
  }
}

/**
 * 格式化提交信息
 * @param message 原始提交信息
 * @returns 处理完成后的提交信息
 */
export async function formatMessage (message?: string): Promise<string> {
  return (await formatMessageInfo(message)).text
}

async function formatMessageInfo (message?: string): Promise<{ text: string, translated: boolean, bodyCollapsed: boolean }> {
  if (!message) return { text: '<span class="head">无提交信息</span>', translated: false, bodyCollapsed: false }

  message = replaceEmojiCodes(message)

  const lines = message.split('\n')
  let translated = false

  if (config.CodeUpdate.badgeStyle) {
    const info = parseTitle(lines[0].trim())
    const title = await translateCodeUpdateTextInfo(info.subject)
    info.subject = title.text
    translated ||= title.translated
    lines[0] = commitTitle(info)
  } else {
    const title = await translateCodeUpdateTextInfo(lines[0])
    lines[0] = title.text
    translated ||= title.translated
  }

  const rawRest = lines.slice(1).join('\n')
  const rest = rawRest.trim()
  if (!rest) return { text: lines.join('<br>'), translated, bodyCollapsed: false }

  const excerpt = collapseBody(rawRest, config.CodeUpdate.Commit?.BodyLimit)
  const body = await translateCodeUpdateTextInfo(excerpt.text, { markdown: true })
  const renderBody = body.text
  translated ||= body.translated

  let tokens
  try {
    tokens = markdown.lexer(renderBody)
  } catch {
    return {
      text: [lines[0], ...body.text.split('\n')].join('<br>') + (excerpt.collapsed ? foldedBodyHint : ''),
      translated,
      bodyCollapsed: excerpt.collapsed
    }
  }

  const isMarkdown = tokens.some(token => token.type === 'paragraph'
    ? token.tokens?.some(inline => inline.type !== 'text')
    : token.type !== 'space')

  const text = isMarkdown
    ? `${lines[0]}<br>${markdown.parser(tokens)}`
    : [lines[0], ...body.text.split('\n')].join('<br>')

  return {
    text: text + (excerpt.collapsed ? foldedBodyHint : ''),
    translated,
    bodyCollapsed: excerpt.collapsed
  }
}

const foldedBodyHint = '<div class="body-folded-hint">正文已折叠，完整内容请查看原文</div>'

function collapseBody (body: string, configuredLimit: unknown) {
  const limit = integerOption(configuredLimit, 2000, 0, 10000)
  const characters = Array.from(body)
  return limit > 0 && characters.length > limit
    ? { text: characters.slice(0, limit).join(''), collapsed: true }
    : { text: body, collapsed: false }
}

/**
 * 将文本中的 emoji 字符替换为对应的 emoji
 * @param text 原始文本
 * @returns 处理后的文本
 */
function replaceEmojiCodes (text: string): string {
  for (const [code, emoji] of Object.entries(EMOJI_MAP)) {
    const reg = new RegExp(code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')
    text = text.replace(reg, emoji)
  }
  return text
}

interface ParsedTitle {
  type: string
  subject: string
  scope?: string
  emoji?: string
  prNum?: string
  isPr: boolean
}

function parseTitle (title: string): ParsedTitle {
  if (title.toLowerCase().startsWith('merge pull request')) {
    const prMatch = title.match(/#(\d+) from (\S+)/i)
    if (prMatch) {
      return {
        type: 'pr',
        subject: `合并 ${prMatch[2]}`,
        prNum: prMatch[1],
        isPr: true
      }
    }
  }

  const convRegex = /^(?:(\p{Emoji}))?\s*(\w+)(?:\(([^)]+)\))?:\s*(.+)$/iu
  const parts = title.match(convRegex)
  if (parts) {
    const [, emoji, type, scope, subject] = parts
    if (COMMIT_TYPES.has(type.toLowerCase())) {
      return {
        type: type.toLowerCase(),
        scope,
        subject,
        emoji,
        isPr: false
      }
    }
  }

  return {
    type: 'unknown',
    subject: title,
    isPr: false
  }
}

function commitTitle (info: ParsedTitle): string {
  let badge = ''
  let headContent = ''

  // === PR ===
  if (info.isPr) {
    const prNumHtml = info.prNum
      ? `<span class="pr-num">#${info.prNum}</span>`
      : ''

    badge = '<span class="commit-prefix prefix-pr">PR</span>'
    headContent = `<strong>${info.subject}</strong> ${prNumHtml}`
  } else if (info.type && info.type !== 'unknown') {
    const typeClass = `prefix-${info.type}`
    const emojiClass = info.emoji ? ' has-emoji' : ''
    const haveScope = info.scope ? ' haveScope' : ''

    badge = `<span class="commit-prefix ${typeClass}${emojiClass}${haveScope}">` +
      `${info.emoji || ''}${info.type}` +
      '</span>'

    if (info.scope) {
      badge += `<span class="scope commit-prefix">${info.scope}</span>`
    }

    headContent = info.subject
  } else {
    headContent = info.subject
  }

  return `${badge} <span class="head">${headContent}</span>`.trim()
}

/**
 * 格式化 GitHub Release 信息为统一的发布信息对象
 * @param data - GitHub Release 数据对象
 * @param source - 数据源标识符
 * @param repo - 仓库名称
 * @returns 格式化后的发布信息对象
 * @example
 * const releaseInfo = await formatReleaseInfo(githubReleaseData, 'GitHub', 'Yunzai-DF-Plugin')
 */
export async function formatReleaseInfo (
  data: GitReleaseDataType[number],
  source: string,
  repo: string
): Promise<ReleaseInfo> {
  const { tag_name: tagName, name, body, author, published_at: publishedAt, draft, prerelease } = data

  const authorName = author?.login || author?.name || '?'
  const date = draft ? data.updated_at || data.created_at : publishedAt || data.created_at
  const authorTime = date ? `<span>${timeAgo(date)}</span>` : '未知'
  const releaseName = await translateCodeUpdateTextInfo(name || tagName || '未命名发布')
  const excerpt = collapseBody(replaceEmojiCodes(body || ''), config.CodeUpdate.Release?.BodyLimit)
  const releaseBody = await translateCodeUpdateTextInfo(excerpt.text, { markdown: true })
  const releaseText = releaseBody.text ? markdown.parse(releaseBody.text, { async: false }) : ''
  const translated = releaseName.translated || releaseBody.translated

  return {
    release: true,
    url: safeActivityUrl(data.html_url),
    bodyCollapsed: excerpt.collapsed,
    draft: !!draft,
    prerelease: !!prerelease,
    assets: releaseAssets(data),
    avatar: { is: false, author: author?.avatar_url },
    icon: await getIcon(source),
    name: {
      source,
      repo,
      tag: tagName,
      authorStart: authorName[0] ?? '?'
    },
    time_info: `<span>${authorName}</span> ${draft ? data.updated_at ? '草稿更新于' : '草稿创建于' : '发布于'} ${authorTime}`,
    text: `<span class='head'>${releaseName.text}</span><br/>${releaseText}${excerpt.collapsed ? foldedBodyHint : ''}`,
    translate: getTranslateInfo(translated)
  }
}

function getTranslateInfo (translated: boolean): false | { label: string, title: string } {
  return translated
    ? {
        label: getCodeUpdateTranslateName(),
        title: '已在渲染前自动翻译'
      }
    : false
}

/**
 * 获取数据源对应的图标路径
 * @param source - 数据源名称，用于映射到对应的图标
 * @returns 返回图标的文件路径或 URL
 * @description
 * 该函数通过以下优先级获取图标：
 * 1. 首先尝试从本地图标目录中查找匹配的图标文件
 * 2. 如果传入的是绝对路径或 URL，直接返回
 * 3. 如果上述都不匹配，返回默认的"从雨"图标
 * @example
 * const iconPath = await getIcon('github');
 * // 返回本地图标路径或默认图标
 */
export async function getIcon (source: string): Promise<string> {
  const iconName = PROVIDER_ICON_MAP[String(source).toLowerCase()] || 'git'

  // find local file
  const found = ICON_FILES.find(file => path.parse(file).name.toLowerCase() === iconName.toLowerCase())
  if (found) {
    return path.join(ICON_DIR, found)
  }

  // absolute or url
  if (/^(https?:\/\/|file:\/\/\/|\/|\.\/|[a-zA-Z]:\\)/.test(iconName)) {
    return iconName
  }

  return FacePoke('从雨')
}

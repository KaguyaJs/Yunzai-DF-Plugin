import config from '@/config'
import GitApi from '@/modules/GitApi'
import { logger } from '@/utils'
import type { CodeDiff, Commit } from '@/types'
import type { RepoConfig, SubscriptionTarget } from '../utils/repo'
import { getRepoKey, getRepoRedisKey } from '../utils/repo'
import { resolveBranch } from '../utils/autoBranch'
import { activityOptions, safeActivityUrl } from '../utils/activity'
import { commitDiffOptions, normalizeCodeDiff } from '../utils/diff'
import { commitDiffStats } from '../utils/diffStats'
import { redisHeler } from '../utils/redis'
import { logUpdateError, ReportedGitError } from '../utils/log'

export interface PendingCommit {
  commit: Commit
  branch: string
  journalKey: string
  targets: string[]
  diff?: CodeDiff
}

export type CommitDiffCache = Map<string, Promise<CodeDiff>>

async function readCommitDiff (rule: RepoConfig, commit: Commit, options: ReturnType<typeof commitDiffOptions>): Promise<CodeDiff> {
  const url = safeActivityUrl(commit.html_url)
  const known = commitDiffStats(commit)
  try {
    const data = await GitApi.getCommitDiff(rule.provider, rule.repo, commit.sha, options.diffMaxFiles, known.files)
    if (data === false) throw new Error('暂时无法获取diff')
    const stats = {
      files: data.stats?.files ?? known.files,
      additions: data.stats?.additions ?? known.additions,
      deletions: data.stats?.deletions ?? known.deletions
    }
    const diff = normalizeCodeDiff(data, url, options, stats)
    if (!diff.files.length && (diff.fileCount !== 0 || (stats.additions ?? 0) + (stats.deletions ?? 0) > 0)) throw new Error('接口未提供文件diff')
    return diff
  } catch (error) {
    logUpdateError(`获取 ${rule.provider} ${rule.repo} commit ${commit.sha} diff 失败`, error, '请查看原文', 'warn')
    return { url, fileCount: known.files ?? null, hasMoreFiles: false, collapsed: true, files: [], unavailable: 'Diff暂不可用' }
  }
}

async function enrichCommitDiff (rule: RepoConfig, commit: Commit, cache: CommitDiffCache) {
  const options = commitDiffOptions()
  if (!options.showDiff) return
  const key = JSON.stringify([rule.provider.toLowerCase(), rule.repo, commit.sha])
  let pending = cache.get(key)
  if (!pending) {
    pending = readCommitDiff(rule, commit, options)
    cache.set(key, pending)
  }
  return pending
}

function commitPayload (commit: Commit) {
  if (typeof commit?.sha !== 'string' || !commit.sha || typeof commit.commit?.message !== 'string') {
    throw new Error('Commit 接口未返回有效提交内容，保留检查进度')
  }
  return commit
}

/** Capture every new commit before rendering; failed recipients retain the original payload. */
export async function fetchCommits (
  rule: RepoConfig,
  isAuto: boolean,
  targets: Map<string, SubscriptionTarget>,
  previousRules: RepoConfig[],
  diffCache: CommitDiffCache = new Map()
): Promise<PendingCommit[]> {
  const redisKey = getRepoRedisKey(rule)
  const journalKey = redisHeler.getCommitKey(redisKey)
  const repoKey = getRepoKey(rule)
  const recipients = Array.from(targets).filter(([, target]) => target.repos.has(repoKey)).map(([key]) => key)
  const existing = isAuto ? await redisHeler.getCommitJournal(journalKey) : null
  let journal = existing ? structuredClone(existing) : null
  if (journal) {
    for (const [sha, pending] of Object.entries(journal.pending)) {
      pending.targets = pending.targets.filter(target => recipients.includes(target))
      if (!pending.targets.length) delete journal.pending[sha]
    }
  }
  const rollback = journal ? structuredClone(journal) : null
  let scanned = false
  try {
    const branch = await resolveBranch(rule)
    const result = await GitApi.getRepositoryData(rule.provider, rule.repo, 'commits', branch)
    if (result === false) throw new ReportedGitError('无法获取分支最新提交，保留检查进度')
    const head = Array.isArray(result) ? result[0] : result
    if (!head || typeof head.sha !== 'string' || !head.sha) throw new Error('分支未返回有效提交标识，保留检查进度')
    if (!isAuto) return [{ commit: commitPayload(head), branch, journalKey, targets: recipients, diff: await enrichCommitDiff(rule, head, diffCache) }]

    const legacyKeys = Array.from(new Set([redisKey, ...previousRules.map(candidate =>
      redisHeler.getLegacyRedisKey(candidate.provider, 'commits', candidate.repo, candidate.branch))]))
    let sourceKey = redisKey
    if (!journal) {
      for (const key of legacyKeys) {
        const cursor = await redisHeler.getSha(key)
        if (!cursor) continue
        journal = { version: 1, cursor, branch, pending: {} }
        sourceKey = key
        break
      }
    }

    let commits: Commit[] = []
    if (!journal) {
      journal = { version: 1, cursor: head.sha, branch, pending: {} }
      if (config.CodeUpdate.FirstAdd) commits = [commitPayload(head)]
    } else if (journal.branch !== branch) {
      // Default-branch subscriptions keep their identity, while old retries keep their original branch label.
      logger.warn(`${rule.provider} ${rule.repo} 的默认分支由 ${journal.branch} 变为 ${branch}，从最新提交建立新基线`)
      commits = [commitPayload(head)]
    } else if (journal.cursor !== head.sha) {
      const options = activityOptions()
      const updates = await GitApi.getCommitUpdates(rule.provider, rule.repo, journal.cursor, head.sha, options)
      if (updates === false) throw new ReportedGitError('新增提交获取未完成，保留上次检查进度')
      if (updates.reset) logger.warn(`${rule.provider} ${rule.repo}:${branch} 的旧提交已不在当前历史中，从最新提交建立新基线，保留未完成投递`)
      commits = updates.commits.map(commit => commitPayload(commit.sha === head.sha ? head : commit))
      if (!commits.some(commit => commit.sha === head.sha)) throw new Error('新增提交列表缺少本轮 HEAD，保留检查进度')
    }

    // Upgrade partially delivered legacy SHA records without replaying successful recipients.
    const delivered = new Map<string, number>()
    if (!existing && commits.length) {
      for (const target of recipients) {
        for (const key of new Set([redisKey, sourceKey, ...legacyKeys])) {
          const sha = await redisHeler.getSha(redisHeler.getDeliveryKey(key, target))
          if (!sha) continue
          delivered.set(target, commits.findIndex(commit => commit.sha === sha))
          break
        }
      }
    }
    for (const [index, commit] of commits.entries()) {
      if (journal.pending[commit.sha]) continue
      const assigned = recipients.filter(target => index > (delivered.get(target) ?? -1))
      if (assigned.length) journal.pending[commit.sha] = { commit, branch, targets: assigned, diff: await enrichCommitDiff(rule, commit, diffCache) }
    }
    scanned = !existing || journal.cursor !== head.sha || journal.branch !== branch
    journal.cursor = head.sha
    journal.branch = branch
  } catch (error) {
    logUpdateError(`获取 ${rule.provider} ${rule.repo} commits 数据失败`, error, '请检查分支和接口数据')
    journal = rollback
  }
  if (!isAuto || !journal) return []
  if (scanned || (existing && JSON.stringify(journal) !== JSON.stringify(existing))) {
    // One SET commits the cursor and all outgoing payloads; an unsuccessful write prevents delivery.
    await redisHeler.saveCommitJournal(journalKey, journal)
  }
  if ((scanned || (existing && JSON.stringify(journal) !== JSON.stringify(existing))) && !Object.keys(journal.pending).length) {
    // Preserve the legacy baseline for existing installations and obsolete-key cleanup.
    await redisHeler.updatesSha(redisKey, journal.cursor)
  }
  return Object.values(journal.pending).map(pending => ({ ...pending, journalKey }))
}

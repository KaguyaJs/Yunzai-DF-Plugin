import type { Commit, DiffStats } from '@/types'

export function diffCount (value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

export function commitDiffStats (commit: Commit): DiffStats {
  return {
    files: diffCount(commit.stats?.files) ?? diffCount(commit.changed_files),
    additions: diffCount(commit.stats?.additions),
    deletions: diffCount(commit.stats?.deletions)
  }
}

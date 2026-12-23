import { logger } from '@/utils'

/** GitApi 已报告失败原因，调用方只需记录检查进度等补充信息。 */
export class ReportedGitError extends Error {}

/** 请求地址也可能出现在 node-fetch 的异常消息和堆栈中。 */
export function redactGitLog (text: string) {
  return text
    .replace(/https?:\/\/[^\s"'<>]+/gi, value => {
      try {
        const url = new URL(value)
        url.username = ''
        url.password = ''
        for (const key of new Set(url.searchParams.keys())) {
          if (/^(?:(?:access|private)[_-]?)?token$|^api[_-]?key$/i.test(key)) url.searchParams.set(key, 'REDACTED')
        }
        return url.href
      } catch {
        return '[URL]'
      }
    })
    .replace(/(\b(?:Bearer|Basic)\s+)\S+/gi, '$1REDACTED')
}

/** 仅传字符串给日志器，避免 TRSS 展开 Error 时重复打印 stack。 */
export function logUpdateDebug (context: string, error?: unknown) {
  const detail = error as { name?: string, message?: string, stack?: string } | null
  const description = detail?.stack || [detail?.name, detail?.message].filter(Boolean).join(': ') || error
  logger.debug(redactGitLog(description ? `${context}\n${description}` : context))
}

export function logUpdateError (context: string, error: unknown, hint: string, level: 'error' | 'warn' = 'error') {
  if (error instanceof ReportedGitError) {
    logUpdateDebug(`${context}：${error.message}`)
    return
  }
  const message = String((error as Error)?.message ?? error ?? '未知错误')
  const reason = redactGitLog(message.split(/[\r\n]/, 1)[0].replace(/https?:\/\/\S+/gi, '[URL]')).trim().slice(0, 100) || '未知错误'
  logger[level](`${context}：${reason}，${hint}`)
  logUpdateDebug(context, error)
}

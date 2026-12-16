import { Command } from 'commander'
import chalk from 'chalk'
import { SessionStoreError } from '../../auth/errors.js'
import type { UsageBlock } from '../../models.js'
import { tr } from '../../auth/locale.js'
import { InvalidParamError, SoMarkError } from '../../errors.js'
import { examples } from '../help.js'
import { makeClient } from '../runtime.js'

/** An authorization belongs to one project, but the balances it returns are the account's. */
function accountScopeNote(): string {
  return tr('以上是整个账户的余额，不区分项目', 'These balances cover the whole account, not a single project.')
}

function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value)
}

/** Why the dates cannot be sent, or nothing. */
function dateProblem(start?: string, end?: string): string | undefined {
  for (const value of [start, end]) {
    if (value && !isDate(value)) {
      return tr(`日期必须是存在的 YYYY-MM-DD：${value}`, `Dates must be real YYYY-MM-DD dates: ${value}`)
    }
  }
  if (start && end && start > end) {
    return tr('开始日期不能晚于结束日期', 'The start date cannot be after the end date.')
  }
  return undefined
}

function printProjects(block: UsageBlock): void {
  const start = block.range.startDate || tr('全部历史', 'all history')
  const end = block.range.endDate || tr('今天', 'today')
  console.log(`Usage: ${start} .. ${end}`)
  console.log(`Used Pages: ${block.totalPages.toLocaleString()}`)
  for (const project of block.projects) {
    const name = project.projectName || (project.projectId === null ? tr('已删除或未归属', 'Deleted or unassigned') : '')
    console.log(`${project.projectId ?? '—'}  ${name}  ${project.totalPages.toLocaleString()}`)
  }
  console.log(tr(
    '用量只统计解析成功的任务，日期按提交时间。日期和项目筛选不影响上面的剩余页数。',
    'Usage counts successful parses by submission time. Dates and project filters do not change the remaining pages above.',
  ))
}

export function registerUsageCommand(program: Command): void {
  program
    .command('usage')
    .description('Query remaining account pages and per-project usage')
    .option('--format <fmt>', 'Output format: text|json|table', 'table')
    .option('--project-id <id>', 'Limit usage to this project. Omit to list every project. Remaining pages stay account-wide')
    .option('--start-date <date>', 'Usage start date, YYYY-MM-DD. Omit to count all history')
    .option('--end-date <date>', 'Usage end date, YYYY-MM-DD. Omit to count through today')
    .addHelpText('after', examples(
      'somark usage --format table',
      'somark usage --project-id prj_60 --start-date 2026-11-11 --end-date 2026-12-10',
    ))
    .action(async (opts: Record<string, unknown>, cmd: Command) => {
      try {
        const projectId = String(opts.projectId ?? '').trim() || undefined
        const startDate = String(opts.startDate ?? '').trim() || undefined
        const endDate = String(opts.endDate ?? '').trim() || undefined
        const problem = dateProblem(startDate, endDate)
        if (problem) {
          console.error(chalk.red(`✗ ${problem}`))
          process.exitCode = 3
          return
        }
        const client = await makeClient(cmd)
        const usage = await client.usage.get({ projectId, startDate, endDate })
        if (opts.format === 'json') {
          console.log(JSON.stringify(usage.toJSON(), null, 2))
        } else if (opts.format === 'text') {
          console.log(`Paid Pages Remaining:  ${usage.remainingPaidPages.toLocaleString()}`)
          console.log(`Free Pages Today:      ${usage.remainingFreePagesToday.toLocaleString()}`)
          console.log(`Free Pages This Month: ${usage.remainingFreePagesThisMonth.toLocaleString()}`)
          if (usage.dailyFreeLimit !== null) console.log(`Daily Free Limit:      ${usage.dailyFreeLimit.toLocaleString()}`)
          if (usage.monthlyFreeLimit !== null) console.log(`Monthly Free Limit:    ${usage.monthlyFreeLimit.toLocaleString()}`)
          console.log(`Dashboard: ${usage.dashboardUrl}`)
          console.log(accountScopeNote())
        } else {
          const rows: Array<[string, string]> = [
            ['Paid Pages Remaining', usage.remainingPaidPages.toLocaleString()],
            ['Free Pages Today', usage.remainingFreePagesToday.toLocaleString()],
            ['Free Pages This Month', usage.remainingFreePagesThisMonth.toLocaleString()],
            ['Dashboard', String(usage.dashboardUrl)],
          ]
          // The value column grows with its longest value, so the dashboard link is never cut.
          const width = Math.max(20, ...rows.map(([, value]) => value.length))
          const rule = '─'.repeat(width + 1)
          console.log(`┌───────────────────────────┬${rule}┐`)
          console.log(`│ SoMark Usage              │ ${''.padEnd(width)}│`)
          console.log(`├───────────────────────────┼${rule}┤`)
          for (const [label, value] of rows) console.log(`│ ${label.padEnd(26)}│ ${value.padEnd(width)}│`)
          console.log(`└───────────────────────────┴${rule}┘`)
          console.log(accountScopeNote())
          if (usage.dailyFreeLimit !== null || usage.monthlyFreeLimit !== null) {
            console.log(`Daily Free Limit: ${usage.dailyFreeLimit?.toLocaleString() ?? '—'}    Monthly Free Limit: ${usage.monthlyFreeLimit?.toLocaleString() ?? '—'}`)
          }
        }
        if (opts.format !== 'json' && usage.usage) printProjects(usage.usage)
      } catch (err) {
        // The server's business code, so a caller can tell one failure from another.
        const code = err instanceof SoMarkError && err.code > 0 ? ` (code ${err.code})` : ''
        console.error(chalk.red(`✗ ${(err as Error).message}${code}`))
        process.exit(err instanceof SessionStoreError ? 1 : err instanceof InvalidParamError ? 3 : 2)
      }
    })
}

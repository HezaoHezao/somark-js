import { Command } from 'commander'
import chalk from 'chalk'
import { maskKey, sessionBlockedNotice, statusLines } from '../../auth/credential-choice.js'
import { tr } from '../../auth/locale.js'
import { clearConfig, getConfigValue, resolveConfig } from '../../config.js'
import { examples } from '../help.js'
import { gatherCredentials, globalOptions, type MachineCredentials } from '../runtime.js'
import { cliSessions } from '../sessions.js'

export function registerAuthCommands(program: Command): void {
  const auth = program.command('auth').description('Show or clear the saved login')

  auth
    .command('status')
    .description('Report which credential requests will use (exit code 1 when there is none)')
    .option('--output <format>', 'Output format: text|json', 'text')
    .addHelpText('after', examples('somark auth status', 'somark auth status --output json'))
    .action(showStatus)

  auth.command('logout').description('Revoke the session and clear saved credentials').action(logout)
  program.command('logout').description('Revoke the session and clear saved credentials').action(logout)
}

async function showStatus(opts: { output: string }, cmd: Command): Promise<void> {
  const output = opts.output.trim().toLowerCase()
  if (output !== 'text' && output !== 'json') {
    console.error(chalk.red('✗ Invalid --output. Use text or json'))
    process.exit(2)
  }
  const globals = globalOptions(cmd)
  const credentials = await gatherCredentials(globals)
  const loggedIn = credentials.use !== 'none'

  if (output === 'json') {
    console.log(JSON.stringify(statusPayload(credentials, globals.baseUrl)))
  } else {
    console.log(loggedIn ? 'Ready (auto)' : 'Not ready. Run: somark login')
    if (credentials.blockedBy && credentials.session) {
      console.log(sessionBlockedNotice(credentials.session, credentials.blockedBy))
    }
    for (const line of statusLines(credentials)) console.log(line)
  }
  process.exitCode = loggedIn ? 0 : 1
}

function statusPayload(credentials: MachineCredentials, baseUrl: string | undefined): Record<string, unknown> {
  const { use, session, key } = credentials
  return {
    logged_in: use !== 'none',
    method: 'auto',
    has_file_credential: Boolean(getConfigValue('api_key')),
    base_url: use === 'session' && session ? session.baseUrl : resolveConfig({ baseUrl }).baseUrl,
    credential: use,
    project_id: session?.projectId ?? null,
    project_name: session?.projectName ?? null,
    session_expires_at: session?.sessionExpiresAt ?? null,
    session_configured_at: session?.configuredAt ?? null,
    api_key_masked: key ? maskKey(key.value) : null,
    api_key_source: key?.source ?? null,
    api_key_configured_at: key?.at ?? null,
  }
}

async function logout(): Promise<void> {
  const { hadSession, revoked, removed } = await cliSessions().logout()
  if (hadSession && !revoked) {
    console.log(
      tr('服务端撤销未确认，请到工作台撤销', 'Server-side revocation was not confirmed. Revoke it in the workbench.'),
    )
  }
  if (!removed) {
    console.log(
      tr(
        '本机凭据库里的会话记录没能删除，CLI 之后不会再使用它',
        'The session could not be removed from the system credential store. The CLI will not use it again.',
      ),
    )
  }
  clearConfig('api_key', 'base_url')
  console.log(chalk.green(`✓ ${tr('已退出登录', 'Logged out')}`))
  if (process.env.SOMARK_API_KEY?.trim()) {
    console.log(
      tr(
        '环境变量 SOMARK_API_KEY 仍然生效，之后的请求会使用它',
        'The SOMARK_API_KEY environment variable is still set and will be used by later requests.',
      ),
    )
  }
}

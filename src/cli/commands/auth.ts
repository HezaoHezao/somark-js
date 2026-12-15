import { Command } from 'commander'
import chalk from 'chalk'
import { maskKey, statusLines } from '../../auth/credential-choice.js'
import { tr } from '../../auth/locale.js'
import {
  clearConfig,
  getConfigValue,
  hasOfficialCredentials,
  hasPrivateCredentials,
  resolveConfig,
  saveConfig,
} from '../../config.js'
import { examples } from '../help.js'
import { gatherCredentials, globalOptions } from '../runtime.js'
import { cliSessions } from '../sessions.js'

export function registerAuthCommands(program: Command): void {
  const auth = program.command('auth').description('Show or clear the saved login')

  auth
    .command('status')
    .description('Report readiness for the active_mode (oxr always ready)')
    .option('--output <format>', 'Output format: text|json', 'text')
    .addHelpText('after', examples('somark auth status', 'somark auth status --output json'))
    .action(showStatus)

  auth.command('logout').description('Clear saved credentials and reset active_mode to auto').action(logout)
  program.command('logout').description('Clear saved credentials and reset active_mode to auto').action(logout)
}

/** Readiness of the active tier. The free tier is always ready. */
async function showStatus(opts: { output: string }, cmd: Command): Promise<void> {
  const cfg = resolveConfig()
  const mode = cfg.activeMode || 'auto'
  const sessions = cliSessions()

  let loggedIn: boolean
  if (mode === 'oxr') loggedIn = true
  else if (mode === 'private') loggedIn = hasPrivateCredentials()
  // A browser login needs no API key, so a block for a missing key does not apply to it.
  else loggedIn = (await sessions.load()) !== undefined || (hasOfficialCredentials() && !cfg.requestBlocked)

  const credentials = mode === 'auto' ? await gatherCredentials(globalOptions(cmd), sessions) : undefined
  const session = credentials?.session
  const key = credentials?.key
  const payload = {
    logged_in: loggedIn,
    method: mode,
    active_mode: mode,
    profile: 'default',
    has_file_credential: Boolean(getConfigValue('api_key')),
    base_url: cfg.baseUrl || session?.baseUrl || cfg.baseUrl,
    credential: credentials ? credentials.use : mode,
    project_id: session?.projectId ?? null,
    project_name: session?.projectName ?? null,
    session_expires_at: session?.sessionExpiresAt ?? null,
    session_configured_at: session?.configuredAt ?? null,
    api_key_masked: key ? maskKey(key.value) : null,
    api_key_source: key ? key.source : null,
    api_key_configured_at: key ? key.at ?? null : null,
  }

  const output = opts.output.trim().toLowerCase()
  if (output !== 'text' && output !== 'json') {
    console.error(chalk.red('✗ Invalid --output. Use text or json'))
    process.exit(2)
  }
  if (output === 'json') {
    console.log(JSON.stringify(payload))
  } else if (loggedIn) {
    console.log(`active_mode=${mode}`)
    console.log(`Ready (${mode})`)
    if (credentials) for (const line of statusLines(credentials)) console.log(line)
  } else {
    console.log(`active_mode=${mode}`)
    console.log('Not ready for current mode')
  }
  process.exitCode = loggedIn ? 0 : 1
}

/** Revoke the session, clear the saved credentials and go back to the auto tier. */
async function logout(): Promise<void> {
  await endSavedSession()
  // The Python CLI's own session pointers stay: its session is not this CLI's to end.
  clearConfig('api_key', 'base_url', 'private_api_key', 'private_base_url', 'active_mode')
  saveConfig({ active_mode: 'auto' })
  console.log(chalk.green('✓ Logged out; active_mode reset to auto'))
}

/** Revoke this machine's saved session on the server, then delete it here. Returns whether there was one. */
export async function endSavedSession(): Promise<boolean> {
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
  return hadSession
}

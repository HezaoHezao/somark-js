import { Command } from 'commander'
import chalk from 'chalk'
import { PendingAuthorization, startAuthorization, waitForApproval } from '../../auth/browser-auth.js'
import { loginNotice, sessionBlockedNotice } from '../../auth/credential-choice.js'
import { deviceLabel } from '../../auth/device.js'
import { tr } from '../../auth/locale.js'
import type { SessionManager } from '../../auth/session-manager.js'
import { nowSeconds } from '../../auth/session.js'
import {
  defaultSite,
  isOfficialApiUrl,
  normalizeSite,
  resolveAuthOrigin,
  SITE_API_BASE_URLS,
  SITE_ORIGINS,
  siteForUrl,
  type Site,
} from '../../auth/sites.js'
import { clearConfig, saveConfig } from '../../config.js'
import { examples } from '../help.js'
import { configuredApiKey, gatherCredentials, globalOptions } from '../runtime.js'
import { cliSessions } from '../sessions.js'

interface LoginOptions {
  region?: string
  open: boolean
  deviceLabel?: string
}

export function registerLoginCommand(program: Command): void {
  program
    .command('login')
    .description('Authorize this machine in the browser (or import an API key with --api-key)')
    .option('--region <site>', "Official site: cn or ai. Defaults to the site matching this machine's language")
    .option('--no-open', "Don't open the authorization page")
    .option('--device-label <name>', "Name shown in the authorization list. Defaults to this machine's name")
    .addHelpText('after', examples('somark login', 'somark login --region ai --no-open', 'somark login --api-key sk-...'))
    .action(async (opts: LoginOptions, cmd: Command) => {
      try {
        const { apiKey, baseUrl } = globalOptions(cmd)
        if (apiKey !== undefined) await importApiKey(apiKey, baseUrl ?? SITE_API_BASE_URLS[resolveSite(opts.region)])
        else await browserLogin(resolveSite(opts.region), opts)
      } catch (err) {
        console.error(chalk.red(`✗ ${(err as Error).message}`))
        process.exit(1)
      }
    })
}

/** An explicit --region wins. Otherwise the site follows the machine's language, and the output says how to switch. */
function resolveSite(region: string | undefined): Site {
  if (region?.trim()) {
    const site = normalizeSite(region)
    if (!site) throw new Error('Invalid region. Use --region cn or --region ai')
    return site
  }
  const site = defaultSite()
  if (!process.env.SOMARK_AUTH_ORIGIN) {
    const other: Site = site === 'cn' ? 'ai' : 'cn'
    const zh = { cn: '国内站', ai: '国外站' }
    const en = { cn: 'China site', ai: 'global site' }
    console.log(
      tr(
        `按本机语言选择${zh[site]}（${SITE_ORIGINS[site]}）。\n要使用${zh[other]}（${SITE_ORIGINS[other]}），请运行：somark login --region ${other}`,
        `Using the ${en[site]} (${SITE_ORIGINS[site]}), chosen from this machine's language.\n` +
          `To use the ${en[other]} (${SITE_ORIGINS[other]}) instead, run: somark login --region ${other}`,
      ),
    )
  }
  return site
}

async function importApiKey(value: string, baseUrl: string): Promise<void> {
  const key = value.trim()
  if (!key.startsWith('sk-')) throw new Error("Invalid API key format (should start with 'sk-')")
  const sessions = cliSessions()
  // Switching to an API key ends the browser login first, so the workbench does not list an unused authorization.
  const { hadSession, revoked } = await sessions.logout()
  if (hadSession) {
    console.log(
      revoked
        ? tr('已撤销本机的应用授权，之后使用 API Key', "Revoked this machine's application authorization. The API key is used from now on.")
        : tr(
            '本机的应用授权已删除，但服务端撤销未确认，请到工作台撤销',
            "Removed this machine's application authorization, but the server did not confirm the revocation. Revoke it in the workbench.",
          ),
    )
  }
  saveConfig({ api_key: key, base_url: baseUrl.replace(/\/+$/, '') })
  sessions.state.markKey('file', key, nowSeconds())
  console.log(chalk.green('✓ API key imported to ~/.somark/config.toml'))
  console.log(`base_url=${baseUrl.replace(/\/+$/, '')}`)
}

async function browserLogin(region: Site, opts: LoginOptions): Promise<void> {
  const sessions = cliSessions()
  const origin = resolveAuthOrigin(region)
  const site = siteForUrl(origin)
  await requireCredentialStore(sessions, site)

  const label = deviceLabel(opts.deviceLabel, sessions.state.read().deviceLabel)
  if (opts.deviceLabel && label) {
    sessions.state.update(state => {
      state.deviceLabel = label
    })
  }
  const pending = await startAuthorization({
    app: sessions.app,
    origin,
    deviceLabel: label,
    deviceId: sessions.state.deviceId(),
  })
  await showAuthorization(pending, opts.open)
  const draft = await waitForApproval(pending)

  // Dates any API key already here to before this login, so that the login counts as the newer configuration.
  const key = configuredApiKey(sessions)
  const { session, previousRevoked } = await sessions.complete(draft, site)
  // A local test address stays in the session and never becomes the configured API address.
  if (isOfficialApiUrl(session.baseUrl)) saveConfig({ base_url: session.baseUrl })
  else clearConfig('base_url')

  console.log(chalk.green(`✓ ${tr('已登录', 'Logged in')}`))
  console.log(tr(`站点：${site}`, `Site: ${site}`))
  console.log(tr(`账号：${session.accountLabel}`, `Account: ${session.accountLabel}`))
  console.log(
    tr(
      `项目：${session.projectName}（${session.projectId}）`,
      `Project: ${session.projectName} (${session.projectId})`,
    ),
  )
  if (key) console.log(loginNotice(sessions.app, session, key))
  const { blockedBy } = await gatherCredentials({}, sessions)
  if (blockedBy) console.log(sessionBlockedNotice(session, `SOMARK_BASE_URL=${blockedBy}`))
  if (!previousRevoked) {
    console.log(
      tr(
        '上一条应用授权未能在服务端撤销，请到工作台撤销',
        'The previous application authorization could not be revoked on the server. Revoke it in the workbench.',
      ),
    )
  }
}

async function requireCredentialStore(sessions: SessionManager, site: Site): Promise<void> {
  try {
    await sessions.requireStore(site)
  } catch {
    throw new Error(
      tr(
        '系统凭据库不可用，请使用 somark login --api-key',
        'The system credential store is unavailable. Use somark login --api-key instead.',
      ),
    )
  }
}

async function showAuthorization(pending: PendingAuthorization, openBrowser: boolean): Promise<void> {
  console.log(`verification_code=${pending.verificationCode}`)
  console.log(`verification_uri=${pending.verificationUri}`)
  console.log('waiting for browser approval')
  if (!openBrowser) return
  try {
    const { default: open } = await import('open')
    await open(pending.verificationUri)
  } catch {
    // The link above still works in any browser.
  }
}

import { Command } from 'commander'
import chalk from 'chalk'
import * as readline from 'readline'
import { PendingAuthorization, startAuthorization, waitForApproval } from '../../auth/browser-auth.js'
import { loginNotice } from '../../auth/credential-choice.js'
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
import { classifyDestination, CONFIG_FILE, getConfigValue, heldEnvNames, holdEnv, resolveConfig, writePair } from '../../config.js'
import { examples } from '../help.js'
import { configuredApiKey, globalOptions } from '../runtime.js'
import { endSavedSession } from './auth.js'
import { cliSessions } from '../sessions.js'

interface LoginOptions {
  url?: string
  region?: string
  open: boolean
  deviceLabel?: string
}

export function registerLoginCommand(program: Command): void {
  program
    .command('login')
    .description('Save SoMark credentials. Official login opens the browser and stores a project session')
    .option('--url <url>', 'Private base URL, or an official site URL to authorize there')
    .option('--region <site>', "Official site: cn or ai. Defaults to the site matching this machine's language")
    .option('--no-open', "Don't open the authorization page")
    .option('--device-label <name>', "Name shown in the authorization list. Defaults to this machine's name")
    .addHelpText('after', examples(
      'somark login',
      'somark login --region cn',
      'somark login --region ai',
      'somark login --api-key sk-...',
      'somark login --device-label "MacBook Pro"',
      'somark login --url https://private.example/api/v1',
    ))
    .action(async (opts: LoginOptions, cmd: Command) => {
      try {
        const { apiKey } = globalOptions(cmd)
        if (opts.url === undefined) {
          const site = resolveSite(opts.region)
          await resetIfSwitching(site)
          if (apiKey !== undefined) await importApiKey(apiKey, SITE_API_BASE_URLS[site])
          else await browserLogin(site, opts)
          return
        }
        await loginToUrl(opts.url, apiKey, opts)
      } catch (err) {
        console.error(chalk.red(`✗ ${(err as Error).message}`))
        process.exit(1)
      }
    })
}

/** --url: the free tier's address switches to it, an official one logs in there, any other is a private deployment. */
async function loginToUrl(url: string, apiKey: string | undefined, opts: LoginOptions): Promise<void> {
  let target = url.trim()
  if (!target.startsWith('http://') && !target.startsWith('https://')) {
    throw new Error('Invalid URL (must start with http:// or https://)')
  }
  const kind = classifyDestination(target)
  target = target.replace(/\/+$/, '')

  if (kind === 'oxr') {
    await resetSavedAuth()
    writePair(target)
    console.log(chalk.green('✓ Switched to oxr'))
    console.log('active_mode=oxr')
    warnEnvBaseUrl()
    return
  }
  if (kind === 'official') {
    const site: Site = isGlobalHost(target) ? 'ai' : 'cn'
    await resetIfSwitching(site)
    if (apiKey !== undefined) await importApiKey(apiKey, target)
    else await browserLogin(site, opts)
    return
  }

  const key = await readSecret(apiKey)
  await resetSavedAuth()
  writePair(target, key || undefined)
  const note = key ? 'URL + API key' : 'URL only（已清除 API key）'
  console.log(chalk.green(`✓ Private deployment saved (${note}) → ${CONFIG_FILE}`))
  console.log('active_mode=private')
  warnEnvBaseUrl()
}

/** Drop the login and freeze the current environment values. The next writePair supplies the new address. */
async function resetSavedAuth(): Promise<void> {
  await endSavedSession()
  holdEnv()
  writePair(undefined)
  const names = heldEnvNames()
  if (names.length === 0) return
  console.log(tr(
    `这些环境变量里原来的值已停用，修改或删除后才会重新生效：${names.join(', ')}`,
    `The previous values of these environment variables are now ignored. Change or unset them to use them again: ${names.join(', ')}`,
  ))
}

/** A switch onto another official site, or off the free tier / a private deployment, starts from an empty login. */
async function resetIfSwitching(targetSite: Site): Promise<void> {
  let mode = 'api'
  try {
    mode = resolveConfig().activeMode
  } catch {
    mode = 'api'
  }
  const session = await cliSessions().load()
  const saved = getConfigValue('base_url')
  const current = session?.site ?? (saved && isOfficialApiUrl(saved) ? siteForUrl(saved) : undefined)
  if (mode !== 'api' || (current !== undefined && current !== targetSite)) await resetSavedAuth()
}

/** The address in the environment wins over the config file: what was just written applies once it is gone. */
function warnEnvBaseUrl(): void {
  const envUrl = (process.env.SOMARK_BASE_URL || process.env.SOMARK_API_BASE_URL || '').trim()
  if (!envUrl) return
  console.log(
    tr(
      `环境变量 SOMARK_BASE_URL（${envUrl}）优先于配置文件，去掉它后上面的设置才会生效`,
      `SOMARK_BASE_URL (${envUrl}) is set in the environment and takes precedence over the config file.`,
    ),
  )
}

/** somark.ai and www.somark.ai are the global site; every other official host authorizes on the China site. */
function isGlobalHost(url: string): boolean {
  const host = new URL(url).hostname.toLowerCase()
  return host === 'somark.ai' || host === 'www.somark.ai'
}

/** The private key: --api-key, else a hidden prompt on a terminal, else one line from stdin. Empty means none. */
async function readSecret(value: string | undefined): Promise<string> {
  if (value !== undefined) return value.trim()
  if (process.stdin.isTTY) return (await promptHidden('Enter your API key (optional): ')).trim()
  return (await firstLine(process.stdin)).trim()
}

function promptHidden(question: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true })
  let muted = false
  // Echo the question, never the key.
  ;(rl as unknown as { _writeToOutput: (text: string) => void })._writeToOutput = text => {
    if (!muted) process.stdout.write(text)
  }
  return new Promise(resolve => {
    rl.question(question, answer => {
      rl.close()
      process.stdout.write('\n')
      resolve(answer)
    })
    muted = true
  })
}

function firstLine(input: NodeJS.ReadableStream): Promise<string> {
  const rl = readline.createInterface({ input, terminal: false })
  return new Promise(resolve => {
    let done = false
    const finish = (line: string): void => {
      if (done) return
      done = true
      rl.close()
      resolve(line)
    }
    rl.once('line', finish)
    rl.once('close', () => finish(''))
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
  if (await endSavedSession()) {
    console.log(
      tr('已撤销本机的应用授权，之后使用 API Key', "Revoked this machine's application authorization. The API key is used from now on."),
    )
  }
  // Delete, then write: the config file keeps one base_url and one api_key.
  writePair(baseUrl.replace(/\/+$/, ''), key)
  sessions.state.markKey('file', key, nowSeconds())
  console.log(chalk.green(`✓ API key imported to ${CONFIG_FILE}`))
  console.log(`base_url=${baseUrl.replace(/\/+$/, '')}`)
  console.log('active_mode=api')
  warnEnvBaseUrl()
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
  // Delete, then write: the login replaces the address and key in the config file. A local test address stays
  // in the session and never becomes the configured API address.
  writePair(isOfficialApiUrl(session.baseUrl) ? session.baseUrl : undefined)

  console.log(chalk.green(`✓ ${tr('已登录', 'Logged in')}`))
  console.log(tr(`站点：${site}`, `Site: ${site}`))
  console.log(tr(`账号：${session.accountLabel}`, `Account: ${session.accountLabel}`))
  console.log(
    tr(
      `项目：${session.projectName}（${session.projectId}）`,
      `Project: ${session.projectName} (${session.projectId})`,
    ),
  )
  // The key in the config file went with the switch; one in the environment stays.
  if (key?.source === 'env') console.log(loginNotice(sessions.app, session, key))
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

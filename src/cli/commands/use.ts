import { Command } from 'commander'
import chalk from 'chalk'
import { defaultSite, isOfficialApiUrl, siteForUrl } from '../../auth/sites.js'
import { getConfigValue, heldEnvNames, holdEnv, oxrBaseUrl, resolveConfig, VALID_ACTIVE_MODES, writePair } from '../../config.js'
import { tr } from '../../auth/locale.js'
import { examples } from '../help.js'
import { endSavedSession } from './auth.js'
import { cliSessions } from '../sessions.js'

function warnHeldEnv(): void {
  const names = heldEnvNames()
  if (names.length === 0) return
  console.log(tr(
    `这些环境变量里原来的值已停用，修改或删除后才会重新生效：${names.join(', ')}`,
    `The previous values of these environment variables are now ignored. Change or unset them to use them again: ${names.join(', ')}`,
  ))
}

/** Drop the login, the saved address and the saved key, and freeze the current environment values. */
async function resetSavedAuth(): Promise<void> {
  await endSavedSession()
  holdEnv()
  writePair(undefined)
}

export function registerUseCommand(program: Command): void {
  program
    .command('use [mode]')
    .description('Switch among api / oxr / private, or show the current tier. Switching drops the login, address and key')
    .addHelpText('after', examples('somark use api', 'somark use oxr', 'somark use private', 'somark use'))
    .action(async (requested: string | undefined) => {
      let cfg
      try {
        cfg = resolveConfig()
      } catch (err) {
        console.error(chalk.red(`✗ ${(err as Error).message}`))
        process.exit(1)
      }
      const current = cfg.activeMode
      if (requested === undefined) {
        console.log(`active_mode=${current}`)
        console.log(`base_url=${cfg.baseUrl || '(not set)'}`)
        return
      }

      let mode = requested.trim().toLowerCase()
      if (!(VALID_ACTIVE_MODES as readonly string[]).includes(mode)) {
        console.error(chalk.red(`✗ Unknown mode '${mode}'. Use: api | oxr | private`))
        process.exit(1)
      }
      if (mode === current) {
        const session = mode === 'api' ? await cliSessions().load() : undefined
        if (mode === 'api' && !session && !cfg.apiKey) {
          console.error(chalk.red('✗ Not logged in and no SoMark API key. Run: somark login'))
          process.exit(1)
        }
        console.log(chalk.green(`✓ Already using ${mode}`))
        console.log(`active_mode=${mode}`)
        return
      }

      const session = await cliSessions().load()
      const saved = getConfigValue('base_url')
      const site = session
        ? siteForUrl(session.baseUrl)
        : saved && isOfficialApiUrl(saved)
          ? siteForUrl(saved)
          : defaultSite()
      await resetSavedAuth()
      if (mode === 'oxr') {
        writePair(oxrBaseUrl(site))
        console.log(chalk.green(`✓ Switched to ${mode}`))
        console.log(`active_mode=${mode}`)
        warnHeldEnv()
        return
      }
      if (mode === 'private') {
        console.error(chalk.red('✗ Private deployment not configured. Run: somark login --url https://your-host/api/v1'))
        warnHeldEnv()
        process.exit(1)
      }
      console.error(chalk.red('✗ Switched to api. The previous login was cleared. Run: somark login'))
      warnHeldEnv()
      process.exit(1)
    })
}

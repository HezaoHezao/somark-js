import { Command } from 'commander'
import chalk from 'chalk'
import { getModeReadiness, hasOfficialCredentials, hasPrivateCredentials, saveConfig, VALID_ACTIVE_MODES } from '../../config.js'
import { examples } from '../help.js'
import { cliSessions } from '../sessions.js'

/** Whether the official tier can be used, and where it sends requests. A browser login and an API key both count. */
async function autoReady(): Promise<[boolean, string | undefined]> {
  const session = await cliSessions().load()
  if (session) return [true, session.baseUrl]
  return [hasOfficialCredentials(), undefined]
}

export function registerUseCommand(program: Command): void {
  program
    .command('use [mode]')
    .description('Switch active_mode among auto / oxr / private, or show readiness')
    .addHelpText('after', examples('somark use auto', 'somark use oxr', 'somark use private', 'somark use'))
    .action(async (requested: string | undefined) => {
      if (requested === undefined) {
        const snap = getModeReadiness()
        const [ready, sessionUrl] = await autoReady()
        console.log(`active_mode = ${snap.activeMode}`)
        console.log(`auto     ready=${title(ready)}  base_url=${sessionUrl ?? snap.auto.baseUrl}`)
        console.log(`oxr      ready=${title(snap.oxr.ready)}  base_url=${snap.oxr.baseUrl}`)
        console.log(`private  ready=${title(snap.private.ready)}  base_url=${snap.private.baseUrl || '(not set)'}`)
        return
      }

      let mode = requested.trim().toLowerCase()
      if (mode === 'api') mode = 'auto'
      if (!(VALID_ACTIVE_MODES as readonly string[]).includes(mode)) {
        console.error(chalk.red(`✗ Unknown mode '${mode}'. Use: auto | oxr | private`))
        process.exit(1)
      }
      if (mode === 'auto' && !(await autoReady())[0]) {
        console.error(chalk.red('✗ Not logged in and no SoMark API key. Run: somark login'))
        process.exit(1)
      }
      if (mode === 'private' && !hasPrivateCredentials()) {
        console.error(chalk.red('✗ Private deployment not configured. Run: somark login --url https://your-host/api/v1'))
        process.exit(1)
      }
      saveConfig({ active_mode: mode })
      console.log(chalk.green(`✓ Switched active_mode to ${mode}`))
      console.log(`active_mode=${mode}`)
    })
}

/** True / False, as the Python CLI prints them. */
function title(value: boolean): string {
  return value ? 'True' : 'False'
}

import { parseArgs } from 'node:util'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { serverFactory } from './server'
import { Session, liveBackend, sampleBackend } from './session'
import { environmentUrl } from './webApi'

const HELP = `Power Automate approvals, as an MCP server over stdio.

  --url <address>               The environment, such as https://yourorg.crm.dynamics.com
  --actions                     Also offer the tools that respond, reassign, cancel and remind
  --trust-client-prompts        Act without a confirmation in apps that cannot show one
  --client-id <id>              Your own app registration, for the actions (and Dataverse, if it may)
  --dataverse-client-id <id>    Your own app registration, for Dataverse
  --sample                      Made-up approvals, without signing in
  --help`

// stdout belongs to the protocol, so everything said here goes to stderr.
try {
  const { values } = parseArgs({
    options: {
      url: { type: 'string' }, actions: { type: 'boolean' }, 'trust-client-prompts': { type: 'boolean' },
      'client-id': { type: 'string' }, 'dataverse-client-id': { type: 'string' }, sample: { type: 'boolean' }, help: { type: 'boolean' },
    },
  })
  if (values.help) console.error(HELP)
  else {
    if (!values.sample && !values.url) throw new Error('Say which environment with --url, or use --sample for made-up approvals.')
    const actions = values.actions ?? false
    const backend = values.sample ? sampleBackend()
      : liveBackend(environmentUrl(values.url!), {
        clientId: clientId('client-id', values['client-id']),
        dataverseClientId: clientId('dataverse-client-id', values['dataverse-client-id']),
        shareSignIn: actions,
      })
    const session = new Session(backend, actions)
    const create = serverFactory(session, { actions, trustClientPrompts: values['trust-client-prompts'] ?? false })
    const handle = serveStdio(create, { onerror: (error) => console.error(error.message) })
    const close = () => {
      session.close()
      void handle.close()
    }
    process.stdin.once('end', close)
    process.once('SIGINT', close)
    process.once('SIGTERM', close)
  }
} catch (error) {
  console.error(`${error instanceof Error ? error.message : error}\n\n${HELP}`)
  process.exitCode = 1
}

function clientId(option: string, value = ''): string {
  if (value && !/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value)) throw new Error(`--${option} should be an application (client) ID.`)
  return value
}

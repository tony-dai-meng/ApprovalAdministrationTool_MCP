import { randomUUID } from 'node:crypto'
import { CLIENT_CAPABILITIES_META_KEY, type ClientCapabilities, type McpServer, type ServerContext, inputRequired } from '@modelcontextprotocol/server'

/**
 * Asking the person, not the assistant, before anything changes. The question goes to the client, which shows it and
 * calls the tool again with the answer. Each question is good for one answer, for exactly what it said.
 */

const KEEP_MS = 30 * 60_000

export type Answer = 'yes' | 'no' | ReturnType<typeof inputRequired>

export class Confirmations {
  private readonly asked = new Map<string, { question: string; expires: number }>()

  /** @param trustClient Go ahead without asking where the client cannot ask: it then has its own approval of tool calls. */
  constructor(private readonly trustClient: boolean) {}

  /** The person's answer to this question, or what to return from the tool to ask it. */
  ask(server: McpServer, context: ServerContext, question: string): Answer {
    if (!canAsk(server, context)) {
      if (this.trustClient) return 'yes'
      throw new Error('Nothing was changed. This AI app cannot show the user a confirmation, which actions need. The user can use another app, '
        + 'or start this server with --trust-client-prompts to rely on the app\'s own approval of tool calls.')
    }
    const now = Date.now()
    for (const [id, { expires }] of this.asked) if (expires < now) this.asked.delete(id)
    for (const [id, answer] of Object.entries(context.mcpReq.inputResponses ?? {})) {
      const asked = this.asked.get(id)
      this.asked.delete(id)
      if (!asked) continue
      const { action, content } = (answer ?? {}) as { action?: string; content?: { confirm?: unknown } }
      if (action !== 'accept' || content?.confirm !== true) return 'no'
      if (asked.question === question) return 'yes'
      // Something has changed since it was asked: ask again, about how it is now.
    }
    const id = randomUUID()
    this.asked.set(id, { question, expires: now + KEEP_MS })
    return inputRequired({
      inputRequests: {
        [id]: inputRequired.elicit({
          message: question,
          requestedSchema: { type: 'object', properties: { confirm: { type: 'boolean', title: 'Yes, do this', default: false } }, required: ['confirm'] },
        }),
      },
    })
  }
}

function canAsk(server: McpServer, context: ServerContext): boolean {
  const envelope = context.mcpReq.envelope as Record<string, unknown> | undefined // newer clients say so in every call
  const capabilities = (envelope?.[CLIENT_CAPABILITIES_META_KEY] as ClientCapabilities | undefined) ?? server.server.getClientCapabilities()
  const elicitation = capabilities?.elicitation
  return elicitation !== undefined && (elicitation.form !== undefined || elicitation.url === undefined) // {} means forms
}

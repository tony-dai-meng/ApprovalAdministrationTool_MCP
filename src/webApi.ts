import type { DataverseApi, Row } from './services/dataverse'
import type { Account } from './services/signIn'

/** Dataverse's Web API, called as the person signed in. */

const API = '/api/data/v9.2/'
const MAX_WAITS = 4

/** The environment's address, tidied. Only Dataverse's own domain is accepted, so a sign-in is never sent anywhere else. */
export function environmentUrl(text: string): string {
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new Error(`"${text}" is not a web address. It should look like https://yourorg.crm.dynamics.com`)
  }
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.dynamics.com') || url.port || url.username || url.password) {
    throw new Error(`"${url.origin}" is not a Dataverse environment. It should look like https://yourorg.crm.dynamics.com`)
  }
  return url.origin
}

/** The tenant an environment belongs to, which it names when called without a sign-in. */
export async function tenantOf(url: string): Promise<string> {
  let response: Response
  try {
    response = await fetch(`${url}${API}`, { signal: AbortSignal.timeout(30_000) })
  } catch {
    throw new Error(`Could not reach ${new URL(url).host}. Check the address and your network.`)
  }
  const tenant = /authorization_uri="?https:\/\/login\.microsoftonline\.com\/([\w.-]+)\//i.exec(response.headers.get('www-authenticate') ?? '')?.[1]
  if (!tenant) throw new Error(`${new URL(url).host} did not say which Microsoft tenant it belongs to. Check that the address is right.`)
  return tenant
}

/** The name a table has in the Web API. True of every table this server uses. */
const setOf = (table: string) => `${table}s`

export class WebApi implements DataverseApi {
  constructor(private readonly account: Account, private readonly url: string) {}

  async fetchXmlQuery(fetchXml: string) {
    const table = /<entity name="(\w+)"/.exec(fetchXml)![1]
    const reply = await this.json('GET', `${setOf(table)}?fetchXml=${encodeURIComponent(fetchXml)}`) as { value: Row[] } & Row
    return { ...reply, value: reply.value.map(withDots) }
  }

  async update(table: string, id: string, record: Row) {
    // If-Match: never create a row that has been deleted meanwhile.
    await this.call('PATCH', `${setOf(table)}(${id})`, record, { 'If-Match': '*' })
  }

  async create(table: string, record: Row) {
    const response = await this.call('POST', setOf(table), record)
    return { id: /\(([^)]+)\)$/.exec(response.headers.get('odata-entityid') ?? '')?.[1] ?? '' }
  }

  execute({ operationName, parameters = {} }: Parameters<DataverseApi['execute']>[0]) {
    const names = Object.keys(parameters)
    const query = names.map((name) => `@${name}=${encodeURIComponent(parameters[name])}`).join('&')
    return this.json('GET', `${operationName}(${names.map((name) => `${name}=@${name}`).join()})${query && `?${query}`}`)
  }

  async getEntityRelatedMetadata(table: string, path: 'Attributes', columns: string[]) {
    return await this.json('GET', `EntityDefinitions(LogicalName='${table}')/${path}?$select=${columns.join()}`) as { value: Row[] }
  }

  private async json(method: string, path: string): Promise<Row> {
    return (await this.call(method, path)).json() as Promise<Row>
  }

  private async call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
    for (let waits = 0; ; waits++) {
      const response = await this.account.call(this.url, method, API + path, body, {
        'OData-Version': '4.0', 'OData-MaxVersion': '4.0', Prefer: 'odata.include-annotations="*"', ...headers,
      })
      if (response.ok) return response
      if (response.status === 429 && waits < MAX_WAITS) { // too many calls: this one was not carried out
        const seconds = Math.min(30, Number(response.headers.get('retry-after')) || 2 ** waits)
        await new Promise((resolve) => setTimeout(resolve, seconds * 1000))
        continue
      }
      const reason = await response.json().then((reply: { error?: { message?: string } }) => reply.error?.message, () => undefined)
      throw new Error(`Dataverse refused it (${response.status}${response.statusText && ` ${response.statusText}`})${reason ? `: ${reason}` : '.'}`)
    }
  }
}

/** A linked table's columns come back as "alias.column", in some versions with the dot encoded. */
const withDots = (row: Row): Row =>
  Object.fromEntries(Object.entries(row).map(([key, value]) => [key.replace('_x002e_', '.'), value]))

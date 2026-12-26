import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fileLock, fileStore } from '../src/journalFile'
import { getEnvironment } from '../src/services/actions'
import type { Account } from '../src/services/signIn'
import { WebApi, environmentUrl, tenantOf } from '../src/webApi'

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

function api(...replies: Response[]) {
  const calls: { url: string; method: string; body: unknown; headers: Record<string, string> }[] = []
  const account = { call: async (resource: string, method: string, path: string, body: unknown, headers: Record<string, string>) => {
    calls.push({ url: decodeURIComponent(resource + path), method, body, headers })
    return replies.shift()!
  } } as unknown as Account
  return { calls, api: new WebApi(account, 'https://org.crm.dynamics.com') }
}
const root = 'https://org.crm.dynamics.com/api/data/v9.2/'

describe('the address', () => {
  it('is tidied', () => { expect(environmentUrl('https://Org.crm4.dynamics.com/main.aspx?x=1')).toBe('https://org.crm4.dynamics.com') })
  it.each(['http://org.crm.dynamics.com', 'https://dynamics.com.evil.example', 'https://evildynamics.com', 'https://a@org.crm.dynamics.com', 'org'])('refuses %s', (url) => {
    expect(() => environmentUrl(url)).toThrow('should look like')
  })
  it('says which tenant it is in', async () => {
    const reply = (header: string) => vi.stubGlobal('fetch', async () => new Response(null, { status: 401, headers: { 'www-authenticate': header } }))
    reply('Bearer authorization_uri=https://login.microsoftonline.com/1234-ab/oauth2/authorize, resource_id=https://org.crm.dynamics.com/')
    expect(await tenantOf('https://org.crm.dynamics.com')).toBe('1234-ab')
    reply('Bearer authorization_uri=https://login.evil.example/1234/oauth2/authorize')
    await expect(tenantOf('https://org.crm.dynamics.com')).rejects.toThrow('which Microsoft tenant')
  })
})

describe('the Dataverse Web API', () => {
  it('runs FetchXML, and reads linked columns however they are written', async () => {
    const { api: dataverse, calls } = api(Response.json({ value: [{ approval_x002e_title: 'x' }] }))
    expect((await dataverse.fetchXmlQuery('<fetch><entity name="msdyn_flow_approval" /></fetch>')).value).toEqual([{ 'approval.title': 'x' }])
    expect(calls[0].url).toBe(`${root}msdyn_flow_approvals?fetchXml=<fetch><entity name="msdyn_flow_approval" /></fetch>`)
    expect(calls[0].headers.Prefer).toContain('include-annotations')
  })
  it('updates only rows that exist', async () => {
    const { api: dataverse, calls } = api(new Response(null, { status: 204 }))
    await dataverse.update('msdyn_flow_approval', 'id1', { a: 1 })
    expect(calls[0]).toMatchObject({ method: 'PATCH', url: `${root}msdyn_flow_approvals(id1)`, body: { a: 1 }, headers: { 'If-Match': '*' } })
  })
  it('calls functions with their parameters', async () => {
    const { api: dataverse, calls } = api(Response.json({ Detail: { EnvironmentId: 'e', TenantId: 't' } }))
    expect(await getEnvironment(dataverse)).toEqual({ id: 'e', tenantId: 't' })
    expect(calls[0].url).toBe(`${root}RetrieveCurrentOrganization(AccessType=@AccessType)?@AccessType=Microsoft.Dynamics.CRM.EndpointAccessType'Default'`)
  })
  it('waits when there are too many calls, and explains a refusal', async () => {
    vi.useFakeTimers()
    const { api: dataverse, calls } = api(new Response(null, { status: 429, headers: { 'retry-after': '3' } }), Response.json({ error: { message: 'No privilege' } }, { status: 403 }))
    const failed = expect(dataverse.create('annotation', {})).rejects.toThrow('Dataverse refused it (403): No privilege')
    await vi.advanceTimersByTimeAsync(3000)
    await failed
    expect(calls).toHaveLength(2)
  })
})

describe('files', () => {
  const folder = mkdtempSync(join(tmpdir(), 'approvals-'))
  afterEach(() => rmSync(folder, { recursive: true, force: true }))

  it('keeps the journal, and never overwrites one it cannot read', async () => {
    const store = fileStore(join(folder, 'new'))
    expect(await store.getSettings()).toEqual({})
    await store.setSetting('journal.batches', [])
    expect(await fileStore(join(folder, 'new')).getSettings()).toEqual({ 'journal.batches': [] })
    writeFileSync(join(folder, 'new', 'journal.json'), '{"half')
    await expect(store.setSetting('journal.rows', [])).rejects.toThrow('cannot be read')
  })
  it('lets one action run at a time, and clears up after a server that is gone', () => {
    const lock = fileLock(folder)
    const release = lock()
    expect(() => lock()).toThrow('Another action is running')
    release()
    lock()()
    writeFileSync(join(folder, 'action.lock'), '999999999')
    lock()()
  })
})

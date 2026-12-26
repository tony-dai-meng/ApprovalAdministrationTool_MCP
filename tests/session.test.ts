import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Session, liveBackend } from '../src/session'

const URL_ = 'https://org.crm.dynamics.com'
let calls: { url: string; values: URLSearchParams; token?: string }[]
/** Whether Microsoft lets the app used for the actions read Dataverse. */
let sharingAllowed: boolean

beforeEach(() => {
  vi.useFakeTimers()
  calls = []
  sharingAllowed = true
  vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
    const values = options.body instanceof URLSearchParams ? options.body : new URLSearchParams()
    const token = (options.headers as Record<string, string> | undefined)?.Authorization
    calls.push({ url, values, token })
    if (url.endsWith('/devicecode')) return Response.json({ device_code: values.get('client_id'), user_code: 'ABCD', verification_uri: 'https://login.microsoft.com/device', interval: 1 })
    if (url.endsWith('/token')) {
      const forDataverse = values.get('scope')?.startsWith(URL_)
      if (values.get('grant_type') === 'refresh_token' && forDataverse && !sharingAllowed) return Response.json({ error: 'invalid_grant', error_description: 'AADSTS65002' }, { status: 400 })
      return Response.json({ access_token: `${values.get('client_id')} ${values.get('scope')?.split('/.default')[0] ?? 'first'}`, refresh_token: 'r', expires_in: 3600 })
    }
    if (!token) return new Response(null, { status: 401, headers: { 'www-authenticate': 'Bearer authorization_uri=https://login.microsoftonline.com/t/oauth2/authorize' } })
    return Response.json({ value: [] })
  })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

const session = (actions: boolean) => new Session(liveBackend(URL_, { clientId: 'acting', dataverseClientId: 'reading', shareSignIn: actions }), actions)
async function signIn(on: Session, service: 'dataverse' | 'approvals') {
  await on.signIn(service)
  await vi.advanceTimersByTimeAsync(1500)
}
const read = async (on: Session) => {
  await (await on.reading()).fetchXmlQuery('<fetch><entity name="role" /></fetch>')
  return calls.at(-1)!.token
}
const codes = () => calls.filter((call) => call.url.endsWith('/devicecode')).length

describe('how many sign-ins it takes', () => {
  it('is one for everything, where Microsoft allows it', async () => {
    const on = session(true)
    await expect(on.reading()).rejects.toThrow('Call sign_in with service "approvals"')
    await signIn(on, 'approvals')
    expect(await read(on)).toBe(`Bearer acting ${URL_}`)
    await on.need('approvals')
    await on.need('mail')
    expect(codes()).toBe(1)
  })
  it('is a second one for Dataverse, where Microsoft does not', async () => {
    sharingAllowed = false
    const on = session(true)
    await signIn(on, 'approvals')
    await expect(on.reading()).rejects.toThrow(/one more is needed.*service "dataverse"/)
    await signIn(on, 'dataverse')
    expect(await read(on)).toBe('Bearer reading first')
    await on.need('approvals')
    expect(codes()).toBe(2)
  })
  it('is only the Dataverse one, to read', async () => {
    const on = session(false)
    await expect(on.reading()).rejects.toThrow('service "dataverse"')
    await signIn(on, 'dataverse')
    expect(await read(on)).toBe('Bearer reading first')
    expect(calls.some((call) => call.values.get('client_id') === 'acting')).toBe(false)
  })
})

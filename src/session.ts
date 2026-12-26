import { homedir } from 'node:os'
import { join } from 'node:path'
import { FakeAccount, memoryStore } from './dev/fakeAccount'
import { sampleDataverse } from './dev/sampleData'
import { type Lock, fileLock, fileStore } from './journalFile'
import { type ActingContext, type Person, findUser, getAdmin, getEnvironment } from './services/actions'
import { type DataverseApi, messageOf } from './services/dataverse'
import { Journal, type JournalStore } from './services/journal'
import { teamsApprovals } from './services/microsoft'
import { type Account, APPROVALS, DATAVERSE_CLIENT, GRAPH, MicrosoftAccount, type SignInCode, SignInError } from './services/signIn'
import { WebApi, tenantOf } from './webApi'

export type Service = 'dataverse' | 'approvals' | 'mail'

/** Where the approvals are, and how to sign in to it. */
export interface Backend {
  url: string
  api: DataverseApi
  /** The account for Dataverse. */
  dataverse(): Promise<Account>
  /** The account for the Teams Approvals API and Microsoft Graph. */
  microsoft(): Promise<Account>
  store: JournalStore
  lock: Lock
}

/**
 * @param shareSignIn Use the sign-in for the actions for Dataverse too, so there is only one. Microsoft decides whether
 * that app may: if not, Dataverse gets its own sign-in.
 */
export function liveBackend(url: string, { clientId = '', dataverseClientId = '', shareSignIn = false } = {}): Backend {
  const accounts = new Map<string, Promise<Account>>()
  const account = (client: string) => {
    let found = accounts.get(client)
    if (!found) {
      found = tenantOf(url).then((tenant) => new MicrosoftAccount(tenant, client))
      accounts.set(client, found)
      found.catch(() => accounts.delete(client)) // not kept, so that it can be tried again
    }
    return found
  }
  const microsoft = () => account(clientId)
  const dataverse = async () => {
    const own = await account(dataverseClientId || DATAVERSE_CLIENT)
    if (!shareSignIn || await own.canCall(url)) return own
    const shared = await microsoft()
    return await shared.canCall(url) ? shared : own
  }
  const calls: Account = {
    user: null,
    canCall: async (resource) => (await dataverse()).canCall(resource),
    signIn: async (resource) => (await dataverse()).signIn(resource),
    call: async (...call) => (await dataverse()).call(...call),
  }
  // In the home folder: %APPDATA% can be a private copy for each app that starts this server.
  const folder = join(homedir(), '.pa-approval-admin-mcp')
  return { url, api: new WebApi(calls, url), dataverse, microsoft, store: fileStore(folder), lock: fileLock(folder) }
}

/** Made-up approvals, already signed in. Nothing leaves this computer. */
export function sampleBackend(dataverse = sampleDataverse(), account: Account = new FakeAccount(dataverse)): Backend {
  let busy = false
  return {
    url: 'https://sample.example.com',
    api: dataverse,
    dataverse: async () => account,
    microsoft: async () => account,
    store: memoryStore(),
    lock: () => {
      if (busy) throw new Error('Another action is running. Try again when it has finished.')
      busy = true
      return () => { busy = false }
    },
  }
}

interface Pending { code: SignInCode; finished: boolean }

/** Who is signed in to what, for as long as the server runs. */
export class Session {
  readonly journal: Journal
  private readonly pending = new Map<Service, Pending>()
  private readonly problems = new Map<Service, string>()

  /** @param actions Whether the actions are on: their sign-in is then asked for first, as it may do for everything. */
  constructor(readonly backend: Backend, private readonly actions = false) {
    this.journal = new Journal(backend.store, backend.url)
  }

  private resource(service: Service): string {
    return service === 'dataverse' ? this.backend.url : service === 'mail' ? GRAPH : APPROVALS
  }

  private account(service: Service): Promise<Account> {
    return service === 'dataverse' ? this.backend.dataverse() : this.backend.microsoft()
  }

  /** Starts a sign-in, which carries on by itself; null if there is no need. Asked twice, it gives the same code. */
  async signIn(service: Service): Promise<{ code: string; url: string } | null> {
    const account = await this.account(service)
    if (await account.canCall(this.resource(service))) return null
    const known = this.pending.get(service)
    if (known && !known.finished) return known.code
    this.problems.delete(service)
    let code: SignInCode
    try {
      code = await account.signIn(this.resource(service))
    } catch (error) {
      throw new Error(explain(error, service))
    }
    const pending: Pending = { code, finished: false }
    this.pending.set(service, pending)
    code.done.catch((error) => { this.problems.set(service, explain(error, service)) }).finally(() => { pending.finished = true })
    return code
  }

  async state(service: Service): Promise<string> {
    const account = await this.account(service)
    if (await account.canCall(this.resource(service))) return `signed in${account.user ? ` as ${account.user.userName}` : ''}`
    const pending = this.pending.get(service)
    if (pending && !pending.finished) return `waiting for the code ${pending.code.code} to be entered at ${pending.code.url}`
    const problem = this.problems.get(service)
    return problem ? `not signed in. ${problem}` : 'not signed in'
  }

  /** Throws, saying what to do, unless signed in. */
  async need(service: Service): Promise<Account> {
    const account = await this.account(service)
    if (await account.canCall(this.resource(service))) return account
    let ask = service
    let why = ''
    if (service === 'dataverse' && this.actions) {
      if (!(await (await this.account('approvals')).canCall(APPROVALS))) ask = 'approvals'
      else why = 'Microsoft does not let the sign-in for the actions read Dataverse, so one more is needed. '
    }
    throw new Error(`${why}This needs a Microsoft sign-in for ${ask}: ${await this.state(ask)}. `
      + `Call sign_in with service "${ask}", give the user the code and the address, and try again once they have signed in.`)
  }

  async reading(): Promise<DataverseApi> {
    await this.need('dataverse')
    return this.backend.api
  }

  /** The signed-in user, who must be a System Administrator to act. */
  async administrator(): Promise<Person> {
    const admin = await getAdmin(await this.reading())
    if (!admin.isAdministrator) throw new Error(`${admin.name} is not a System Administrator in this environment, so can only read.`)
    return admin
  }

  async acting(service: 'approvals' | 'mail'): Promise<ActingContext> {
    await this.administrator()
    const account = await this.need(service)
    const { api } = this.backend
    const user = await findUser(api, account.user!)
    return {
      api, account, journal: this.journal, environmentId: (await getEnvironment(api)).id,
      teams: teamsApprovals(account, user), checkConnection: async () => {}, // one environment for as long as the server runs
    }
  }

  close() {
    for (const { code, finished } of this.pending.values()) if (!finished) code.cancel()
  }
}

function explain(error: unknown, service: Service): string {
  const option = service === 'dataverse' ? '--dataverse-client-id' : '--client-id'
  const hint = error instanceof SignInError && error.isAppProblem
    ? ` The tenant does not allow the app used to sign in. The user can start this server with ${option} and their own app registration's ID.` : ''
  return `Microsoft did not sign the user in: ${messageOf(error)}${hint}`
}

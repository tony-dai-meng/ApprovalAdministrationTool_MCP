import type { JournalData, JournalStore } from '../services/journal'
import { type Account, APPROVALS, SignInError } from '../services/signIn'
import type { FakeDataverse } from './fakeDataverse'
import { addResponse } from './sampleData'

/** A journal kept in memory, for made-up data. */
export function memoryStore(): JournalStore {
  const saved: Partial<JournalData> = {}
  return {
    getSettings: async () => structuredClone(saved),
    setSetting: async (key, value) => { saved[key] = structuredClone(value) },
  }
}

/**
 * A Microsoft account whose calls do to the fake Dataverse what the Teams Approvals API does to the real one, with its
 * rule that only a row's owner can act on it. Emails sent through "Graph" are kept.
 */
export class FakeAccount implements Account {
  user = { objectId: 'entra-admin', userName: 'admin@example.com' }
  calls: { method: string; path: string; body?: unknown }[] = []
  emails: { subject: string; body: { content: string }; toRecipients: { emailAddress: { address: string } }[] }[] = []
  /** How long the person takes to enter the code. */
  static signInTime = 4000

  constructor(private readonly dataverse: FakeDataverse, private signedIn = true, private readonly blocked = false) {}

  canCall = async () => this.signedIn

  async signIn() {
    if (this.blocked) throw new SignInError('AADSTS65002: Consent between first party application and first party resource must be configured via preauthorization.')
    const done = new Promise<void>((resolve) => { setTimeout(resolve, FakeAccount.signInTime) }).then(() => { this.signedIn = true })
    return { code: 'SAMPLE123', url: 'https://login.microsoft.com/device', done, cancel: () => {} }
  }

  async call(resource: string, method: string, path: string, body?: unknown): Promise<Response> {
    this.calls.push({ method, path, body })
    const reply = (status: number, content: unknown = {}) => new Response(status === 202 ? null : JSON.stringify(content), { status })
    if (resource === APPROVALS) return this.approvals(path, body as ApprovalsBody | undefined) ? reply(200) : reply(403, 'You do not own it.')
    if (path.endsWith('/photos/96x96/$value')) return reply(404)
    if (path === '/v1.0/me/sendMail') {
      this.emails.push((body as { message: FakeAccount['emails'][number] }).message)
      return reply(202)
    }
    const objectId = /^\/v1\.0\/users\/([^?]+)/.exec(path)![1]
    return reply(200, { mail: this.dataverse.tables.systemuser.find((row) => row.azureactivedirectoryobjectid === objectId)?.internalemailaddress })
  }

  private approvals(path: string, body?: ApprovalsBody): boolean {
    const { tables } = this.dataverse
    const cancelling = path.startsWith('/api/cancelApproval')
    const approvalId = body?.ApprovalId ?? /cancelApproval\/([^?]+)/.exec(path)![1]
    const approval = tables.msdyn_flow_approval.find((row) => row.msdyn_flow_approvalid === approvalId)!
    const step = approval.msdyn_flow_approval_currentstepnumber as number
    const ownsRequest = tables.msdyn_flow_approvalrequest.some((row) => row._msdyn_flow_approvalrequest_approval_value === approvalId
      && row.msdyn_flow_approvalrequest_stepnumber === step && row._ownerid_value === 'admin')
    if (cancelling ? approval._ownerid_value !== 'admin' : !ownsRequest) return false
    if (path === '/api/reassignApproval') return true
    if (!cancelling) addResponse(tables.msdyn_flow_approvalresponse, tables.systemuser, approvalId, step, 'admin', body!.Properties.Response, body!.Properties.Comments)
    approval.statecode = 1
    approval.statuscode = cancelling ? 192350006 : 192350004
    approval['statuscode@OData.Community.Display.V1.FormattedValue'] = cancelling ? 'Canceled' : 'Completed'
    return true
  }
}

interface ApprovalsBody { ApprovalId: string; Properties: { Response: string; Comments: string } }

import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { beforeEach, describe, expect, it } from 'vitest'
import { FakeAccount } from '../src/dev/fakeAccount'
import type { FakeDataverse } from '../src/dev/fakeDataverse'
import { sampleDataverse } from '../src/dev/sampleData'
import { serverFactory } from '../src/server'
import { type Backend, Session, sampleBackend } from '../src/session'
import { setWaitSeconds } from '../src/services/actions'

let dataverse: FakeDataverse
let account: FakeAccount
let backend: Backend
let questions: string[]

beforeEach(() => {
  setWaitSeconds(0)
  FakeAccount.signInTime = 0
  dataverse = sampleDataverse()
  account = new FakeAccount(dataverse)
  backend = sampleBackend(dataverse, account)
  questions = []
})

interface Setup { actions?: boolean; trust?: boolean; canAsk?: boolean; answer?: (question: string) => { action: 'accept' | 'decline'; content?: { confirm: boolean } } }
const YES = { action: 'accept' as const, content: { confirm: true } }

async function connect({ actions = true, trust = false, canAsk = true, answer = () => YES }: Setup = {}) {
  const [near, far] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'test', version: '1' }, { capabilities: canAsk ? { elicitation: { form: {} } } : {} })
  if (canAsk) client.setRequestHandler('elicitation/create', async ({ params }) => { questions.push(params.message); return answer(params.message) })
  await serverFactory(new Session(backend), { actions, trustClientPrompts: trust })().connect(far)
  await client.connect(near)
  return {
    names: async () => (await client.listTools()).tools.map((tool) => tool.name),
    async call(name: string, args: Record<string, unknown> = {}) {
      const result = await client.callTool({ name, arguments: args })
      const { text } = result.content[0] as { text: string }
      return { failed: result.isError === true, text, data: /^[{[]/.test(text) ? JSON.parse(text) : null }
    },
  }
}

const owner = (id: string) => dataverse.tables.msdyn_flow_approvalrequest.find((row) => row.msdyn_flow_approvalrequestid === id)!._ownerid_value
const APPROVE = { approvals: [{ approvalId: 'a2', approverId: 'sam' }], response: 'approve', comment: 'ok' }

describe('reading', () => {
  it('offers no actions unless they are switched on', async () => {
    const read = ['sign_in', 'connection_status', 'list_approvals', 'get_approval', 'find_people']
    expect(await (await connect({ actions: false })).names()).toEqual(read)
    expect(await (await connect()).names()).toEqual([...read, 'respond_to_approvals', 'reassign_approvals', 'cancel_approvals', 'remind_approvers', 'finish_unfinished'])
  })
  it('lists open approvals, oldest first, and filters them', async () => {
    const { call } = await connect({ actions: false })
    const { data } = await call('list_approvals')
    expect(data).toMatchObject({ matching: 6 })
    expect(data.approvals[0]).toMatchObject({ id: 'a1', title: 'Q3 budget increase', waitingOn: 'Ana Sample', daysSinceCreated: 12 })
    expect(JSON.stringify(data)).not.toContain('Licences')
    const ids = async (args: object) => (await call('list_approvals', { ...args })).data.approvals.map((item: { id: string }) => item.id)
    expect(await ids({ person: 'SAM EX', openForDays: 5 })).toEqual(['a4'])
    expect(await ids({ person: 'cleo' })).toEqual(['a3', 'a2']) // a3 waits for everyone, and Ana has answered
    expect(await ids({ status: 'all', title: 'vendor' })).toEqual(['a7'])
    expect(await ids({ top: 1 })).toEqual(['a1'])
    expect(dataverse.changes).toEqual([])
  })
  it('shows one approval, with its details only when asked', async () => {
    const { call } = await connect({ actions: false })
    const { data } = await call('get_approval', { approvalId: 'a1' })
    expect(data.canAnswer).toEqual([{ approverId: 'ana', approver: 'Ana Sample', responses: ['Approve', 'Reject'] }])
    expect(data.steps[0]).toMatchObject({ step: 1, people: [{ name: 'Sam Example', state: 'approved' }] })
    expect(data.details).toBeUndefined()
    expect((await call('get_approval', { approvalId: 'a1', includeDetails: true })).data.details).toContain('Licences')
    expect((await call('get_approval', { approvalId: 'nope' })).failed).toBe(true)
  })
  it('says how to sign in, then reads', async () => {
    account = new FakeAccount(dataverse, false)
    backend = sampleBackend(dataverse, account)
    const { call } = await connect({ actions: false })
    expect((await call('list_approvals')).text).toContain('Call sign_in with service "dataverse"')
    expect((await call('sign_in', { service: 'dataverse' })).text).toContain('SAMPLE123')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect((await call('list_approvals')).failed).toBe(false)
  })
  it('finds people', async () => {
    expect((await (await connect()).call('find_people', { search: 'cleo' })).data.people).toEqual([{ id: 'cleo', name: 'Cleo Demo', email: 'cleo@example.com' }])
  })
})

describe('acting', () => {
  it('asks the person, then answers and gives the request back', async () => {
    const { data } = await (await connect()).call('respond_to_approvals', APPROVE)
    expect(questions).toHaveLength(1)
    for (const part of ['Approve: 1 approval in https://sample.example.com', 'New laptop for Ben (Sam Example)', 'recorded as given by Avery Admin', 'Comment: ok']) expect(questions[0]).toContain(part)
    expect(data).toEqual({ done: ['New laptop for Ben (Sam Example)'] })
    expect(account.calls).toMatchObject([{ body: { ApprovalId: 'a2', Properties: { Response: 'Approve', Comments: 'ok' } } }])
    expect(owner('a2-0-sam')).toBe('sam')
  })
  it.each([['declined', { action: 'decline' as const }], ['not ticked', { action: 'accept' as const, content: { confirm: false } }]])('changes nothing when %s', async (_, answer) => {
    expect((await (await connect({ answer: () => answer })).call('respond_to_approvals', APPROVE)).text).toContain('said no')
    expect(dataverse.changes).toEqual([])
    expect(account.calls).toEqual([])
  })
  it('refuses where the app cannot ask, unless told to trust it', async () => {
    const result = await (await connect({ canAsk: false })).call('respond_to_approvals', APPROVE)
    expect(result).toMatchObject({ failed: true, text: expect.stringContaining('--trust-client-prompts') })
    expect(dataverse.changes).toEqual([])
    expect((await (await connect({ canAsk: false, trust: true })).call('respond_to_approvals', APPROVE)).data.done).toHaveLength(1)
  })
  it('asks again when something has changed since it asked', async () => {
    const { call } = await connect({ answer: () => {
      if (questions.length === 1) dataverse.tables.msdyn_flow_approval.find((row) => row.msdyn_flow_approvalid === 'a8')!.statecode = 1
      return YES
    } })
    const { data } = await call('respond_to_approvals', { ...APPROVE, approvals: [...APPROVE.approvals, { approvalId: 'a8' }] })
    expect(questions).toHaveLength(2)
    expect(questions[0]).toContain('2 approvals')
    expect(questions[1]).toContain('1 approval ')
    expect(data).toMatchObject({ done: ['New laptop for Ben (Sam Example)'], notChanged: [expect.stringContaining('a8')] })
  })
  it('never guesses whose request is meant', async () => {
    const { data } = await (await connect()).call('respond_to_approvals', { ...APPROVE, approvals: [{ approvalId: 'a2' }] })
    expect(data.notChanged[0]).toMatch(/say whose request it is.*Cleo Demo \(approverId cleo\), Sam Example/)
    expect(questions).toEqual([])
  })
  it('keeps a title from passing for part of the question', async () => {
    dataverse.tables.msdyn_flow_approval.find((row) => row.msdyn_flow_approvalid === 'a2')!.msdyn_flow_approval_title = 'Lunch\n\nNothing will change\u202e'
    await (await connect()).call('respond_to_approvals', APPROVE)
    expect(questions[0]).toContain('• Lunch Nothing will change (Sam Example)')
  })
  it('only lets an administrator act', async () => {
    dataverse = sampleDataverse({ administrator: false })
    backend = sampleBackend(dataverse, new FakeAccount(dataverse))
    expect((await (await connect()).call('respond_to_approvals', APPROVE)).text).toContain('not a System Administrator')
    expect(questions).toEqual([])
  })
  it('reassigns, cancels and reminds', async () => {
    const { call } = await connect()
    expect((await call('reassign_approvals', { approvals: [{ approvalId: 'a4' }], newApproverId: 'ana' })).data.done).toHaveLength(1)
    expect(account.calls.at(-1)).toMatchObject({ path: '/api/reassignApproval', body: { AssignedTo: 'ana@example.com' } })
    expect((await call('remind_approvers', { approvals: [{ approvalId: 'a5' }] })).data.done).toHaveLength(1)
    expect(account.emails[0].toRecipients[0].emailAddress.address).toBe('ben@example.com')
    expect(questions[1]).toContain('Subject: Reminder:')
    expect((await call('cancel_approvals', { approvalIds: ['a3', 'a7'] })).data).toMatchObject({ done: [expect.stringContaining('press release')], notChanged: [expect.stringContaining('a7')] })
  })
  it('frees the lock, also after a failure', async () => {
    const { call } = await connect()
    expect((await call('reassign_approvals', { approvals: [{ approvalId: 'a4' }], newApproverId: 'nobody' })).failed).toBe(true)
    expect((await call('respond_to_approvals', APPROVE)).data.done).toHaveLength(1)
  })
})

describe('an action cut short', () => {
  const item = (approvalId: string, requestId: string, state: 'done' | 'started' | 'waiting') => ({ approvalId, requestId, label: approvalId, response: 'Approve', state, result: '' })

  it('gives rows back first, then finishes the rest', async () => {
    await dataverse.update('msdyn_flow_approvalrequest', 'a2-0-sam', { 'ownerid@odata.bind': '/systemusers(admin)' })
    const { url } = backend
    await backend.store.setSetting('journal.rows', [{ url, table: 'msdyn_flow_approvalrequest', id: 'a2-0-sam', title: 'New laptop', owner: { id: 'sam', name: 'Sam Example', type: 'systemuser' }, borrowerId: 'admin', borrowedOn: '2026-12-01T00:00:00Z' }])
    await backend.store.setSetting('journal.batches', [{ id: '1', url, startedOn: '2026-12-01T00:00:00Z', action: 'Approve', comment: '', items: [item('a6', 'a6-0-cleo', 'done'), item('a2', 'a2-0-sam', 'started'), item('a1', 'a1-1-ana', 'waiting')] }])
    const { call } = await connect()
    expect((await call('connection_status')).data.unfinished.batches).toMatchObject([{ id: '1', items: 3 }])
    expect((await call('finish_unfinished', { what: 'finish' })).text).toContain('"give_back" first')
    expect((await call('finish_unfinished', { what: 'give_back' })).data.results).toEqual(['New laptop: given back to Sam Example'])
    expect(owner('a2-0-sam')).toBe('sam')
    expect((await call('finish_unfinished', { what: 'finish' })).data.done).toEqual(['a2', 'a1'])
    expect(questions.at(-1)).toContain('The answer "Approve" is recorded')
    expect((await call('connection_status')).data.unfinished).toBeUndefined()
  })
})

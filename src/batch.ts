import {
  type ActingContext, type Batch, type BatchItem, type PendingRequest, act, getOpenApprovals, getPendingRequests, precheck,
} from './services/actions'
import { type DataverseApi, messageOf } from './services/dataverse'
import { type ItemState, type SavedBatch, unfinished } from './services/journal'

type Wording = Pick<Batch, 'action' | 'newApprover'> & { items: { response?: string }[] }

/** The window title and the words for doing it ("Approving") and having done it ("approved"). */
export function words({ action, newApprover, items }: Wording): { title: string; doing: string; done: string } {
  if (action === 'Reassign') return { title: 'Reassign', doing: 'Reassigning', done: `reassigned to ${newApprover?.name}` }
  if (action === 'Cancel') return { title: 'Cancel approval', doing: 'Cancelling', done: 'cancelled' }
  if (action === 'Remind') return { title: 'Remind', doing: 'Reminding', done: 'reminded' }
  if (action === 'Respond' || items.some((item) => item.response !== action)) return { title: action === 'Respond' ? 'Action' : action, doing: 'Responding', done: 'answered' }
  return action === 'Approve' ? { title: 'Approve', doing: 'Approving', done: 'approved' } : { title: 'Reject', doing: 'Rejecting', done: 'rejected' }
}

export interface ItemResult { label: string; state: ItemState; result: string }

/** Checks every item and changes nothing: those that can be done, and why the others cannot. */
export async function checkBatch(on: ActingContext, batch: Batch, refused: string[] = []): Promise<{ ready: BatchItem[]; cannot: string[] }> {
  const ready: BatchItem[] = []
  const cannot = [...refused]
  for (const item of batch.items) {
    const problem = await precheck(on.api, batch, item, on.teams.user)
    if (problem) cannot.push(`${item.label}: ${problem}`)
    else ready.push(item)
  }
  return { ready, cannot }
}

export interface Watcher {
  progress?(done: number, total: number, text: string): Promise<void>
  /** Stops before the next item. What is left stays in the journal, to finish later. */
  signal?: AbortSignal
}

/**
 * Does the items one at a time (each is checked again first) and says what happened to each. The batch is in the journal
 * while it runs, so one cut short can be finished later.
 */
export async function executeBatch(on: ActingContext, batch: Batch, { progress, signal }: Watcher = {}): Promise<ItemResult[]> {
  const { doing } = words(batch)
  const { items } = batch
  const saved = toSaved(batch, items, on.journal.url)
  const mark = (index: number, state: ItemState, result = '') => {
    Object.assign(saved.items[index], { state, result })
    return on.journal.saveBatch(saved)
  }
  await on.journal.saveBatch(saved)
  for (const [index, item] of items.entries()) {
    if (signal?.aborted) return saved.items
    await progress?.(index, items.length, `${doing} ${index + 1} of ${items.length}: ${item.label}`)
    await mark(index, 'started')
    let result: [ItemState, string]
    try {
      result = ['done', await act(on, batch, item)]
    } catch (error) {
      result = ['failed', messageOf(error)]
    }
    await mark(index, ...result)
  }
  await on.journal.removeBatch(saved.id)
  return saved.items
}

function toSaved({ savedId, action, comment, newApprover, reminder }: Batch, items: BatchItem[], url: string): SavedBatch {
  return {
    id: savedId ?? `${Date.now()}-${Math.random()}`, url, startedOn: new Date().toISOString(), action, comment, newApprover, reminder,
    items: items.map(({ target, label, response }) => ({
      approvalId: target.approvalId, requestId: 'approver' in target ? target.id : '', label, response, state: 'waiting', result: '',
    })),
  }
}

// ---------------------------------------------------------------- a batch cut short

/** What a batch cut short had done, and what is left of it. */
export function unfinishedText(batch: SavedBatch): string {
  const { title, done } = words(batch)
  const rest = unfinished(batch).length
  const line = ({ label, state, result }: SavedBatch['items'][number]) => {
    if (state === 'done') return `✓ ${label}: ${done}`
    if (state === 'failed') return `✗ ${label}: failed (${result})`
    if (state === 'waiting') return `• ${label}: not started`
    return `? ${label}: under way when it stopped, so it may have ${batch.action === 'Remind' ? 'been sent and is not sent again' : 'gone through'}`
  }
  const { length } = batch.items
  return [
    `An action did not finish (the server may have been closed in the middle): ${title} on ${length} approval${length === 1 ? '' : 's'}, `
      + `started ${new Date(batch.startedOn).toLocaleString()}.`,
    [...batch.items.slice(0, 15).map(line), ...(length > 15 ? [`• and ${length - 15} more`] : [])].join('\n'),
    rest === 0 ? 'There is nothing left in it to try again.'
      : `${rest} can be tried again. Each is checked first, so one that went through after all is not done twice.`,
  ].join('\n\n')
}

/** What is left of a batch cut short, looked up afresh, and why the others cannot be done any more. */
export async function resume(api: DataverseApi, saved: SavedBatch): Promise<{ batch: Batch; refused: string[] }> {
  const rest = unfinished(saved)
  const ids = rest.map((item) => item.approvalId)
  const cancels = saved.action === 'Cancel'
  const targets = cancels ? await getOpenApprovals(api, ids) : await getPendingRequests(api, ids)
  const items: BatchItem[] = []
  const refused: string[] = []
  for (const item of rest) {
    const target = targets.find((found) => (cancels ? found.approvalId === item.approvalId : (found as PendingRequest).id === item.requestId))
    if (target) items.push({ target, label: item.label, response: item.response })
    else refused.push(`${item.label}: ${cancels ? 'it has already finished.' : 'it is no longer waiting on that approver (done, or answered or reassigned by someone else).'}`)
  }
  const { action, comment, newApprover, reminder } = saved
  return { batch: { savedId: saved.id, action, comment, newApprover, reminder, items }, refused }
}

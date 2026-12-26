// Starts the built server as an AI app would, on made-up data, and reads and approves something: npm run smoke
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'

for (const mode of ['legacy', 'auto']) {
  const client = new Client({ name: 'smoke', version: '1' }, { capabilities: { elicitation: { form: {} } }, versionNegotiation: { mode } })
  const questions = []
  client.setRequestHandler('elicitation/create', async ({ params }) => { questions.push(params.message); return { action: 'accept', content: { confirm: true } } })
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ['dist/index.js', '--sample', '--actions'] }))
  const call = async (name, args) => JSON.parse((await client.callTool({ name, arguments: args })).content[0].text)
  assert.equal((await client.listTools()).tools.length, 10)
  assert.equal((await call('list_approvals', {})).matching, 6)
  const { done } = await call('respond_to_approvals', { approvals: [{ approvalId: 'a2', approverId: 'sam' }], response: 'Approve' })
  assert.deepEqual(done, ['New laptop for Ben (Sam Example)'])
  assert.equal(questions.length, 1)
  assert.equal((await call('list_approvals', {})).matching, 5)
  console.log(`${mode}: fine, on protocol ${client.getNegotiatedProtocolVersion?.()}`)
  await client.close()
}

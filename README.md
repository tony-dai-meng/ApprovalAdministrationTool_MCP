# PA Approval Admin MCP server

Lets an AI assistant see every Power Automate approval in an environment and, if you switch it on, approve, reject,
reassign, cancel and chase them.

It uses the same code as the [XrmToolBox plugin](https://github.com/tony-dai-meng/ApprovalAdministrationTool) and its Power
Platform ToolBox version. It runs on your own computer: your AI app starts it, and it talks straight to Microsoft.

> **Early version.** It has been tested with made-up data only, not yet against a live environment. Read first, then try each
> action on an approval that does not matter.

## Setting it up

Needs Node.js 22 or later.

```powershell
git clone https://github.com/tony-dai-meng/ApprovalAdministrationTool_MCP.git
cd ApprovalAdministrationTool_MCP
npm install
npm run build
```

Then add it to your AI app, with your own folder and environment address. Leave out `--actions` to only read.

**Claude Code**

```powershell
claude mcp add approvals -- node C:\path\to\ApprovalAdministrationTool_MCP\dist\index.js --url https://yourorg.crm.dynamics.com --actions
```

**Claude Desktop** (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "approvals": {
      "command": "node",
      "args": ["C:\\path\\to\\ApprovalAdministrationTool_MCP\\dist\\index.js", "--url", "https://yourorg.crm.dynamics.com", "--actions"]
    }
  }
}
```

**VS Code** (`.vscode/mcp.json`): the same, with `"servers"` instead of `"mcpServers"`.

To look around first, use `--sample` instead of `--url`: made-up approvals, and no sign-in.

| Option | Meaning |
| --- | --- |
| `--url` | The environment. Only `https://*.dynamics.com` addresses are accepted |
| `--actions` | Also offers the tools that change something |
| `--trust-client-prompts` | Acts without its own confirmation in apps that cannot show one. See [Confirming](#confirming) |
| `--client-id` | Your own app registration, for the actions |
| `--dataverse-client-id` | Your own app registration, for Dataverse |
| `--sample` | Made-up approvals |

## What you can ask

- "Which approvals have been waiting on Sam for over a week?"
- "Who still has to approve the Q3 budget, and what did the others say?"
- "Remind everyone holding up a travel request."
- "Reassign Ana's open approvals to Ben."

| Tool | What it does |
| --- | --- |
| `sign_in`, `connection_status` | Signs you in, and shows where things stand |
| `list_approvals`, `get_approval`, `find_people` | Read only |
| `respond_to_approvals` | Approves, rejects or gives a custom response. **The answer is recorded as yours**, not the approver's |
| `reassign_approvals` | Gives a request to someone else. Switches on "allow reassignment" if it is off |
| `cancel_approvals` | Cancels approvals. Switches on "allow cancel" if it is off, and attaches your comment as a note |
| `remind_approvers` | Emails approvers from your mailbox. Changes nothing in Dataverse |
| `finish_unfinished` | Cleans up after an action that was cut short |

Actions need `--actions` and the System Administrator role, and take up to 25 approvals at a time.

## Confirming

Before anything changes, the server checks each approval and asks **you**, through your AI app, showing exactly what it will
do. If something changes before you answer, it asks again. The assistant cannot answer for you.

Not every app can show such a question. In those, actions are refused. `--trust-client-prompts` allows them anyway, and then
the only check is the app's own question before it runs a tool: do not set that to "always allow".

Approval titles, comments and details are written by other people, and could try to give the assistant instructions. The
server marks them as data, but be careful which other tools you let the assistant use at the same time.

## Signing in to Microsoft

The assistant gives you a code to enter on Microsoft's page. The sign-in is kept in memory only, so you sign in again each
time your AI app starts the server. Only enter a code you have just asked for.

With `--actions`, one sign-in is used for everything if Microsoft allows it. If it does not let the app used for the actions
read Dataverse, you are asked for a second one. To be sure of a single sign-in, use your own app registration with all the
permissions below as `--client-id`.

- To only read, it signs in as the public app Microsoft provides for Dataverse samples. For the actions it signs in as
  Microsoft's own Teams app and uses the Approvals service Teams uses. **That is not a documented, supported way in**, so Microsoft or your
  tenant can block it.
- If Entra ID refuses either app, use your own app registration. It needs "Allow public client flows" set to Yes, and:
  - `--dataverse-client-id`: Dataverse's `user_impersonation`
  - `--client-id`: the Approvals API's delegated permission, and Microsoft Graph's `Mail.Send` and `User.ReadBasic.All`.
    Add Dataverse's `user_impersonation` for a single sign-in
- If your organisation blocks signing in with a code (many do), this server will not work.
- Government and China clouds are not supported.

## If it is closed in the middle

Teams only lets a row's owner act on it, so for a moment the server assigns the request (or, to cancel, the approval) to you,
then gives it back. If the action fails, it undoes what it changed.

It writes down what it is doing first, in `.pa-approval-admin-mcp` in your home folder: titles, names, email addresses and
comments, as plain text, only until the action has finished. If it was closed halfway, `connection_status` says so, and
`finish_unfinished` gives back any row left with you and then does or forgets the rest. A reminder that may already have been
sent is not sent twice.

## Privacy

There is no telemetry. Your AI app, and the company behind its model, receives what the tools return: titles, names, dates,
statuses, responses and comments, the email addresses of people it looks up, and an approval's details if it asks for them.
The server itself only talks to:

- your environment, on `dynamics.com`
- `login.microsoftonline.com`, to sign you in
- `approvals.teams.microsoft.com`, to carry out the actions
- `graph.microsoft.com`, to send reminders

## Working on it

| Command | What it does |
| --- | --- |
| `npm test` | Runs the tests |
| `npm run build` | Checks the types and builds `dist/index.js` |
| `npm run smoke` | Starts the built server on made-up data, and reads and approves something |

## AI assistance

This server was written with the help of Claude (Anthropic).

## License

[MIT](LICENSE.txt)

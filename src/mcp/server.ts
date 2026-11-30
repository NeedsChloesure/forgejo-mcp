import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { ForgejoClient } from '../forgejo/client'
import { registerActionTools } from '../tools/actions'
import { registerIssueTools } from '../tools/issues'
import { registerMiscTools } from '../tools/misc'
import { registerPullTools } from '../tools/pulls'
import { registerRepoTools } from '../tools/repos'

export const SERVER_INFO = { name: 'forgejo-mcp', version: '0.1.0' } as const

const INSTRUCTIONS = `Forgejo proxy for the instance configured by the server operator.

Every call runs as the user behind the token your MCP client sends in the
Authorization header, limited by that token's scopes. Revoking the token in
Forgejo revokes this access immediately.

Conventions:
- Repository tools take \`owner\` and \`repo\`. Issue and pull request tools take
  \`index\` (the number shown in the UI).
- List tools return \`page\`, \`limit\`, \`total\` and \`next_page\`; pass next_page as
  \`page\` to continue. Default page size is 30.
- Responses are trimmed to the fields you need. Use forgejo_get_* tools for full
  objects.
- forgejo_api_request reaches any user-level endpoint under /api/v1/. The
  instance admin API (/api/v1/admin) is deliberately unreachable.
- There is no code-search endpoint in the Forgejo API: use forgejo_list_tree to
  find paths, then forgejo_get_file to read them.`

/**
 * Build a fresh MCP server per request. The transport is stateless, so no
 * state may live on the server between requests.
 */
export function buildServer(client: ForgejoClient): McpServer {
  const server = new McpServer(SERVER_INFO, { instructions: INSTRUCTIONS })
  registerMiscTools(server, client)
  registerRepoTools(server, client)
  registerIssueTools(server, client)
  registerPullTools(server, client)
  registerActionTools(server, client)
  return server
}

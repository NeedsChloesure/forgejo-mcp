import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { inspectConfig, resolveClient } from './forgejo/client'
import { registerGitRoutes, type GitEnv } from './git/proxy'
import { buildServer } from './mcp/server'

// The Durable Object must be exported from the Worker entrypoint.
export { CloneLink } from './links/durable'

const app = new Hono<{ Bindings: GitEnv }>()

app.use(
  '/mcp',
  cors({
    origin: '*',
    allowMethods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
    allowHeaders: [
      'Authorization',
      'Content-Type',
      'Mcp-Session-Id',
      'MCP-Protocol-Version',
      'Last-Event-ID',
      'X-Forgejo-Instance',
    ],
    exposeHeaders: ['Mcp-Session-Id', 'MCP-Protocol-Version'],
    maxAge: 86_400,
  }),
)

app.all('/mcp', async (c) => {
  const client = resolveClient(c.env, c.req.raw)
  const server = buildServer(client, {
    origin: new URL(c.req.url).origin,
    env: c.env,
  })
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  await server.connect(transport)
  try {
    return await transport.handleRequest(c.req.raw)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown error'
    return c.json(
      {
        jsonrpc: '2.0',
        error: { code: -32603, message: `Request failed: ${message}` },
        id: null,
      },
      500,
    )
  }
})

// Git smart HTTP through a minted clone link. Registered before the MCP routes
// so `/git/*` never depends on a bearer token or on the instance allowlist.
registerGitRoutes(app)

app.get('/health', (c) =>
  c.json({
    ok: true,
    service: 'forgejo-mcp',
    instance: c.env.FORGEJO_BASE_URL ?? null,
  }),
)

/**
 * Readiness: validates the deployment's configuration only. It never calls
 * Forgejo, so a monitor can tell a misconfigured Worker from a broken instance.
 */
app.get('/heal', (c) => {
  const report = inspectConfig(c.env)
  const status = !report.ready
    ? 'misconfigured'
    : report.allowed_hosts.invalid.length > 0
      ? 'degraded'
      : 'ready'
  return c.json(
    {
      ok: report.ready,
      service: 'forgejo-mcp',
      status,
      checks: {
        forgejo_base_url: report.instance,
        allowed_hosts: report.allowed_hosts,
      },
    },
    report.ready ? 200 : 503,
  )
})

app.get('/', (c) =>
  c.json({
    service: 'forgejo-mcp',
    description:
      'MCP proxy for the Forgejo REST API. API calls store no credentials: the client Authorization header is forwarded to Forgejo. A minted clone link keeps its token in a Durable Object until it expires.',
    endpoint: '/mcp',
    transport: 'streamable-http',
    session: 'stateless',
    clone_links: '/git/<link>/info/refs, /git/<link>/git-upload-pack, /git/<link>/git-receive-pack',
    auth: 'Authorization: Bearer <forgejo token>',
    health: '/health',
    readiness: '/heal',
    tools: 64,
  }),
)

app.notFound((c) =>
  c.json(
    { error: { code: 'not_found', message: 'No route for this path.' } },
    404,
  ),
)

app.onError((error, c) => {
  const message = error instanceof Error ? error.message : 'unknown error'
  return c.json({ error: { code: 'internal_error', message } }, 500)
})

export default app

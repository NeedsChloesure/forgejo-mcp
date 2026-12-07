import { afterAll, expect, test } from 'bun:test'
import app from '../src/index'

/* eslint-disable @typescript-eslint/no-explicit-any */

interface Recorded {
  method: string
  path: string
  authorization: string | null
  body: any
  query: Record<string, string>
}

const recorded: Recorded[] = []

const issue = (number: number) => ({
  number,
  title: `Issue ${number}`,
  state: 'open',
  body: 'body',
  user: { login: 'chloe', id: 1 },
  labels: [{ id: 1, name: 'bug', color: 'd73a4a' }],
  assignees: [],
  comments: 0,
  updated_at: '2026-11-29T00:00:00Z',
  html_url: `https://git.example/o/r/issues/${number}`,
})

const jobLog =
  Array.from(
    { length: 120 },
    (_, i) => `2026-12-04T03:52:15.${String(i).padStart(7, '0')}Z line ${i} of the job log`,
  ).join('\n') + '\n'

const mock = Bun.serve({
  port: 0,
  async fetch(request) {
    const url = new URL(request.url)
    const raw =
      request.method === 'GET' || request.method === 'HEAD'
        ? ''
        : await request.text()
    let body: any = null
    if (raw) {
      try {
        body = JSON.parse(raw)
      } catch {
        body = raw
      }
    }
    recorded.push({
      method: request.method,
      path: url.pathname,
      authorization: request.headers.get('authorization'),
      body,
      query: Object.fromEntries(url.searchParams),
    })

    const authed = request.headers.get('authorization') === 'Bearer good-token'
    const json = (
      value: unknown,
      status = 200,
      headers: Record<string, string> = {},
    ) =>
      new Response(JSON.stringify(value), {
        status,
        headers: { 'Content-Type': 'application/json', ...headers },
      })

    if (url.pathname === '/api/v1/version')
      return json({ version: '17.0.2+gitea-1.22.0' })

    if (url.pathname === '/api/v1/user' && request.method === 'GET')
      return authed
        ? json({
            login: 'chloe',
            id: 1,
            full_name: 'Chloe Oletto',
            email: 'chloe@example.org',
            html_url: 'https://git.example/chloe',
            is_admin: true,
          })
        : json(
            {
              // Forgejo quotes invalid credentials back; the proxy must scrub them.
              message: `token is required: ${request.headers.get('authorization')}`,
            },
            401,
          )

    if (url.pathname === '/api/v1/repos/o/r' && request.method === 'GET')
      return json({ full_name: 'o/r', default_branch: 'main' })

    if (url.pathname === '/api/v1/repos/o/r/issues' && request.method === 'GET') {
      const limited = url.searchParams.get('limit') === '2'
      return json(limited ? [issue(1), issue(2)] : [issue(1), issue(2), issue(3)], 200, {
        'X-Total-Count': '5',
      })
    }

    if (url.pathname === '/api/v1/repos/o/r/issues' && request.method === 'POST')
      return json({ number: 7, title: body?.title, state: 'open' }, 201)

    if (url.pathname === '/api/v1/repos/o/r/contents/README.md')
      return json({
        name: 'README.md',
        path: 'README.md',
        sha: 'abc123',
        size: 5,
        encoding: 'base64',
        content: btoa('hello'),
        html_url: 'https://git.example/o/r/src/branch/main/README.md',
      })

    if (
      request.method === 'POST' &&
      (url.pathname === '/api/v1/user/repos' ||
        url.pathname === '/api/v1/orgs/o/repos')
    )
      return json(
        {
          full_name: `chloe/${body?.name}`,
          private: body?.private ?? null,
        },
        201,
      )

    if (url.pathname === '/api/v1/admin/users') return json([{ login: 'admin' }])

    // Forgejo returns job and artifact lists as a bare array, not an envelope.
    if (
      url.pathname === '/api/v1/repos/o/r/actions/runs/9/jobs' &&
      request.method === 'GET'
    )
      return json([
        {
          id: 37,
          run_id: 9,
          attempt: 1,
          name: 'build',
          status: 'success',
          task_id: 27,
          html_url: 'https://git.example/o/r/actions/runs/9',
        },
      ])

    // Filtered output is streamed: no Content-Length, no range support.
    if (
      url.pathname === '/api/v1/repos/o/r/actions/jobs/37/logs' &&
      url.searchParams.get('q')
    ) {
      const bytes = new TextEncoder().encode(jobLog)
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(bytes)
          controller.close()
        },
      })
      return new Response(body, {
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      })
    }

    if (url.pathname === '/api/v1/repos/o/r/actions/jobs/37/logs') {
      const bytes = new TextEncoder().encode(jobLog)
      const range = request.headers.get('range')
      const match = range ? /^bytes=(\d+)-(\d+)$/.exec(range) : null
      if (match) {
        const start = Number(match[1])
        const end = Math.min(Number(match[2]), bytes.length - 1)
        return new Response(bytes.subarray(start, end + 1), {
          status: 206,
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'Accept-Ranges': 'bytes',
            'Content-Range': `bytes ${start}-${end}/${bytes.length}`,
          },
        })
      }
      return new Response(jobLog, {
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Length': String(bytes.length),
        },
      })
    }

    // An instance or signed link that ignores Range: always byte 0, full body.
    if (url.pathname === '/api/v1/repos/o/r/actions/jobs/39/logs')
      return new Response(jobLog, {
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Length': String(new TextEncoder().encode(jobLog).length),
        },
      })

    if (url.pathname === '/api/v1/repos/o/r/actions/jobs/38/logs')
      return json({ message: 'logs have expired' }, 404)

    return json({ message: `unexpected ${request.method} ${url.pathname}` }, 404)
  },
})

afterAll(() => {
  mock.stop(true)
})

const env = () => ({ FORGEJO_BASE_URL: mock.url.origin })

async function parse(response: Response): Promise<any> {
  const text = await response.text()
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    const line = text.split('\n').find((entry) => entry.startsWith('data:'))
    return line ? JSON.parse(line.slice(5).trim()) : null
  }
}

function headers(token: string | null = 'Bearer good-token') {
  const value: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    'MCP-Protocol-Version': '2025-11-25',
  }
  if (token) value.Authorization = token
  return value
}

async function rpc(
  name: string,
  args: Record<string, unknown>,
  token: string | null = 'Bearer good-token',
  bindings: Record<string, string> = env(),
  extraHeaders: Record<string, string> = {},
) {
  const response = await app.request(
    '/mcp',
    {
      method: 'POST',
      headers: { ...headers(token), ...extraHeaders },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    },
    bindings,
  )
  const payload = await parse(response)
  const result = payload?.result
  const text = result?.content?.[0]?.text
  return {
    status: response.status,
    isError: result?.isError === true,
    text: typeof text === 'string' ? text : '',
    payload,
  }
}

test('initialize handshake advertises the server', async () => {
  const response = await app.request(
    '/mcp',
    {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'bun', version: '1.0.0' },
        },
      }),
    },
    env(),
  )
  expect(response.status).toBe(200)
  const payload = await parse(response)
  expect(payload.result.serverInfo.name).toBe('forgejo-mcp')
  expect(typeof payload.result.protocolVersion).toBe('string')
})

test('tools/list works without a token or instance configuration', async () => {
  const response = await app.request(
    '/mcp',
    {
      method: 'POST',
      headers: headers(null),
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    },
    {},
  )
  expect(response.status).toBe(200)
  const payload = await parse(response)
  const names = payload.result.tools.map((tool: any) => tool.name)
  expect(names).toContain('forgejo_whoami')
  expect(names).toContain('forgejo_api_request')
  expect(names.length).toBeGreaterThanOrEqual(50)
})

test('whoami runs as the token user and forwards the header', async () => {
  const result = await rpc('forgejo_whoami', {})
  expect(result.isError).toBe(false)
  const body = JSON.parse(result.text)
  expect(body.user.login).toBe('chloe')
  expect(body.forgejo_version).toBe('17.0.2+gitea-1.22.0')
  expect(recorded.at(-1)?.authorization).toBe('Bearer good-token')
})

test('tool calls without credentials explain the missing header', async () => {
  const result = await rpc('forgejo_whoami', {}, null)
  expect(result.isError).toBe(true)
  expect(result.text).toContain('Authorization')
  expect(result.text).toContain('401')
})

test('Forgejo 401s are mapped and the token is redacted', async () => {
  const result = await rpc('forgejo_whoami', {}, 'Bearer bad-token')
  expect(result.isError).toBe(true)
  expect(result.text).toContain('401')
  expect(result.text).toContain('token is required')
  expect(result.text).toContain('[redacted]')
  expect(result.text).not.toContain('bad-token')
})

test('creating an issue forwards a validated JSON body', async () => {
  const result = await rpc('forgejo_create_issue', {
    owner: 'o',
    repo: 'r',
    title: 'Hello from a model',
  })
  expect(result.isError).toBe(false)
  expect(JSON.parse(result.text).number).toBe(7)
  const sent = recorded.find(
    (entry) => entry.method === 'POST' && entry.path === '/api/v1/repos/o/r/issues',
  )
  expect(sent?.body).toEqual({ title: 'Hello from a model' })
})

test('creating a repository is private unless public is requested', async () => {
  const created = await rpc('forgejo_create_repo', {
    name: 'secret',
    description: 'internal',
  })
  expect(created.isError).toBe(false)
  expect(recorded.at(-1)?.path).toBe('/api/v1/user/repos')
  expect(recorded.at(-1)?.body).toEqual({
    name: 'secret',
    description: 'internal',
    private: true,
  })

  const open = await rpc('forgejo_create_repo', {
    name: 'open-source',
    public: true,
  })
  expect(open.isError).toBe(false)
  expect(recorded.at(-1)?.body).toEqual({
    name: 'open-source',
    private: false,
  })

  const inOrg = await rpc('forgejo_create_repo', { name: 'team', org: 'o' })
  expect(inOrg.isError).toBe(false)
  expect(recorded.at(-1)?.path).toBe('/api/v1/orgs/o/repos')
  expect(recorded.at(-1)?.body).toEqual({ name: 'team', private: true })
})

test('reading a file decodes base64 to text', async () => {
  const result = await rpc('forgejo_get_file', {
    owner: 'o',
    repo: 'r',
    path: 'README.md',
  })
  expect(result.isError).toBe(false)
  const body = JSON.parse(result.text)
  expect(body.text).toBe('hello')
  expect(body.sha).toBe('abc123')
})

test('list tools report pagination from X-Total-Count', async () => {
  const result = await rpc('forgejo_list_issues', {
    owner: 'o',
    repo: 'r',
    limit: 2,
  })
  expect(result.isError).toBe(false)
  const body = JSON.parse(result.text)
  expect(body.issues).toHaveLength(2)
  expect(body.total).toBe(5)
  expect(body.page).toBe(1)
  expect(body.next_page).toBe(2)
})

test('run jobs are read from the bare array Forgejo returns', async () => {
  const result = await rpc('forgejo_list_run_jobs', {
    owner: 'o',
    repo: 'r',
    run_id: 9,
  })
  expect(result.isError).toBe(false)
  const body = JSON.parse(result.text)
  expect(body.jobs).toHaveLength(1)
  expect(body.jobs[0]).toMatchObject({ id: 37, attempt: 1, name: 'build' })
})

/** Job-log results are a short header, a separator line, then raw text. */
function splitLog(text: string): { header: string; log: string } {
  const index = text.indexOf('\n---\n')
  return { header: text.slice(0, index), log: text.slice(index + 5) }
}

test('job logs page through bytes until the log is complete', async () => {
  let offset = 0
  let collected = ''
  for (let page = 0; page < 40; page++) {
    const result = await rpc('forgejo_get_job_logs', {
      owner: 'o',
      repo: 'r',
      job_id: 37,
      offset,
      max_bytes: 1000,
    })
    expect(result.isError).toBe(false)
    const { header, log } = splitLog(result.text)
    expect(header).toContain('job 37')
    expect(new TextEncoder().encode(log).length).toBeLessThanOrEqual(1000)
    collected += log
    const next = /next_offset (\d+)/.exec(header)
    if (!next) {
      expect(header).toContain('complete')
      break
    }
    offset = Number(next[1])
  }
  expect(collected).toBe(jobLog)
})

test('a whole job log arrives as plain text when it fits one window', async () => {
  const result = await rpc('forgejo_get_job_logs', {
    owner: 'o',
    repo: 'r',
    job_id: 37,
  })
  expect(result.isError).toBe(false)
  const { header, log } = splitLog(result.text)
  expect(header).toContain('complete')
  expect(log).toContain('line 0 of the job log')
  expect(log).toBe(jobLog)
})

test('a filtered log without a length is not reported as complete', async () => {
  const result = await rpc('forgejo_get_job_logs', {
    owner: 'o',
    repo: 'r',
    job_id: 37,
    q: 'line',
    max_bytes: 1000,
  })
  expect(result.isError).toBe(false)
  const { header, log } = splitLog(result.text)
  expect(header).toContain('of unknown')
  expect(header).toContain('next_offset')
  expect(log.length).toBeGreaterThan(0)
})

test('a response that ignores Range still advances the offset', async () => {
  const first = await rpc('forgejo_get_job_logs', {
    owner: 'o',
    repo: 'r',
    job_id: 39,
    max_bytes: 1000,
  })
  expect(first.isError).toBe(false)
  const page = splitLog(first.text)
  const next = Number(/next_offset (\d+)/.exec(page.header)?.[1])
  expect(next).toBeGreaterThan(0)

  const second = await rpc('forgejo_get_job_logs', {
    owner: 'o',
    repo: 'r',
    job_id: 39,
    offset: next,
    max_bytes: 1000,
  })
  expect(second.isError).toBe(false)
  const continued = splitLog(second.text)
  expect(continued.log.length).toBeGreaterThan(0)
  expect(jobLog.startsWith(page.log + continued.log)).toBe(true)
})

test('an expired job log explains why it is gone', async () => {
  const result = await rpc('forgejo_get_job_logs', {
    owner: 'o',
    repo: 'r',
    job_id: 38,
  })
  expect(result.isError).toBe(true)
  expect(result.text).toContain('404')
  expect(result.text).toContain('expired')
})

test('the escape hatch reaches user endpoints', async () => {
  const result = await rpc('forgejo_api_request', {
    method: 'GET',
    path: '/api/v1/repos/o/r',
    query: { ref: 'main' },
  })
  expect(result.isError).toBe(false)
  const body = JSON.parse(result.text)
  expect(body.status).toBe(200)
  expect(body.body.full_name).toBe('o/r')
  expect(recorded.at(-1)?.query.ref).toBe('main')
})

test('the escape hatch refuses the admin API without calling it', async () => {
  const before = recorded.filter((entry) => entry.path === '/api/v1/admin/users').length
  const result = await rpc('forgejo_api_request', {
    method: 'GET',
    path: '/api/v1/admin/users',
  })
  expect(result.isError).toBe(true)
  expect(result.text).toContain('admin API is not exposed')
  const after = recorded.filter((entry) => entry.path === '/api/v1/admin/users').length
  expect(after).toBe(before)
})

test('the escape hatch refuses absolute URLs and traversal', async () => {
  for (const path of [
    'https://evil.example/api/v1/user',
    '/api/v1/../../admin/users',
    '/api/v1/%2e%2e/admin/users',
    '/private/secret',
  ]) {
    const result = await rpc('forgejo_api_request', { method: 'GET', path })
    expect(result.isError).toBe(true)
    expect(result.text).toMatch(/path must/)
  }
})

test('an unlisted instance header is rejected', async () => {
  const result = await rpc(
    'forgejo_whoami',
    {},
    'Bearer good-token',
    { ...env(), FORGEJO_ALLOWED_HOSTS: 'codeberg.org' },
    { 'X-Forgejo-Instance': 'https://evil.example' },
  )
  expect(result.isError).toBe(true)
  expect(result.text).toContain('not allowed')
})

test('the root route describes the Worker without any HTML page', async () => {
  const response = await app.request('/', {}, env())
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toContain('application/json')
  expect(await response.json()).toMatchObject({
    service: 'forgejo-mcp',
    endpoint: '/mcp',
    transport: 'streamable-http',
    session: 'stateless',
  })
})

test('health reports the configured instance', async () => {
  const response = await app.request('/health', {}, env())
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({
    ok: true,
    service: 'forgejo-mcp',
    instance: mock.url.origin,
  })
})

test('heal reports a ready configuration without calling Forgejo', async () => {
  const before = recorded.length
  const response = await app.request('/heal', {}, env())
  expect(response.status).toBe(200)
  const body = (await response.json()) as any
  expect(body.ok).toBe(true)
  expect(body.status).toBe('ready')
  expect(body.checks.forgejo_base_url).toEqual({
    ok: true,
    value: mock.url.origin,
    problem: null,
  })
  expect(body.checks.allowed_hosts).toMatchObject({ ok: true, configured: false })
  expect(recorded.length).toBe(before)
})

test('heal fails readiness when FORGEJO_BASE_URL is missing', async () => {
  const response = await app.request('/heal', {}, {})
  expect(response.status).toBe(503)
  const body = (await response.json()) as any
  expect(body.ok).toBe(false)
  expect(body.status).toBe('misconfigured')
  expect(body.checks.forgejo_base_url.ok).toBe(false)
  expect(body.checks.forgejo_base_url.problem).toContain('FORGEJO_BASE_URL')
})

test('heal fails readiness for a malformed instance URL', async () => {
  const response = await app.request(
    '/heal',
    {},
    { FORGEJO_BASE_URL: 'git.beautiful.computer' },
  )
  expect(response.status).toBe(503)
  const body = (await response.json()) as any
  expect(body.status).toBe('misconfigured')
  expect(body.checks.forgejo_base_url.problem).toContain('absolute http(s) URL')
})

test('heal parses the instance allowlist and reports junk entries', async () => {
  const degraded = (await (
    await app.request(
      '/heal',
      {},
      {
        ...env(),
        FORGEJO_ALLOWED_HOSTS: 'codeberg.org, https://git.example.com/ , not a host',
      },
    )
  ).json()) as any
  expect(degraded.ok).toBe(true)
  expect(degraded.status).toBe('degraded')
  expect(degraded.checks.allowed_hosts.configured).toBe(true)
  expect(degraded.checks.allowed_hosts.hosts).toEqual([
    'codeberg.org',
    'git.example.com',
  ])
  expect(degraded.checks.allowed_hosts.invalid).toEqual(['not a host'])
  expect(degraded.checks.allowed_hosts.ok).toBe(false)
})

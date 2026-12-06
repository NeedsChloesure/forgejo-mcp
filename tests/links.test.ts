import { afterAll, expect, test } from 'bun:test'
import app from '../src/index'
import { CloneLink } from '../src/links/durable'

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Minimal stand-in for `DurableObjectStorage`, enough for `CloneLink`. */
class FakeStorage {
  private readonly data = new Map<string, unknown>()
  private alarm: number | null = null

  async get<T>(key: string): Promise<T | undefined> {
    return this.data.get(key) as T | undefined
  }

  async put(key: string, value: unknown): Promise<void> {
    this.data.set(key, value)
  }

  async deleteAll(): Promise<void> {
    this.data.clear()
    // Compatibility date 2026-02-24 and later: deleteAll() clears the alarm too.
    this.alarm = null
  }

  async setAlarm(at: number): Promise<void> {
    this.alarm = at
  }

  async getAlarm(): Promise<number | null> {
    return this.alarm
  }

  async deleteAlarm(): Promise<void> {
    this.alarm = null
  }

  get size(): number {
    return this.data.size
  }
}

/** A namespace whose stubs drive the real `CloneLink` class. */
function fakeNamespace() {
  const objects = new Map<string, CloneLink>()
  return {
    idFromName: (name: string) => name,
    get: (id: string) => {
      let link = objects.get(id)
      if (!link) {
        link = new CloneLink({ storage: new FakeStorage() } as any, {})
        objects.set(id, link)
      }
      return {
        fetch: (input: any, init?: any) => link!.fetch(new Request(input, init)),
      }
    },
    objects,
  }
}

const record = (overrides: Record<string, unknown> = {}) => {
  const created_at = Date.now()
  return {
    base: 'https://git.example',
    login: 'chloe',
    token: 'good-token',
    owner: 'o',
    repo: 'r',
    mode: 'read',
    created_at,
    expires_at: created_at + 60_000,
    ...overrides,
  }
}

const resolveOf = async (link: CloneLink) =>
  (await (await link.fetch(new Request('https://clone-link/resolve'))).json()) as any

test('a link resolves while fresh and is gone after its alarm', async () => {
  const storage = new FakeStorage()
  const link = new CloneLink({ storage } as any, {})

  const minted = await link.fetch(
    new Request('https://clone-link/mint', {
      method: 'POST',
      body: JSON.stringify(record()),
    }),
  )
  expect(minted.status).toBe(200)
  expect(await storage.getAlarm()).toBeGreaterThan(Date.now())
  expect((await resolveOf(link)).record).toMatchObject({ owner: 'o', repo: 'r' })

  await link.alarm()
  expect(storage.size).toBe(0)
  expect(await storage.getAlarm()).toBeNull()
  expect((await resolveOf(link)).record).toBeNull()
})

test('an expired record is refused even before its alarm runs', async () => {
  const storage = new FakeStorage()
  const link = new CloneLink({ storage } as any, {})
  const created_at = Date.now() - 120_000

  await link.fetch(
    new Request('https://clone-link/mint', {
      method: 'POST',
      body: JSON.stringify(record({ created_at, expires_at: created_at + 1_000 })),
    }),
  )
  expect(storage.size).toBe(1)
  expect(await resolveOf(link)).toEqual({ record: null, expired: true })
  expect(storage.size).toBe(0)
})

test('a record without an alarm is refused rather than trusted', async () => {
  const storage = new FakeStorage()
  const link = new CloneLink({ storage } as any, {})

  await link.fetch(
    new Request('https://clone-link/mint', {
      method: 'POST',
      body: JSON.stringify(record()),
    }),
  )
  expect((await resolveOf(link)).record).not.toBeNull()

  await storage.deleteAlarm()
  expect(await resolveOf(link)).toEqual({ record: null, expired: true })
  expect(storage.size).toBe(0)
})

test('a malformed link record is refused', async () => {
  const link = new CloneLink({ storage: new FakeStorage() } as any, {})
  const response = await link.fetch(
    new Request('https://clone-link/mint', {
      method: 'POST',
      body: JSON.stringify({ owner: 'o' }),
    }),
  )
  expect(response.status).toBe(400)
})

interface Recorded {
  method: string
  path: string
  query: Record<string, string>
  authorization: string | null
  accept: string | null
  body: string
}

const recorded: Recorded[] = []

const mock = Bun.serve({
  port: 0,
  async fetch(request) {
    const url = new URL(request.url)
    recorded.push({
      method: request.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      authorization: request.headers.get('authorization'),
      accept: request.headers.get('git-protocol'),
      body: request.method === 'POST' ? await request.text() : '',
    })

    if (url.pathname === '/api/v1/user' && request.method === 'GET')
      return Response.json({ login: 'chloe', id: 1 })

    const type = (value: string) =>
      new Response('001e# service=git-upload-pack\n', {
        headers: { 'content-type': value },
      })

    if (url.pathname === '/o/r.git/info/refs')
      return type(`application/x-${url.searchParams.get('service')}-advertisement`)
    if (url.pathname === '/o/r.git/git-upload-pack' || url.pathname === '/o/r.git/git-receive-pack')
      return new Response('0000', {
        headers: { 'content-type': 'application/x-git-result' },
      })

    return new Response('unexpected', { status: 404 })
  },
})

afterAll(() => {
  mock.stop(true)
})

const bindings = (overrides: Record<string, unknown> = {}) =>
  ({
    FORGEJO_BASE_URL: mock.url.origin,
    CLONE_LINKS: fakeNamespace(),
    ...overrides,
  }) as any

async function rpc(name: string, args: Record<string, unknown>, env: any) {
  const response = await app.request(
    '/mcp',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': '2025-11-25',
        Authorization: 'Bearer good-token',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    },
    env,
  )
  const text = await response.text()
  const payload = JSON.parse(text)
  const result = payload?.result
  const body = result?.content?.[0]?.text ?? ''
  return {
    isError: result?.isError === true,
    text: body as string,
    json: () => JSON.parse(body),
  }
}

async function mint(env: any, args: Record<string, unknown> = {}) {
  const result = await rpc(
    'forgejo_create_clone_link',
    { owner: 'o', repo: 'r', ...args },
    env,
  )
  expect(result.isError).toBe(false)
  return result.json()
}

const gitPath = (url: string) => new URL(url).pathname

test('minting a link returns a repo-bound URL that clones without credentials', async () => {
  const env = bindings()
  const link = await mint(env)
  expect(link.url).toMatch(/\/git\/[0-9a-f]{32}$/)
  expect(link.mode).toBe('read')

  const response = await app.request(
    `${gitPath(link.url)}/info/refs?service=git-upload-pack`,
    {},
    env,
  )
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toBe(
    'application/x-git-upload-pack-advertisement',
  )
  expect(response.headers.get('cache-control')).toBe('no-store')

  const upstream = recorded.at(-1)!
  expect(upstream.path).toBe('/o/r.git/info/refs')
  expect(upstream.query.service).toBe('git-upload-pack')
  // The token rides in Basic auth, so git itself never has to authenticate.
  expect(upstream.authorization).toBe(`Basic ${btoa('chloe:good-token')}`)
})

test('a read link uploads packs but refuses receive-pack', async () => {
  const env = bindings()
  const link = await mint(env)
  const path = gitPath(link.url)

  const fetchPack = await app.request(`${path}/git-upload-pack`, { method: 'POST' }, env)
  expect(fetchPack.status).toBe(200)

  const before = recorded.filter((entry) => entry.path.endsWith('git-receive-pack')).length
  const push = await app.request(`${path}/git-receive-pack`, { method: 'POST' }, env)
  expect(push.status).toBe(403)
  expect(((await push.json()) as any).error.code).toBe('read_only_link')
  expect(recorded.filter((entry) => entry.path.endsWith('git-receive-pack')).length).toBe(before)
})

test('a write link allows push', async () => {
  const env = bindings()
  const link = await mint(env, { mode: 'write', ttl_minutes: 5 })
  const response = await app.request(
    `${gitPath(link.url)}/git-receive-pack`,
    { method: 'POST', body: '0000' },
    env,
  )
  expect(response.status).toBe(200)
  expect(recorded.at(-1)!.path).toBe('/o/r.git/git-receive-pack')
})

test('a link only serves the smart-HTTP endpoints', async () => {
  const env = bindings()
  const link = await mint(env)
  const path = gitPath(link.url)

  const api = await app.request(`${path}/api/v1/admin/users`, {}, env)
  expect(api.status).toBe(404)

  const traversal = await app.request(`${path}/git-upload-pack`, {}, env)
  expect(traversal.status).toBe(405)

  const noService = await app.request(`${path}/info/refs`, {}, env)
  expect(noService.status).toBe(404)
})

test('unknown and revoked links are refused', async () => {
  const env = bindings()
  const unknown = await app.request(
    `/git/${'0'.repeat(32)}/info/refs?service=git-upload-pack`,
    {},
    env,
  )
  expect(unknown.status).toBe(404)
  expect(((await unknown.json()) as any).error.code).toBe('unknown_link')

  const notAnId = await app.request('/git/nope/info/refs?service=git-upload-pack', {}, env)
  expect(notAnId.status).toBe(404)

  const link = await mint(env)
  const revoked = await rpc('forgejo_revoke_clone_link', { link: link.url }, env)
  expect(revoked.isError).toBe(false)
  expect(revoked.json().revoked).toBe(true)

  const after = await app.request(
    `${gitPath(link.url)}/info/refs?service=git-upload-pack`,
    {},
    env,
  )
  expect(after.status).toBe(404)
})

test('minting without the Durable Object binding explains the binding', async () => {
  const result = await rpc(
    'forgejo_create_clone_link',
    { owner: 'o', repo: 'r' },
    { FORGEJO_BASE_URL: mock.url.origin },
  )
  expect(result.isError).toBe(true)
  expect(result.text).toContain('CLONE_LINKS')
})

test('minting with a Basic header is refused', async () => {
  const env = bindings()
  const response = await app.request(
    '/mcp',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': '2025-11-25',
        Authorization: `Basic ${btoa('chloe:good-token')}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'forgejo_create_clone_link',
          arguments: { owner: 'o', repo: 'r' },
        },
      }),
    },
    env,
  )
  const result = ((await response.json()) as any).result
  expect(result.isError).toBe(true)
  expect(result.content[0].text).toContain('Bearer')
})

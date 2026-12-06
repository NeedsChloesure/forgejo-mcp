/**
 * One Durable Object per clone link.
 *
 * The object holds exactly one record: the Forgejo origin, the token user, the
 * token, and the single repository the link is bound to. Because a link id maps
 * to exactly one object, a mint followed immediately by `git clone` cannot miss
 * — Workers KV can serve a cached miss for up to 60 seconds, which is precisely
 * the mint-then-clone window.
 *
 * Expiry has one source of truth: the alarm. The record carries no `expires_at`,
 * so nothing can disagree with the alarm, and `resolve` compares `Date.now()` to
 * `getAlarm()`. Alarms fire at or after the scheduled time, so that read check
 * is what makes expiry exact; the alarm handler is what drops the credential.
 */

export type LinkMode = 'read' | 'write'

/** What is stored: the expiry lives in the alarm, not in here. */
export interface LinkRecord {
  /** Forgejo origin without a trailing slash. */
  base: string
  /** Login the token belongs to, used for HTTP Basic auth against git. */
  login: string
  /** Forgejo token. Never returned to a caller and never logged. */
  token: string
  owner: string
  repo: string
  mode: LinkMode
  created_at: number
}

/** What a mint request carries; `expires_at` becomes the alarm. */
export type MintRequest = LinkRecord & { expires_at: number }

const KEY = 'link'

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'content-type': 'application/json',
      'cache-control': 'no-store',
    },
  })
}

function isRecord(value: unknown): value is LinkRecord {
  if (!value || typeof value !== 'object') return false
  const entry = value as Record<string, unknown>
  if (typeof entry.base !== 'string') return false
  try {
    const origin = new URL(entry.base)
    if (origin.protocol !== 'https:' && origin.protocol !== 'http:') return false
  } catch {
    return false
  }
  return (
    typeof entry.login === 'string' &&
    entry.login.length > 0 &&
    typeof entry.token === 'string' &&
    entry.token.length > 0 &&
    typeof entry.owner === 'string' &&
    entry.owner.length > 0 &&
    typeof entry.repo === 'string' &&
    entry.repo.length > 0 &&
    (entry.mode === 'read' || entry.mode === 'write') &&
    typeof entry.created_at === 'number' &&
    Number.isFinite(entry.created_at)
  )
}

function isMintRequest(value: unknown): value is MintRequest {
  if (!isRecord(value)) return false
  const { expires_at } = value as MintRequest
  return (
    typeof expires_at === 'number' &&
    Number.isFinite(expires_at) &&
    expires_at > value.created_at
  )
}

export class CloneLink {
  constructor(
    private readonly state: DurableObjectState,
    readonly env: unknown = {},
  ) {}

  async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url)
    if (pathname === '/mint')
      return request.method === 'POST'
        ? this.mint(request)
        : json({ error: 'method not allowed' }, 405)
    if (pathname === '/resolve')
      return request.method === 'GET'
        ? this.resolve()
        : json({ error: 'method not allowed' }, 405)
    if (pathname === '/')
      return request.method === 'DELETE'
        ? this.revoke()
        : json({ error: 'method not allowed' }, 405)
    return json({ error: 'not found' }, 404)
  }

  private async mint(request: Request): Promise<Response> {
    let payload: unknown
    try {
      payload = await request.json()
    } catch {
      return json({ error: 'expected a JSON link record' }, 400)
    }
    if (!isMintRequest(payload)) return json({ error: 'invalid link record' }, 400)
    const { expires_at, ...record } = payload
    await this.state.storage.put(KEY, record)
    await this.state.storage.setAlarm(expires_at)
    return json({ expires_at })
  }

  private async resolve(): Promise<Response> {
    const record = await this.state.storage.get<LinkRecord>(KEY)
    if (!record) return json({ record: null })
    const expiresAt = await this.state.storage.getAlarm()
    // No alarm means no known expiry: fail closed rather than trust the record.
    if (expiresAt === null || Date.now() >= expiresAt) {
      await this.destroy()
      return json({ record: null, expired: true })
    }
    return json({ record })
  }

  private async revoke(): Promise<Response> {
    const record = await this.state.storage.get<LinkRecord>(KEY)
    await this.destroy()
    return json({ revoked: record !== undefined })
  }

  /** Self-destruction: drop the credential, and the alarm with it. */
  async alarm(): Promise<void> {
    await this.destroy()
  }

  private async destroy(): Promise<void> {
    // `deleteAll()` also removes the alarm for compatibility dates of
    // 2026-02-24 and later (this Worker is on 2026-11-11), which leaves the
    // object with empty storage and no reason to be billed.
    await this.state.storage.deleteAll()
  }
}

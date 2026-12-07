/**
 * Forgejo REST client.
 *
 * API calls store no credentials: the caller's `Authorization` header is
 * forwarded verbatim to Forgejo, so every request runs as that token's user
 * and is limited by that token's scopes. Nothing here may log or echo the
 * header value. A clone link keeps its own copy of the token in a Durable
 * Object until it expires (see `src/links`).
 */

const USER_AGENT = 'forgejo-mcp-worker/0.1'
const TIMEOUT_MS = 20_000
const MAX_AUTHORIZATION_LENGTH = 4096

const USER_PATH = /^\/api\/v1\/./i
const ADMIN_PATH = /^\/api\/v1\/admin(?=\/|$)/i

export interface ForgejoEnv {
  FORGEJO_BASE_URL?: string | undefined
  FORGEJO_ALLOWED_HOSTS?: string | undefined
}

export type QueryValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | (string | number)[]

export interface RequestOptions {
  method?: string
  query?: Record<string, QueryValue>
  body?: unknown
  /** Sent verbatim; used by the raw escape-hatch tool. */
  rawBody?: string
  accept?: string
  contentType?: string
  /** Raw `Range` header, used by byte-windowed job-log reads. */
  range?: string
}

export interface ListMeta {
  page: number
  limit: number
  total: number | null
  next_page: number | null
}

export interface ListResult {
  items: unknown[]
  meta: ListMeta
}

/** An error that came from Forgejo or from the proxy guard rails. */
export class ForgejoError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly hint?: string,
  ) {
    super(message)
    this.name = 'ForgejoError'
  }
}

export function encodeSegment(value: string): string {
  return encodeURIComponent(value)
}

/** Keep slashes in a repository file path while encoding each segment. */
export function encodeFilePath(value: string): string {
  return value
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
}

function asOrigin(value: string): string | null {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    return url.origin
  } catch {
    return null
  }
}

function allowedHosts(raw: string | undefined): string[] {
  if (!raw) return []
  return raw
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean)
    .map((entry) => {
      const withScheme = entry.includes('://') ? entry : `https://${entry}`
      try {
        return new URL(withScheme).host.toLowerCase()
      } catch {
        return entry
      }
    })
}

/**
 * The bare token from a `Bearer` or `token` Authorization header. A clone link
 * re-sends the credential as HTTP Basic, which needs the token itself.
 */
export function tokenFromAuthorization(raw: string | null): string | null {
  if (!raw) return null
  const match = /^(?:Bearer|token)\s+(\S+)$/i.exec(raw.trim())
  return match?.[1] ? match[1] : null
}

function normalizeAuthorization(raw: string | null): string | null {
  if (!raw) return null
  const value = raw.trim()
  if (!value) return null
  if (value.length > MAX_AUTHORIZATION_LENGTH)
    throw new ForgejoError(
      400,
      'The Authorization header is too long to be a Forgejo token.',
    )
  return value
}

/**
 * Resolve the Forgejo origin for this request. A caller may pick another
 * instance with `X-Forgejo-Instance`, but only when that host is listed in
 * FORGEJO_ALLOWED_HOSTS; otherwise the proxy would become an SSRF gadget.
 */
export function resolveBaseUrl(
  env: ForgejoEnv,
  instanceHeader: string | null,
): string {
  const fallback = env.FORGEJO_BASE_URL?.trim()
  const fallbackOrigin = fallback ? asOrigin(fallback) : null
  if (fallback && !fallbackOrigin)
    throw new ForgejoError(
      500,
      'FORGEJO_BASE_URL is not a valid http(s) URL. Fix the Worker configuration.',
    )

  const requested = instanceHeader?.trim()
  if (requested) {
    const requestedOrigin = asOrigin(requested)
    if (!requestedOrigin)
      throw new ForgejoError(
        400,
        'X-Forgejo-Instance must be an absolute http(s) URL.',
      )
    if (requestedOrigin === fallbackOrigin) return requestedOrigin
    const host = new URL(requestedOrigin).host.toLowerCase()
    if (allowedHosts(env.FORGEJO_ALLOWED_HOSTS).includes(host))
      return requestedOrigin
    throw new ForgejoError(
      400,
      `The instance ${requestedOrigin} is not allowed by this server.`,
      'Add its host to the FORGEJO_ALLOWED_HOSTS variable, or omit X-Forgejo-Instance to use FORGEJO_BASE_URL.',
    )
  }

  if (fallbackOrigin) return fallbackOrigin
  throw new ForgejoError(
    500,
    'This server has no Forgejo instance configured.',
    'Set the FORGEJO_BASE_URL variable (for example https://git.example.com) for this environment.',
  )
}

/**
 * Build the client for one request. Configuration problems are carried on the
 * client instead of thrown here, so `initialize` and `tools/list` still work
 * and the failure surfaces as a readable tool error.
 */
export interface InstanceCheck {
  ok: boolean
  value: string | null
  problem: string | null
}

export interface HostsCheck {
  ok: boolean
  configured: boolean
  hosts: string[]
  invalid: string[]
}

export interface ConfigReport {
  ready: boolean
  instance: InstanceCheck
  allowed_hosts: HostsCheck
}

function parseHostEntry(entry: string): string | null {
  try {
    const url = new URL(entry.includes('://') ? entry : `https://${entry}`)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    return url.host ? url.host.toLowerCase() : null
  } catch {
    return null
  }
}

/**
 * Validate the Worker configuration without contacting Forgejo. Used by the
 * readiness endpoint so a monitor can distinguish a broken deployment from a
 * broken instance.
 */
export function inspectConfig(env: ForgejoEnv): ConfigReport {
  const raw = env.FORGEJO_BASE_URL?.trim() ?? ''
  const origin = raw ? asOrigin(raw) : null
  const instance: InstanceCheck = {
    ok: origin !== null,
    value: raw || null,
    problem: !raw
      ? 'FORGEJO_BASE_URL is not set for this environment.'
      : origin
        ? null
        : 'FORGEJO_BASE_URL must be an absolute http(s) URL, for example https://git.example.com.',
  }

  const entries = (env.FORGEJO_ALLOWED_HOSTS ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
  const hosts: string[] = []
  const invalid: string[] = []
  for (const entry of entries) {
    const host = parseHostEntry(entry)
    if (host) hosts.push(host)
    else invalid.push(entry)
  }

  return {
    ready: instance.ok,
    instance,
    allowed_hosts: {
      ok: invalid.length === 0,
      configured: entries.length > 0,
      hosts,
      invalid,
    },
  }
}

export function resolveClient(env: ForgejoEnv, request: Request): ForgejoClient {
  try {
    return new ForgejoClient(
      resolveBaseUrl(env, request.headers.get('x-forgejo-instance')),
      normalizeAuthorization(request.headers.get('authorization')),
    )
  } catch (error) {
    const failure =
      error instanceof ForgejoError
        ? error
        : new ForgejoError(
            500,
            error instanceof Error ? error.message : String(error),
          )
    return new ForgejoClient('', null, failure)
  }
}

/**
 * Only user-level API paths are proxied by the escape hatch. The instance-wide
 * admin API stays unreachable even when the token belongs to an administrator.
 */
export function assertUserPath(path: unknown): string {
  if (typeof path !== 'string' || !path.startsWith('/'))
    throw new ForgejoError(
      400,
      'path must be an absolute API path such as /api/v1/user/repos.',
    )
  if (path.length > 2048)
    throw new ForgejoError(400, 'path is too long.')
  if (/[\s\\\u0000-\u001f\u007f]/.test(path))
    throw new ForgejoError(400, 'path must not contain whitespace or escapes.')
  if (path.includes('//') || path.includes('..') || path.includes('://'))
    throw new ForgejoError(
      400,
      'path must not contain "..", "//" or a host.',
    )
  if (/%2e|%2f|%5c/i.test(path))
    throw new ForgejoError(400, 'path must not contain encoded separators.')
  if (!USER_PATH.test(path))
    throw new ForgejoError(
      400,
      'path must point inside /api/v1/. Use a path like /api/v1/user/repos.',
    )
  if (ADMIN_PATH.test(path))
    throw new ForgejoError(
      403,
      'The instance admin API is not exposed by this server.',
      'Admin endpoints under /api/v1/admin are blocked on purpose. Use the Forgejo web UI or a token with admin rights outside this proxy.',
    )
  return path
}

function hintFor(status: number): string | undefined {
  switch (status) {
    case 401:
      return 'The Forgejo token is missing, invalid or expired. Send `Authorization: Bearer <token>` from your MCP client, and check the token still exists in Forgejo under Settings → Applications.'
    case 403:
      return 'The token is valid but lacks the scope for this operation. Create a token with the needed read/write scopes.'
    case 404:
      return 'Not found. Check owner, repo and identifiers, and that the token can see private resources.'
    case 409:
      return 'Forgejo reported a conflict; the resource may already exist or have changed.'
    case 416:
      return 'The requested byte range is past the end of the content. Start again at offset 0.'
    case 422:
      return 'Forgejo rejected the payload. Check required fields and value formats.'
    case 429:
      return 'Forgejo is rate limiting this token. Slow down and retry.'
    default:
      return status >= 500
        ? 'The Forgejo instance returned a server error. Retry later.'
        : undefined
  }
}

export class ForgejoClient {
  constructor(
    readonly baseUrl: string,
    readonly authorization: string | null,
    readonly configError: ForgejoError | null = null,
  ) {}

  get authenticated(): boolean {
    return this.authorization !== null
  }

  async request(
    path: string,
    options: RequestOptions = {},
  ): Promise<Response> {
    if (this.configError) throw this.configError
    if (!this.authorization)
      throw new ForgejoError(
        401,
        'No Forgejo credentials were sent with this request.',
        'Configure your MCP client to send `Authorization: Bearer <forgejo token>` to this server. Tokens are created in Forgejo under Settings → Applications.',
      )

    const url = new URL(this.baseUrl + path)
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value === undefined || value === null) continue
      if (Array.isArray(value)) {
        for (const item of value) url.searchParams.append(key, String(item))
        continue
      }
      url.searchParams.set(key, String(value))
    }

    const headers = new Headers({
      Accept: options.accept ?? 'application/json',
      'User-Agent': USER_AGENT,
      Authorization: this.authorization,
    })
    if (options.range) headers.set('Range', options.range)

    let body: string | undefined
    if (options.rawBody !== undefined) {
      body = options.rawBody
      headers.set('Content-Type', options.contentType ?? 'application/json')
    } else if (options.body !== undefined) {
      body = JSON.stringify(options.body)
      headers.set('Content-Type', options.contentType ?? 'application/json')
    }

    let response: Response
    try {
      response = await fetch(url, {
        method: options.method ?? 'GET',
        headers,
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new ForgejoError(
        504,
        `Could not reach the Forgejo instance (${message}).`,
        'Check FORGEJO_BASE_URL and that the instance is reachable from Cloudflare.',
      )
    }

    if (!response.ok) throw await this.failure(response)
    return response
  }

  /**
   * Forgejo sometimes quotes the credential back in an error message (for
   * example an invalid JWT). Never let that reach a tool result or a log.
   */
  private redact(message: string): string {
    if (!this.authorization) return message
    const secret = this.authorization.replace(/^(Bearer|token|Basic)\s+/i, '').trim()
    if (secret.length < 4) return message
    return message.split(secret).join('[redacted]')
  }

  private async failure(response: Response): Promise<ForgejoError> {
    let message = response.statusText || 'request failed'
    try {
      const raw = await response.text()
      if (raw) {
        try {
          const parsed = JSON.parse(raw) as { message?: unknown }
          if (typeof parsed.message === 'string' && parsed.message)
            message = parsed.message
          else message = raw.slice(0, 300)
        } catch {
          message = raw.slice(0, 300)
        }
      }
    } catch {
      // Keep the status text when the body cannot be read.
    }
    return new ForgejoError(
      response.status,
      this.redact(message),
      hintFor(response.status),
    )
  }

  async json<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const response = await this.request(path, options)
    if (response.status === 204) return undefined as T
    const raw = await response.text()
    if (!raw) return undefined as T
    try {
      return JSON.parse(raw) as T
    } catch {
      throw new ForgejoError(
        502,
        'Forgejo returned a response that is not JSON.',
        `Content-Type was ${response.headers.get('content-type') ?? 'unknown'}.`,
      )
    }
  }

  async text(path: string, options: RequestOptions = {}): Promise<string> {
    const response = await this.request(path, {
      ...options,
      accept: options.accept ?? 'text/plain',
    })
    return response.text()
  }

  async list(
    path: string,
    query: Record<string, QueryValue> = {},
  ): Promise<ListResult> {
    const page = Number(query.page ?? 1)
    const limit = Number(query.limit ?? 30)
    const response = await this.request(path, { query })
    const raw = await response.text()
    let parsed: unknown = []
    if (raw) {
      try {
        parsed = JSON.parse(raw)
      } catch {
        throw new ForgejoError(502, 'Forgejo returned a response that is not JSON.')
      }
    }
    const items = Array.isArray(parsed) ? parsed : []
    const totalHeader = response.headers.get('x-total-count')
    const total =
      totalHeader && Number.isFinite(Number(totalHeader))
        ? Number(totalHeader)
        : null
    const hasMore =
      total !== null ? page * limit < total : items.length >= limit
    return {
      items,
      meta: { page, limit, total, next_page: hasMore ? page + 1 : null },
    }
  }
}

const BASE64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** base64 encode binary data without Node's Buffer. */
export function encodeBase64(bytes: Uint8Array): string {
  let out = ''
  let i = 0
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!
    out +=
      BASE64_ALPHABET[(n >> 18) & 63]! +
      BASE64_ALPHABET[(n >> 12) & 63]! +
      BASE64_ALPHABET[(n >> 6) & 63]! +
      BASE64_ALPHABET[n & 63]!
  }
  const remaining = bytes.length - i
  if (remaining === 1) {
    const n = bytes[i]! << 16
    out += BASE64_ALPHABET[(n >> 18) & 63]! + BASE64_ALPHABET[(n >> 12) & 63]! + '=='
  } else if (remaining === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8)
    out +=
      BASE64_ALPHABET[(n >> 18) & 63]! +
      BASE64_ALPHABET[(n >> 12) & 63]! +
      BASE64_ALPHABET[(n >> 6) & 63]! +
      '='
  }
  return out
}

/** Decode base64 into bytes, tolerating line breaks from the API. */
export function decodeBase64(value: string): Uint8Array {
  const clean = value.replace(/\s+/g, '')
  const binary = atob(clean)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

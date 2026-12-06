import type { Hono } from 'hono'
import {
  encodeBase64,
  encodeSegment as seg,
  type ForgejoEnv,
} from '../forgejo/client'
import { isLinkId, resolveLink, type LinkBindings } from '../links/store'
import { resolveGitEndpoint } from './endpoint'

export type GitEnv = ForgejoEnv & LinkBindings

/**
 * Hop-by-hop headers plus the ones this proxy owns. `authorization` is replaced
 * with the link's credential, and `content-length` is dropped so the streamed
 * body negotiates its own framing.
 */
const STRIPPED = new Set([
  'accept-encoding',
  'authorization',
  'connection',
  'content-length',
  'host',
  'keep-alive',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
])

function failure(status: number, code: string, message: string, hint?: string) {
  return { error: { code, message, ...(hint ? { hint } : {}) } }
}

function basicAuth(login: string, token: string): string {
  return `Basic ${encodeBase64(new TextEncoder().encode(`${login}:${token}`))}`
}

export function registerGitRoutes(app: Hono<{ Bindings: GitEnv }>): void {
  app.all('/git/:link/*', async (c) => {
    const url = new URL(c.req.url)
    const id = c.req.param('link')
    if (!isLinkId(id))
      return c.json(failure(404, 'unknown_link', 'No clone link with this id.'), 404)

    const record = await resolveLink(c.env, id)
    if (!record)
      return c.json(
        failure(
          404,
          'unknown_link',
          'This clone link does not exist or has expired.',
          'Mint a new link, then run `git remote set-url origin <url>`.',
        ),
        404,
      )

    // `url.pathname` is `/git/<link>/<rest>`, and `<rest>` must be one of the
    // three smart-HTTP endpoints.
    const rest = url.pathname.split('/').slice(3).join('/')
    const resolved = resolveGitEndpoint(
      c.req.method,
      rest,
      url.searchParams.get('service'),
    )
    if (!resolved.ok)
      return c.json(
        resolved.status === 405
          ? failure(405, 'method_not_allowed', `Use the method git sends for ${rest}.`)
          : failure(
              404,
              'unknown_endpoint',
              'Clone links only serve info/refs, git-upload-pack and git-receive-pack.',
            ),
        resolved.status,
      )

    const endpoint = resolved.endpoint
    if (endpoint.service === 'git-receive-pack' && record.mode !== 'write')
      return c.json(
        failure(
          403,
          'read_only_link',
          'This clone link is read-only.',
          'Mint a link with mode "write" to push.',
        ),
        403,
      )

    const upstream = new URL(
      `${record.base}/${seg(record.owner)}/${seg(record.repo)}.git/${endpoint.suffix}`,
    )
    if (endpoint.suffix === 'info/refs')
      upstream.searchParams.set('service', endpoint.service)

    const headers = new Headers()
    for (const [name, value] of c.req.raw.headers) {
      if (STRIPPED.has(name.toLowerCase())) continue
      headers.set(name, value)
    }
    headers.set('authorization', basicAuth(record.login, record.token))

    let response: Response
    try {
      const init: RequestInit & { duplex?: 'half' } = {
        method: endpoint.method,
        headers,
        body: endpoint.method === 'POST' ? c.req.raw.body : undefined,
        // Required when forwarding a stream body; ignored where unsupported.
        duplex: 'half',
      }
      response = await fetch(upstream, init)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return c.json(
        failure(
          502,
          'upstream_unreachable',
          `Could not reach the Forgejo instance (${message}).`,
        ),
        502,
      )
    }

    // Only the body and its type are forwarded. The runtime negotiates
    // compression itself, so re-using upstream's content-encoding or
    // content-length would describe bytes that no longer exist.
    return new Response(response.body, {
      status: response.status,
      headers: {
        'content-type':
          response.headers.get('content-type') ??
          'application/x-git-advertisement',
        'cache-control': 'no-store',
      },
    })
  })
}

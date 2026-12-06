import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { ForgejoError, tokenFromAuthorization, type ForgejoClient } from '../forgejo/client'
import {
  isLinkId,
  mintLink,
  revokeLink,
  type LinkBindings,
} from '../links/store'
import { ownerParam, registerTool, repoParam } from './shared'

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface LinkRuntime {
  /** Public origin of this Worker, used to build clone URLs. */
  origin: string
  env: LinkBindings
}

/** Accept either a bare link id or a URL minted by this Worker. */
function linkId(value: string): string | null {
  const trimmed = value.trim()
  if (isLinkId(trimmed)) return trimmed
  try {
    const segments = new URL(trimmed).pathname.split('/').filter(Boolean)
    const index = segments.indexOf('git')
    const candidate = index >= 0 ? segments[index + 1] : undefined
    return candidate && isLinkId(candidate) ? candidate : null
  } catch {
    return null
  }
}

export function registerLinkTools(
  server: McpServer,
  client: ForgejoClient,
  runtime: LinkRuntime,
): void {
  registerTool(
    server,
    'forgejo_create_clone_link',
    {
      title: 'Mint a clone link',
      description:
        'Mint a short-lived HTTPS clone URL for one repository, usable by plain git with no credential helper. The link is bound to that repository, read-only unless mode is write, and stops working at expiry. The URL carries the credential: never commit it, and mint a new link when it expires.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        mode: z
          .enum(['read', 'write'])
          .optional()
          .describe('read allows clone and fetch; write also allows push. Default read.'),
        ttl_minutes: z
          .number()
          .int()
          .min(1)
          .max(1440)
          .optional()
          .describe('Link lifetime in minutes, 1-1440. Default 60.'),
      },
    },
    async ({ owner, repo, mode, ttl_minutes }) => {
      const token = tokenFromAuthorization(client.authorization)
      if (!token)
        throw new ForgejoError(
          401,
          'A clone link needs the Forgejo token itself, not just any credentials.',
          'Send `Authorization: Bearer <forgejo token>` from your MCP client so the link can be built from it.',
        )

      const user = await client.json<{ login?: string }>('/api/v1/user')
      const login = typeof user?.login === 'string' && user.login ? user.login : null
      if (!login)
        throw new ForgejoError(
          502,
          'Forgejo did not report the token user, so no clone credential could be built.',
        )

      const ttl = ttl_minutes ?? 60
      const created_at = Date.now()
      const expires_at = created_at + ttl * 60_000
      const id = await mintLink(runtime.env, {
        base: client.baseUrl,
        login,
        token,
        owner,
        repo,
        mode: mode ?? 'read',
        created_at,
        expires_at,
      })

      const url = `${runtime.origin}/git/${id}`
      return {
        url,
        repository: `${owner}/${repo}`,
        mode: mode ?? 'read',
        ttl_minutes: ttl,
        expires_at: new Date(expires_at).toISOString(),
        command: `git clone ${url} ${repo}`,
        note: 'The URL is the credential. When it expires, mint a new link and run `git remote set-url origin <url>`.',
      }
    },
  )

  registerTool(
    server,
    'forgejo_revoke_clone_link',
    {
      title: 'Revoke a clone link',
      description:
        'Delete a clone link before its expiry, for example after a clone finished. Accepts the link id or the full URL.',
      inputSchema: {
        link: z
          .string()
          .trim()
          .min(1)
          .describe('Link id, or the /git/<id> URL returned when it was minted.'),
      },
      destructive: true,
    },
    async ({ link }) => {
      const id = linkId(link)
      if (!id)
        throw new ForgejoError(
          400,
          'That is not a clone link id or URL.',
          'Pass the 32-character id, or the URL minted by forgejo_create_clone_link.',
        )
      const revoked = await revokeLink(runtime.env, id)
      return { revoked, link: id }
    },
  )
}

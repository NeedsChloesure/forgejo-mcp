import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import {
  assertUserPath,
  encodeSegment as seg,
  ForgejoError,
  type ForgejoClient,
  type QueryValue,
} from '../forgejo/client'
import {
  pickComment,
  pickIssue,
  pickNotification,
  pickOrg,
  pickPackage,
  pickRelease,
  pickRepo,
  pickUser,
  pickWikiPage,
} from '../forgejo/shape'
import {
  limitParam,
  ownerParam,
  pageParam,
  registerTool,
  repoParam,
} from './shared'

/* eslint-disable @typescript-eslint/no-explicit-any */

function pageMeta(
  items: unknown[],
  page: number,
  limit: number,
  total: number | null,
) {
  const hasMore = total !== null ? page * limit < total : items.length >= limit
  return { page, limit, total, next_page: hasMore ? page + 1 : null }
}

function decodeBase64Text(value: string): string {
  const binary = atob(value.replace(/\s+/g, ''))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new TextDecoder('utf-8').decode(bytes)
}

function encodeBase64Text(value: string): string {
  const bytes = new TextEncoder().encode(value)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(binary)
}

export function registerMiscTools(
  server: McpServer,
  client: ForgejoClient,
): void {
  registerTool(
    server,
    'forgejo_whoami',
    {
      title: 'Who am I',
      description:
        'Identify the token user, the instance and its Forgejo version. Start here to check credentials.',
      inputSchema: {},
      readOnly: true,
    },
    async () => {
      const [user, version] = await Promise.all([
        client.json<any>('/api/v1/user'),
        client.json<any>('/api/v1/version'),
      ])
      return {
        instance: client.baseUrl,
        forgejo_version: version?.version ?? null,
        user: {
          login: user?.login ?? null,
          id: user?.id ?? null,
          full_name: user?.full_name ?? null,
          email: user?.email ?? null,
          html_url: user?.html_url ?? null,
          is_admin: user?.is_admin ?? null,
        },
      }
    },
  )

  registerTool(
    server,
    'forgejo_search',
    {
      title: 'Search repos, users or issues',
      description:
        'Search repositories, users or issues/pull requests on the instance. Forgejo has no public code-search endpoint; read a tree and fetch files instead.',
      inputSchema: {
        kind: z.enum(['repos', 'users', 'issues']),
        q: z.string().trim().min(1).max(255).describe('Search words.'),
        sort: z
          .string()
          .optional()
          .describe('Repository sort: updated, created, stars, forks (repos only).'),
        state: z.enum(['open', 'closed', 'all']).optional().describe('Issues only.'),
        type: z
          .enum(['issues', 'pulls'])
          .optional()
          .describe('Issues only: restrict to issues or pull requests.'),
        page: pageParam,
        limit: limitParam,
      },
      readOnly: true,
    },
    async ({ kind, q, sort, state, type, page, limit }) => {
      const resolvedPage = page ?? 1
      const resolvedLimit = limit ?? 30

      if (kind === 'issues') {
        const { items, meta } = await client.list('/api/v1/repos/issues/search', {
          q,
          state: state ?? 'open',
          type,
          page: resolvedPage,
          limit: resolvedLimit,
        })
        return { issues: items.map(pickIssue), ...meta }
      }

      const path = kind === 'repos' ? '/api/v1/repos/search' : '/api/v1/users/search'
      const response = await client.request(path, {
        query: { q, sort, page: resolvedPage, limit: resolvedLimit },
      })
      const payload = (await response.json()) as any
      const items: any[] = Array.isArray(payload?.data) ? payload.data : []
      const totalHeader = response.headers.get('x-total-count')
      const total =
        totalHeader && Number.isFinite(Number(totalHeader)) ? Number(totalHeader) : null
      return kind === 'repos'
        ? { repositories: items.map(pickRepo), ...pageMeta(items, resolvedPage, resolvedLimit, total) }
        : { users: items.map(pickUser), ...pageMeta(items, resolvedPage, resolvedLimit, total) }
    },
  )

  registerTool(
    server,
    'forgejo_list_notifications',
    {
      title: 'List notifications',
      description: 'List notification threads for the token user.',
      inputSchema: {
        all: z.boolean().optional().describe('Include already read threads.'),
        status_types: z
          .array(z.enum(['unread', 'read', 'pinned']))
          .optional()
          .describe('Filter by thread status.'),
        subject_types: z
          .array(
            z.enum([
              'Issue',
              'Pull',
              'Commit',
              'Repository',
              'Release',
              'Discussion',
            ]),
          )
          .optional()
          .describe('Filter by subject kind.'),
        since: z.string().optional().describe('Only threads updated after this ISO 8601 time.'),
        before: z.string().optional().describe('Only threads updated before this ISO 8601 time.'),
        page: pageParam,
        limit: limitParam,
      },
      readOnly: true,
    },
    async ({ all, status_types, subject_types, since, before, page, limit }) => {
      const { items, meta } = await client.list('/api/v1/notifications', {
        all,
        'status-types': status_types,
        'subject-type': subject_types,
        since,
        before,
        page,
        limit,
      } as Record<string, QueryValue>)
      return { notifications: items.map(pickNotification), ...meta }
    },
  )

  registerTool(
    server,
    'forgejo_mark_notifications_read',
    {
      title: 'Mark notifications read',
      description:
        'Mark specific threads read, or every notification up to a timestamp (default: now).',
      inputSchema: {
        thread_ids: z
          .array(z.number().int().positive())
          .max(50)
          .optional()
          .describe('Notification thread ids to update.'),
        status: z
          .enum(['read', 'unread'])
          .optional()
          .describe('New status for the threads. Default read.'),
        last_read_at: z
          .string()
          .optional()
          .describe('ISO 8601 timestamp; everything older becomes read. Default now.'),
      },
    },
    async ({ thread_ids, status, last_read_at }) => {
      const toStatus = status ?? 'read'
      if (thread_ids?.length) {
        // Forgejo takes the new status as a query parameter, not a body.
        for (const id of thread_ids)
          await client.request(`/api/v1/notifications/threads/${id}`, {
            method: 'PATCH',
            query: { 'to-status': toStatus },
          })
        return { updated_threads: thread_ids.length, status: toStatus }
      }
      const marked = last_read_at ?? new Date().toISOString()
      await client.request('/api/v1/notifications', {
        method: 'PUT',
        query: { last_read_at: marked, 'to-status': toStatus },
      })
      return { marked_read_until: marked, status: toStatus }
    },
  )

  registerTool(
    server,
    'forgejo_get_user',
    {
      title: 'Get a user',
      description: 'Get a user profile. Omit username for the token user.',
      inputSchema: {
        username: z.string().trim().min(1).optional().describe('Login to look up.'),
      },
      readOnly: true,
    },
    async ({ username }) =>
      client.json(
        username ? `/api/v1/users/${seg(username)}` : '/api/v1/user',
      ),
  )

  registerTool(
    server,
    'forgejo_list_orgs',
    {
      title: 'List organisations',
      description: 'List organisations of the token user, or of another user.',
      inputSchema: {
        username: z.string().trim().min(1).optional().describe('User login.'),
        page: pageParam,
        limit: limitParam,
      },
      readOnly: true,
    },
    async ({ username, page, limit }) => {
      const path = username
        ? `/api/v1/users/${seg(username)}/orgs`
        : '/api/v1/user/orgs'
      const { items, meta } = await client.list(path, { page, limit })
      return { organisations: items.map(pickOrg), ...meta }
    },
  )

  registerTool(
    server,
    'forgejo_list_org_members',
    {
      title: 'List organisation members',
      description: 'List the members of an organisation.',
      inputSchema: {
        org: z.string().trim().min(1).describe('Organisation login.'),
        page: pageParam,
        limit: limitParam,
      },
      readOnly: true,
    },
    async ({ org, page, limit }) => {
      const { items, meta } = await client.list(`/api/v1/orgs/${seg(org)}/members`, {
        page,
        limit,
      })
      return { members: items.map(pickUser), ...meta }
    },
  )

  registerTool(
    server,
    'forgejo_list_wiki_pages',
    {
      title: 'List wiki pages',
      description: 'List the wiki pages of a repository.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        page: pageParam,
        limit: limitParam,
      },
      readOnly: true,
    },
    async ({ owner, repo, page, limit }) => {
      const { items, meta } = await client.list(
        `/api/v1/repos/${seg(owner)}/${seg(repo)}/wiki/pages`,
        { page, limit },
      )
      return { pages: items.map(pickWikiPage), ...meta }
    },
  )

  registerTool(
    server,
    'forgejo_get_wiki_page',
    {
      title: 'Read a wiki page',
      description: 'Read a wiki page as decoded Markdown.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        page_name: z.string().trim().min(1).describe('Page name, for example Home.'),
      },
      readOnly: true,
    },
    async ({ owner, repo, page_name }) => {
      const page = await client.json<any>(
        `/api/v1/repos/${seg(owner)}/${seg(repo)}/wiki/page/${seg(page_name)}`,
      )
      return {
        title: page?.title ?? page_name,
        html_url: page?.html_url ?? null,
        last_commit: page?.last_commit ?? null,
        content: typeof page?.content_base64 === 'string'
          ? decodeBase64Text(page.content_base64)
          : (page?.content ?? null),
      }
    },
  )

  registerTool(
    server,
    'forgejo_create_or_update_wiki_page',
    {
      title: 'Write a wiki page',
      description: 'Create a wiki page, or replace its content when it exists.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        page_name: z.string().trim().min(1).describe('Page name to write.'),
        title: z.string().trim().min(1).optional().describe('Display title.'),
        content: z.string().describe('Markdown content.'),
        message: z.string().optional().describe('Commit message.'),
      },
    },
    async ({ owner, repo, page_name, title, content, message }) => {
      const body = {
        title: title ?? page_name,
        content_base64: encodeBase64Text(content),
        message,
      }
      const exists = await client
        .json<any>(`/api/v1/repos/${seg(owner)}/${seg(repo)}/wiki/page/${seg(page_name)}`)
        .then(() => true)
        .catch((error) => {
          if (error instanceof ForgejoError && error.status === 404) return false
          throw error
        })
      const result = exists
        ? await client.json<any>(
            `/api/v1/repos/${seg(owner)}/${seg(repo)}/wiki/page/${seg(page_name)}`,
            { method: 'PATCH', body },
          )
        : await client.json<any>(
            `/api/v1/repos/${seg(owner)}/${seg(repo)}/wiki/new`,
            { method: 'POST', body },
          )
      return { action: exists ? 'updated' : 'created', page: pickWikiPage(result) }
    },
  )

  registerTool(
    server,
    'forgejo_list_packages',
    {
      title: 'List packages',
      description: 'List packages owned by a user or organisation.',
      inputSchema: {
        owner: ownerParam.describe('User or organisation that owns the packages.'),
        type: z
          .enum(['composer', 'conan', 'container', 'generic', 'helm', 'maven', 'npm', 'nuget', 'pub', 'pypi', 'rubygems', 'swift', 'vagrant'])
          .optional(),
        q: z.string().optional().describe('Search package names.'),
        page: pageParam,
        limit: limitParam,
      },
      readOnly: true,
    },
    async ({ owner, type, q, page, limit }) => {
      const { items, meta } = await client.list(`/api/v1/packages/${seg(owner)}`, {
        type,
        q,
        page,
        limit,
      })
      return { packages: items.map(pickPackage), ...meta }
    },
  )

  registerTool(
    server,
    'forgejo_render_markdown',
    {
      title: 'Render Markdown',
      description:
        'Render Markdown to HTML the way Forgejo does, including issue references.',
      inputSchema: {
        text: z.string().max(65_000).describe('Markdown source.'),
        mode: z.enum(['markdown', 'gfm']).optional().describe('Default markdown.'),
        context: z
          .string()
          .optional()
          .describe('Repository context such as owner/repo for links.'),
        wiki: z.boolean().optional(),
        file_path: z.string().optional(),
      },
      readOnly: true,
    },
    async ({ text, mode, context, wiki, file_path }) =>
      client.text('/api/v1/markdown', {
        method: 'POST',
        body: { text, mode: mode ?? 'markdown', context, wiki, file_path },
        accept: 'text/html',
      }),
  )

  registerTool(
    server,
    'forgejo_api_request',
    {
      title: 'Call any user-level Forgejo API',
      description:
        'Escape hatch for endpoints without a dedicated tool. path must start with /api/v1/; the instance admin API (/api/v1/admin) is blocked. Returns HTTP status and parsed body.',
      inputSchema: {
        method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
        path: z
          .string()
          .trim()
          .min(1)
          .describe('For example /api/v1/user/repos or /api/v1/repos/o/r/hooks.'),
        query: z
          .record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.array(z.union([z.string(), z.number()])),
            ]),
          )
          .optional()
          .describe('Query parameters; arrays are repeated parameters.'),
        body: z
          .union([z.record(z.string(), z.unknown()), z.string()])
          .optional()
          .describe('JSON object, or a raw string body.'),
      },
      // Raw API responses are allowed to be larger than trimmed tool results.
      maxChars: 100_000,
    },
    async ({ method, path, query, body }) => {
      const safePath = assertUserPath(path)
      const isJsonString =
        typeof body === 'string' && /^\s*[{[]/.test(body)
      const response = await client.request(safePath, {
        method,
        query: query as Record<string, QueryValue> | undefined,
        body: typeof body === 'object' ? body : undefined,
        rawBody: typeof body === 'string' ? body : undefined,
        contentType: typeof body === 'string' && !isJsonString ? 'text/plain' : undefined,
      })
      const raw = await response.text()
      let payload: unknown = null
      if (raw) {
        try {
          payload = JSON.parse(raw)
        } catch {
          payload = raw
        }
      }
      return {
        status: response.status,
        method,
        path: safePath,
        body: payload,
        note:
          response.status === 204 || raw === ''
            ? 'Forgejo returned an empty body.'
            : undefined,
      }
    },
  )

  registerTool(
    server,
    'forgejo_get_latest_release',
    {
      title: 'Get the latest release',
      description: 'Get the latest non-draft, non-prerelease release of a repository.',
      inputSchema: { owner: ownerParam, repo: repoParam },
      readOnly: true,
    },
    async ({ owner, repo }) =>
      pickRelease(
        await client.json(
          `/api/v1/repos/${seg(owner)}/${seg(repo)}/releases/latest`,
        ),
      ),
  )

  registerTool(
    server,
    'forgejo_get_issue_comment',
    {
      title: 'Get a comment',
      description: 'Get one issue or pull request comment by id.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        comment_id: z.number().int().positive(),
      },
      readOnly: true,
    },
    async ({ owner, repo, comment_id }) =>
      pickComment(
        await client.json(
          `/api/v1/repos/${seg(owner)}/${seg(repo)}/issues/comments/${comment_id}`,
        ),
      ),
  )
}

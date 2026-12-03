import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import {
  decodeBase64,
  encodeBase64,
  encodeFilePath,
  encodeSegment as seg,
  ForgejoError,
  type ForgejoClient,
} from '../forgejo/client'
import {
  pickBranch,
  pickCommit,
  pickContentEntry,
  pickRelease,
  pickTag,
  pickTreeEntry,
} from '../forgejo/shape'
import {
  limitParam,
  ownerParam,
  pageParam,
  registerTool,
  repoParam,
} from './shared'

/* eslint-disable @typescript-eslint/no-explicit-any */

async function defaultBranch(
  client: ForgejoClient,
  owner: string,
  repo: string,
): Promise<string> {
  const info = await client.json<{ default_branch?: string }>(
    `/api/v1/repos/${seg(owner)}/${seg(repo)}`,
  )
  return info?.default_branch ?? 'main'
}

async function existingSha(
  client: ForgejoClient,
  owner: string,
  repo: string,
  path: string,
  branch?: string,
): Promise<string | undefined> {
  try {
    const entry = await client.json<{ sha?: string }>(
      `/api/v1/repos/${seg(owner)}/${seg(repo)}/contents/${encodeFilePath(path)}`,
      { query: { ref: branch } },
    )
    return typeof entry?.sha === 'string' ? entry.sha : undefined
  } catch (error) {
    if (error instanceof ForgejoError && error.status === 404) return undefined
    throw error
  }
}

function decodeText(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)
  } catch {
    return null
  }
}

export function registerRepoTools(
  server: McpServer,
  client: ForgejoClient,
): void {
  registerTool(
    server,
    'forgejo_list_repos',
    {
      title: 'List repositories',
      description:
        'List repositories. Without owner: every repository the token can access. With owner: that user or organisation repositories.',
      inputSchema: {
        owner: ownerParam.optional(),
        kind: z
          .enum(['user', 'org'])
          .optional()
          .describe('Treat owner as a user or an organisation. Tried both when omitted.'),
        page: pageParam,
        limit: limitParam,
      },
      readOnly: true,
    },
    async ({ owner, kind, page, limit }) => {
      if (!owner) {
        const { items, meta } = await client.list('/api/v1/user/repos', {
          page,
          limit,
        })
        return { repositories: items.map(pickRepoEntries), ...meta }
      }
      const candidates = kind ? [kind] : (['user', 'org'] as const)
      let lastError: unknown
      for (const candidate of candidates) {
        const path =
          candidate === 'org'
            ? `/api/v1/orgs/${seg(owner)}/repos`
            : `/api/v1/users/${seg(owner)}/repos`
        try {
          const { items, meta } = await client.list(path, { page, limit })
          return {
            owner,
            kind: candidate,
            repositories: items.map(pickRepoEntries),
            ...meta,
          }
        } catch (error) {
          if (!(error instanceof ForgejoError) || error.status !== 404)
            throw error
          lastError = error
          if (kind) throw error
        }
      }
      throw lastError
    },
  )

  registerTool(
    server,
    'forgejo_get_repo',
    {
      title: 'Get a repository',
      description:
        'Get one repository with its full metadata, permissions and URLs.',
      inputSchema: { owner: ownerParam, repo: repoParam },
      readOnly: true,
    },
    async ({ owner, repo }) =>
      client.json(`/api/v1/repos/${seg(owner)}/${seg(repo)}`),
  )

  registerTool(
    server,
    'forgejo_create_repo',
    {
      title: 'Create a repository',
      description:
        'Create a repository in the token user account, or in an organisation with org. The repository is private unless public is explicitly set to true.',
      inputSchema: {
        name: z.string().trim().min(1).max(100).describe('Repository name.'),
        org: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe('Organisation login; omit to create under the token user.'),
        description: z.string().max(2000).optional(),
        public: z
          .boolean()
          .optional()
          .describe(
            'Make the repository publicly visible. Defaults to false, so new repositories are private unless this is explicitly true.',
          ),
        auto_init: z
          .boolean()
          .optional()
          .describe('Create an initial commit with a README.'),
        default_branch: z.string().optional(),
        gitignores: z
          .string()
          .optional()
          .describe('Comma-separated .gitignore templates, for example "Node".'),
        license: z.string().optional().describe('License template, for example MIT.'),
        readme: z.string().optional().describe('README template name.'),
      },
    },
    async ({ org, public: isPublic, ...body }) => {
      const path = org
        ? `/api/v1/orgs/${seg(org)}/repos`
        : '/api/v1/user/repos'
      return client.json(path, {
        method: 'POST',
        body: { ...body, private: isPublic !== true },
      })
    },
  )

  registerTool(
    server,
    'forgejo_delete_repo',
    {
      title: 'Delete a repository',
      description:
        'Permanently delete a repository. Requires owner rights on it; there is no undo.',
      inputSchema: { owner: ownerParam, repo: repoParam },
      destructive: true,
    },
    async ({ owner, repo }) => {
      await client.request(`/api/v1/repos/${seg(owner)}/${seg(repo)}`, {
        method: 'DELETE',
      })
      return { deleted: `${owner}/${repo}` }
    },
  )

  registerTool(
    server,
    'forgejo_fork_repo',
    {
      title: 'Fork a repository',
      description: 'Fork a repository the token can read.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        organization: z
          .string()
          .optional()
          .describe('Fork into this organisation instead of the token user.'),
        name: z.string().optional().describe('Name for the fork.'),
      },
    },
    async ({ owner, repo, organization, name }) =>
      client.json(`/api/v1/repos/${seg(owner)}/${seg(repo)}/forks`, {
        method: 'POST',
        body: { organization, name },
      }),
  )

  registerTool(
    server,
    'forgejo_list_branches',
    {
      title: 'List branches',
      description: 'List branches of a repository with their head commits.',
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
        `/api/v1/repos/${seg(owner)}/${seg(repo)}/branches`,
        { page, limit },
      )
      return { branches: items.map(pickBranch), ...meta }
    },
  )

  registerTool(
    server,
    'forgejo_create_branch',
    {
      title: 'Create a branch',
      description: 'Create a branch, optionally from another branch instead of the default.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        new_branch: z.string().trim().min(1).describe('Name of the new branch.'),
        from_branch: z
          .string()
          .optional()
          .describe('Existing branch to start from. Default: the default branch.'),
      },
    },
    async ({ owner, repo, new_branch, from_branch }) =>
      pickBranch(
        await client.json(
          `/api/v1/repos/${seg(owner)}/${seg(repo)}/branches`,
          {
            method: 'POST',
            body: { new_branch_name: new_branch, old_branch_name: from_branch },
          },
        ),
      ),
  )

  registerTool(
    server,
    'forgejo_list_commits',
    {
      title: 'List commits',
      description: 'List commits newest first, optionally for one branch, ref or file.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        sha: z.string().optional().describe('Branch, tag or commit to start from.'),
        path: z.string().optional().describe('Only commits touching this file.'),
        page: pageParam,
        limit: limitParam,
      },
      readOnly: true,
    },
    async ({ owner, repo, sha, path, page, limit }) => {
      const { items, meta } = await client.list(
        `/api/v1/repos/${seg(owner)}/${seg(repo)}/commits`,
        { sha, path, page, limit, stat: false },
      )
      return { commits: items.map(pickCommit), ...meta }
    },
  )

  registerTool(
    server,
    'forgejo_get_commit',
    {
      title: 'Get a commit',
      description:
        'Get one commit with message, authors, stats and the files it changed.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        sha: z.string().trim().min(1).describe('Commit SHA or ref.'),
      },
      readOnly: true,
    },
    async ({ owner, repo, sha }) =>
      pickCommit(
        await client.json(
          `/api/v1/repos/${seg(owner)}/${seg(repo)}/commits/${seg(sha)}`,
        ),
      ),
  )

  registerTool(
    server,
    'forgejo_get_file',
    {
      title: 'Read a file or directory',
      description:
        'Read a file at a ref (decoded to text) or list a directory. Binary files return metadata only.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        path: z
          .string()
          .trim()
          .min(1)
          .describe('Repository path, for example src/index.ts.'),
        ref: z
          .string()
          .optional()
          .describe('Branch, tag or commit. Default: the default branch.'),
      },
      readOnly: true,
    },
    async ({ owner, repo, path, ref }) => {
      const result = await client.json<any>(
        `/api/v1/repos/${seg(owner)}/${seg(repo)}/contents/${encodeFilePath(path)}`,
        { query: { ref } },
      )
      if (Array.isArray(result))
        return { path, directory: true, entries: result.map(pickContentEntry) }
      const encoding: string = result?.encoding ?? 'base64'
      const bytes =
        encoding === 'base64'
          ? decodeBase64(String(result?.content ?? ''))
          : new TextEncoder().encode(String(result?.content ?? ''))
      const metadata = {
        path: result?.path ?? path,
        sha: result?.sha ?? null,
        size: result?.size ?? bytes.length,
        html_url: result?.html_url ?? null,
        download_url: result?.download_url ?? null,
      }
      const text = decodeText(bytes)
      if (text === null)
        return {
          ...metadata,
          binary: true,
          note: 'Binary file: contents not returned. Use the download_url or forgejo_api_request for raw bytes.',
        }
      return { ...metadata, text }
    },
  )

  registerTool(
    server,
    'forgejo_list_tree',
    {
      title: 'List a repository tree',
      description:
        'List files and directories of a ref, recursively by default. Useful for finding paths before reading files.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        ref: z
          .string()
          .optional()
          .describe('Branch, tag or commit. Default: the default branch.'),
        recursive: z.boolean().optional().describe('Walk subdirectories. Default true.'),
        page: pageParam,
        limit: limitParam,
      },
      readOnly: true,
    },
    async ({ owner, repo, ref, recursive, page, limit }) => {
      const sha = ref ?? (await defaultBranch(client, owner, repo))
      const perPage = limit ?? 100
      const tree = await client.json<{
        tree?: any[]
        truncated?: boolean
        total_count?: number
      }>(
        `/api/v1/repos/${seg(owner)}/${seg(repo)}/git/trees/${seg(sha)}`,
        {
          query: {
            recursive: recursive ?? true,
            page: page ?? 1,
            limit: perPage,
            per_page: perPage,
          },
        },
      )
      return {
        ref: sha,
        total_count: tree?.total_count ?? null,
        truncated: tree?.truncated ?? false,
        entries: (tree?.tree ?? []).map(pickTreeEntry),
      }
    },
  )

  registerTool(
    server,
    'forgejo_create_or_update_file',
    {
      title: 'Create or update a file',
      description:
        'Commit a text file, creating it when missing and updating it when present. Omit sha to look it up automatically.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        path: z.string().trim().min(1).describe('Repository path for the file.'),
        content: z.string().describe('New file contents (UTF-8 text, or base64 when base64 is true).'),
        message: z.string().trim().min(1).describe('Commit message.'),
        branch: z.string().optional().describe('Target branch. Default: the default branch.'),
        new_branch: z
          .string()
          .optional()
          .describe('Create this branch from branch and commit there.'),
        sha: z
          .string()
          .optional()
          .describe('Blob sha being replaced; looked up automatically when omitted.'),
        base64: z.boolean().optional().describe('Treat content as already base64.'),
      },
    },
    async ({ owner, repo, path, content, message, branch, new_branch, sha, base64 }) => {
      const encoded = base64
        ? content
        : encodeBase64(new TextEncoder().encode(content))
      const target = sha ?? (await existingSha(client, owner, repo, path, branch))
      const url = `/api/v1/repos/${seg(owner)}/${seg(repo)}/contents/${encodeFilePath(path)}`
      const body = {
        content: encoded,
        message,
        branch,
        new_branch,
        ...(target ? { sha: target } : {}),
      }
      const result = await client.json<any>(url, {
        method: target ? 'PUT' : 'POST',
        body,
      })
      return {
        action: target ? 'updated' : 'created',
        path,
        commit: result?.commit?.sha ?? null,
        sha: result?.content?.sha ?? null,
        html_url: result?.content?.html_url ?? null,
      }
    },
  )

  registerTool(
    server,
    'forgejo_delete_file',
    {
      title: 'Delete a file',
      description: 'Delete a file in a commit. The blob sha is looked up when omitted.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        path: z.string().trim().min(1),
        message: z.string().trim().min(1).describe('Commit message.'),
        branch: z.string().optional(),
        sha: z.string().optional().describe('Blob sha; looked up automatically when omitted.'),
      },
      destructive: true,
    },
    async ({ owner, repo, path, message, branch, sha }) => {
      const target = sha ?? (await existingSha(client, owner, repo, path, branch))
      if (!target)
        throw new ForgejoError(404, `No file at ${path} on the requested branch.`)
      await client.request(
        `/api/v1/repos/${seg(owner)}/${seg(repo)}/contents/${encodeFilePath(path)}`,
        { method: 'DELETE', body: { sha: target, message, branch } },
      )
      return { deleted: path, branch: branch ?? null }
    },
  )

  registerTool(
    server,
    'forgejo_list_tags',
    {
      title: 'List tags',
      description: 'List repository tags.',
      inputSchema: { owner: ownerParam, repo: repoParam, page: pageParam, limit: limitParam },
      readOnly: true,
    },
    async ({ owner, repo, page, limit }) => {
      const { items, meta } = await client.list(
        `/api/v1/repos/${seg(owner)}/${seg(repo)}/tags`,
        { page, limit },
      )
      return { tags: items.map(pickTag), ...meta }
    },
  )

  registerTool(
    server,
    'forgejo_list_releases',
    {
      title: 'List releases',
      description: 'List releases, newest first.',
      inputSchema: { owner: ownerParam, repo: repoParam, page: pageParam, limit: limitParam },
      readOnly: true,
    },
    async ({ owner, repo, page, limit }) => {
      const { items, meta } = await client.list(
        `/api/v1/repos/${seg(owner)}/${seg(repo)}/releases`,
        { page, limit },
      )
      return { releases: items.map(pickRelease), ...meta }
    },
  )

  registerTool(
    server,
    'forgejo_create_release',
    {
      title: 'Create a release',
      description: 'Create a release for a tag, optionally creating the tag.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        tag_name: z.string().trim().min(1).describe('Tag to release.'),
        target_commitish: z
          .string()
          .optional()
          .describe('Branch or commit the tag is created from when missing.'),
        name: z.string().optional().describe('Release title.'),
        body: z.string().optional().describe('Release notes (Markdown).'),
        draft: z.boolean().optional(),
        prerelease: z.boolean().optional(),
      },
    },
    async (args) =>
      pickRelease(
        await client.json(
          `/api/v1/repos/${seg(args.owner)}/${seg(args.repo)}/releases`,
          {
            method: 'POST',
            body: {
              tag_name: args.tag_name,
              target_commitish: args.target_commitish,
              name: args.name,
              body: args.body,
              draft: args.draft,
              prerelease: args.prerelease,
            },
          },
        ),
      ),
  )
}

function pickRepoEntries(repo: any) {
  return {
    full_name: repo?.full_name ?? null,
    description: repo?.description ?? null,
    private: repo?.private ?? null,
    fork: repo?.fork ?? null,
    archived: repo?.archived ?? null,
    empty: repo?.empty ?? null,
    default_branch: repo?.default_branch ?? null,
    language: repo?.language ?? null,
    open_issues_count: repo?.open_issues_count ?? null,
    updated_at: repo?.updated_at ?? null,
    html_url: repo?.html_url ?? null,
    clone_url: repo?.clone_url ?? null,
  }
}

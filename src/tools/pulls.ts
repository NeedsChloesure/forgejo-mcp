import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { encodeSegment as seg, type ForgejoClient } from '../forgejo/client'
import { pickComment, pickCommit, pickPull, pickUser } from '../forgejo/shape'
import {
  indexParam,
  limitParam,
  ownerParam,
  pageParam,
  registerTool,
  repoParam,
  stateParam,
} from './shared'

/* eslint-disable @typescript-eslint/no-explicit-any */

const pullBase = (owner: string, repo: string) =>
  `/api/v1/repos/${seg(owner)}/${seg(repo)}/pulls`

export function registerPullTools(
  server: McpServer,
  client: ForgejoClient,
): void {
  registerTool(
    server,
    'forgejo_list_pulls',
    {
      title: 'List pull requests',
      description: 'List pull requests with filters.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        state: stateParam,
        q: z.string().optional().describe('Search words in title and body.'),
        labels: z.string().optional().describe('Comma-separated label names.'),
        milestone: z.number().int().positive().optional(),
        poster: z.string().optional().describe('Only pull requests opened by this login.'),
        sort: z.enum(['oldest', 'recentupdate', 'leastupdate', 'mostcomment', 'leastcomment', 'priority']).optional(),
        page: pageParam,
        limit: limitParam,
      },
      readOnly: true,
    },
    async ({ owner, repo, state, q, labels, milestone, poster, sort, page, limit }) => {
      const { items, meta } = await client.list(pullBase(owner, repo), {
        state: state ?? 'open',
        q,
        labels,
        milestone,
        poster,
        sort,
        page,
        limit,
      })
      return { pulls: items.map(pickPull), ...meta }
    },
  )

  registerTool(
    server,
    'forgejo_get_pull',
    {
      title: 'Get a pull request',
      description: 'Get one pull request with branches, mergeability and review state.',
      inputSchema: { owner: ownerParam, repo: repoParam, index: indexParam },
      readOnly: true,
    },
    async ({ owner, repo, index }) =>
      client.json<any>(`${pullBase(owner, repo)}/${index}`),
  )

  registerTool(
    server,
    'forgejo_create_pull',
    {
      title: 'Open a pull request',
      description:
        'Open a pull request from head (branch or owner:branch) into base. Set title draft to create a draft.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        title: z.string().trim().min(1).max(500),
        head: z.string().trim().min(1).describe('Source branch, or owner:branch for a fork.'),
        base: z.string().trim().min(1).describe('Target branch, for example main.'),
        body: z.string().max(65_000).optional(),
        assignee: z.string().optional().describe('Login to assign.'),
        assignees: z.array(z.string()).optional(),
        labels: z.array(z.number().int().positive()).optional(),
        milestone: z.number().int().positive().optional(),
        due_date: z.string().optional().describe('ISO 8601 date-time.'),
      },
    },
    async ({ owner, repo, ...body }) =>
      pickPull(
        await client.json(pullBase(owner, repo), { method: 'POST', body }),
      ),
  )

  registerTool(
    server,
    'forgejo_edit_pull',
    {
      title: 'Edit a pull request',
      description: 'Change title, body, state, base branch, assignees, labels or milestone.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        index: indexParam,
        title: z.string().trim().min(1).max(500).optional(),
        body: z.string().max(65_000).optional(),
        state: z.enum(['open', 'closed']).optional(),
        base: z.string().optional().describe('New target branch.'),
        assignees: z.array(z.string()).optional(),
        labels: z.array(z.number().int().positive()).optional(),
        milestone: z.number().int().optional(),
        due_date: z.string().optional(),
      },
    },
    async ({ owner, repo, index, ...body }) =>
      pickPull(
        await client.json(`${pullBase(owner, repo)}/${index}`, {
          method: 'PATCH',
          body: Object.fromEntries(
            Object.entries(body).filter(([, value]) => value !== undefined),
          ),
        }),
      ),
  )

  registerTool(
    server,
    'forgejo_get_pull_diff',
    {
      title: 'Get a pull request diff',
      description:
        'Return the unified diff of a pull request as text. Long diffs are truncated; page files instead when they are huge.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        index: indexParam,
        format: z.enum(['diff', 'patch']).optional().describe('Default diff.'),
      },
      readOnly: true,
    },
    async ({ owner, repo, index, format }) =>
      client.text(`${pullBase(owner, repo)}/${index}.${format ?? 'diff'}`, {
        accept: 'text/plain',
      }),
  )

  registerTool(
    server,
    'forgejo_list_pull_files',
    {
      title: 'List changed files',
      description: 'List the files a pull request changes, with patch hunks.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        index: indexParam,
        page: pageParam,
        limit: limitParam,
      },
      readOnly: true,
    },
    async ({ owner, repo, index, page, limit }) => {
      const { items, meta } = await client.list(
        `${pullBase(owner, repo)}/${index}/files`,
        { page, limit },
      )
      return { files: items, ...meta }
    },
  )

  registerTool(
    server,
    'forgejo_list_pull_reviews',
    {
      title: 'List reviews',
      description: 'List reviews and their states for a pull request.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        index: indexParam,
        page: pageParam,
        limit: limitParam,
      },
      readOnly: true,
    },
    async ({ owner, repo, index, page, limit }) => {
      const { items, meta } = await client.list(
        `${pullBase(owner, repo)}/${index}/reviews`,
        { page, limit },
      )
      return { reviews: items, ...meta }
    },
  )

  registerTool(
    server,
    'forgejo_create_pull_review',
    {
      title: 'Submit a review',
      description:
        'Submit a review: APPROVE, REQUEST_CHANGES or COMMENT, optionally with inline file comments.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        index: indexParam,
        event: z
          .enum(['APPROVE', 'REQUEST_CHANGES', 'COMMENT'])
          .describe('Review verdict.'),
        body: z.string().max(65_000).optional().describe('Review summary.'),
        commit_id: z.string().optional().describe('Commit the review applies to.'),
        comments: z
          .array(
            z.object({
              path: z.string().describe('File path commented on.'),
              body: z.string().describe('Comment text.'),
              new_position: z
                .number()
                .int()
                .optional()
                .describe('Line in the new file version.'),
              old_position: z
                .number()
                .int()
                .optional()
                .describe('Line in the old file version.'),
            }),
          )
          .optional(),
      },
    },
    async ({ owner, repo, index, ...body }) =>
      client.json<any[]>(`${pullBase(owner, repo)}/${index}/reviews`, {
        method: 'POST',
        body,
      }),
  )

  registerTool(
    server,
    'forgejo_list_pull_commits',
    {
      title: 'List pull request commits',
      description: 'List the commits contained in a pull request.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        index: indexParam,
        page: pageParam,
        limit: limitParam,
      },
      readOnly: true,
    },
    async ({ owner, repo, index, page, limit }) => {
      const { items, meta } = await client.list(
        `${pullBase(owner, repo)}/${index}/commits`,
        { page, limit },
      )
      return { commits: items.map(pickCommit), ...meta }
    },
  )

  registerTool(
    server,
    'forgejo_merge_pull',
    {
      title: 'Merge a pull request',
      description:
        'Merge a pull request with a chosen strategy. Use fast-forward-only to refuse a merge commit.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        index: indexParam,
        method: z
          .enum([
            'merge',
            'rebase',
            'rebase-merge',
            'squash',
            'fast-forward-only',
            'manually-merged',
          ])
          .optional()
          .describe('Merge strategy. Default merge.'),
        message: z.string().optional().describe('Merge commit message.'),
        title: z.string().optional().describe('Merge commit title.'),
        head_commit_id: z
          .string()
          .optional()
          .describe('Merge only if the head still points at this commit.'),
        delete_branch_after_merge: z.boolean().optional(),
      },
    },
    async ({ owner, repo, index, method, message, title, head_commit_id, delete_branch_after_merge }) =>
      client.json(`${pullBase(owner, repo)}/${index}/merge`, {
        method: 'POST',
        body: {
          Do: method ?? 'merge',
          MergeMessageField: message,
          MergeTitleField: title,
          head_commit_id,
          delete_branch_after_merge,
        },
      }),
  )

  // Kept for symmetry with the issue tools: reviewers are part of a pull request.
  registerTool(
    server,
    'forgejo_list_pull_reviewers',
    {
      title: 'List requested reviewers',
      description: 'Return the reviewers requested on a pull request.',
      inputSchema: { owner: ownerParam, repo: repoParam, index: indexParam },
      readOnly: true,
    },
    async ({ owner, repo, index }) => {
      const pull = await client.json<any>(`${pullBase(owner, repo)}/${index}`)
      return {
        requested_reviewers: (pull?.requested_reviewers ?? []).map(pickUser),
      }
    },
  )

  registerTool(
    server,
    'forgejo_list_pull_comments',
    {
      title: 'List review comments',
      description: 'List inline review comments on a pull request.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        index: indexParam,
        page: pageParam,
        limit: limitParam,
      },
      readOnly: true,
    },
    async ({ owner, repo, index, page, limit }) => {
      const { items, meta } = await client.list(
        `${pullBase(owner, repo)}/${index}/comments`,
        { page, limit },
      )
      return { comments: items.map(pickComment), ...meta }
    },
  )
}

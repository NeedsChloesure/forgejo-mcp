import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { encodeSegment as seg, type ForgejoClient } from '../forgejo/client'
import {
  pickComment,
  pickIssue,
  pickLabel,
  pickMilestone,
} from '../forgejo/shape'
import {
  commentIdParam,
  indexParam,
  limitParam,
  ownerParam,
  pageParam,
  registerTool,
  repoParam,
  stateParam,
} from './shared'

/* eslint-disable @typescript-eslint/no-explicit-any */

const issueBase = (owner: string, repo: string) =>
  `/api/v1/repos/${seg(owner)}/${seg(repo)}/issues`

export function registerIssueTools(
  server: McpServer,
  client: ForgejoClient,
): void {
  registerTool(
    server,
    'forgejo_list_issues',
    {
      title: 'List issues',
      description:
        'List issues of a repository with filters. Use type=pulls to include pull requests.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        state: stateParam,
        q: z.string().optional().describe('Search words in title and body.'),
        labels: z
          .string()
          .optional()
          .describe('Comma-separated label names; all must match.'),
        milestone: z.string().optional().describe('Milestone title.'),
        type: z
          .enum(['issues', 'pulls'])
          .optional()
          .describe('Restrict to issues (default) or pull requests.'),
        created_by: z.string().optional(),
        assigned_by: z.string().optional(),
        sort: z.enum(['oldest', 'recentupdate', 'leastupdate', 'mostcomment', 'leastcomment', 'priority']).optional(),
        page: pageParam,
        limit: limitParam,
      },
      readOnly: true,
    },
    async ({ owner, repo, state, q, labels, milestone, type, created_by, assigned_by, sort, page, limit }) => {
      const { items, meta } = await client.list(issueBase(owner, repo), {
        state: state ?? 'open',
        q,
        labels,
        milestone,
        type,
        created_by,
        assigned_by,
        sort,
        page,
        limit,
      })
      return { issues: items.map(pickIssue), ...meta }
    },
  )

  registerTool(
    server,
    'forgejo_get_issue',
    {
      title: 'Get an issue',
      description: 'Get one issue with body, labels, assignees and milestone.',
      inputSchema: { owner: ownerParam, repo: repoParam, index: indexParam },
      readOnly: true,
    },
    async ({ owner, repo, index }) =>
      client.json<any>(`${issueBase(owner, repo)}/${index}`),
  )

  registerTool(
    server,
    'forgejo_create_issue',
    {
      title: 'Create an issue',
      description: 'Open an issue with an optional body, assignees, labels and due date.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        title: z.string().trim().min(1).max(500),
        body: z.string().max(65_000).optional(),
        assignees: z.array(z.string()).optional().describe('Logins to assign.'),
        labels: z.array(z.number().int().positive()).optional().describe('Label ids.'),
        milestone: z.number().int().positive().optional().describe('Milestone id.'),
        due_date: z
          .string()
          .optional()
          .describe('ISO 8601 date-time, for example 2026-12-31T00:00:00Z.'),
      },
    },
    async ({ owner, repo, ...body }) =>
      pickIssue(
        await client.json(issueBase(owner, repo), { method: 'POST', body }),
      ),
  )

  registerTool(
    server,
    'forgejo_edit_issue',
    {
      title: 'Edit an issue',
      description:
        'Change title, body, state (open/closed), assignees, milestone or due date. Labels are replaced with forgejo_set_issue_labels.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        index: indexParam,
        title: z.string().trim().min(1).max(500).optional(),
        body: z.string().max(65_000).optional(),
        state: z.enum(['open', 'closed']).optional(),
        assignees: z.array(z.string()).optional().describe('Replaces the assignee list.'),
        milestone: z.number().int().optional().describe('Milestone id; 0 clears it.'),
        due_date: z.string().optional().describe('ISO 8601 date-time; omit to keep.'),
      },
    },
    async ({ owner, repo, index, ...body }) =>
      pickIssue(
        await client.json(`${issueBase(owner, repo)}/${index}`, {
          method: 'PATCH',
          body: Object.fromEntries(
            Object.entries(body).filter(([, value]) => value !== undefined),
          ),
        }),
      ),
  )

  registerTool(
    server,
    'forgejo_list_issue_comments',
    {
      title: 'List issue comments',
      description: 'List the comments of an issue or pull request.',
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
        `${issueBase(owner, repo)}/${index}/comments`,
        { page, limit },
      )
      return { comments: items.map(pickComment), ...meta }
    },
  )

  registerTool(
    server,
    'forgejo_create_issue_comment',
    {
      title: 'Comment on an issue',
      description: 'Add a Markdown comment to an issue or pull request.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        index: indexParam,
        body: z.string().trim().min(1).max(65_000),
      },
    },
    async ({ owner, repo, index, body }) =>
      pickComment(
        await client.json(`${issueBase(owner, repo)}/${index}/comments`, {
          method: 'POST',
          body: { body },
        }),
      ),
  )

  registerTool(
    server,
    'forgejo_edit_issue_comment',
    {
      title: 'Edit a comment',
      description: 'Replace the body of an existing comment.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        comment_id: commentIdParam,
        body: z.string().trim().min(1).max(65_000),
      },
    },
    async ({ owner, repo, comment_id, body }) =>
      pickComment(
        await client.json(`${issueBase(owner, repo)}/comments/${comment_id}`, {
          method: 'PATCH',
          body: { body },
        }),
      ),
  )

  registerTool(
    server,
    'forgejo_delete_issue_comment',
    {
      title: 'Delete a comment',
      description: 'Delete a comment from an issue or pull request.',
      inputSchema: { owner: ownerParam, repo: repoParam, comment_id: commentIdParam },
      destructive: true,
    },
    async ({ owner, repo, comment_id }) => {
      await client.request(`${issueBase(owner, repo)}/comments/${comment_id}`, {
        method: 'DELETE',
      })
      return { deleted_comment: comment_id }
    },
  )

  registerTool(
    server,
    'forgejo_list_labels',
    {
      title: 'List labels',
      description: 'List repository labels with their ids, used when labelling issues.',
      inputSchema: { owner: ownerParam, repo: repoParam, page: pageParam, limit: limitParam },
      readOnly: true,
    },
    async ({ owner, repo, page, limit }) => {
      const { items, meta } = await client.list(
        `/api/v1/repos/${seg(owner)}/${seg(repo)}/labels`,
        { page, limit },
      )
      return { labels: items.map(pickLabel), ...meta }
    },
  )

  registerTool(
    server,
    'forgejo_create_label',
    {
      title: 'Create a label',
      description: 'Create a repository label with a hex colour.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        name: z.string().trim().min(1).max(50),
        color: z.string().regex(/^#?[0-9a-fA-F]{6}$/).describe('Hex colour, for example #d73a4a.'),
        description: z.string().max(500).optional(),
        exclusive: z.boolean().optional().describe('Only one issue may carry it.'),
        is_archived: z.boolean().optional(),
      },
    },
    async ({ owner, repo, ...body }) =>
      pickLabel(
        await client.json(`/api/v1/repos/${seg(owner)}/${seg(repo)}/labels`, {
          method: 'POST',
          body: { ...body, color: body.color.replace(/^#/, '') },
        }),
      ),
  )

  registerTool(
    server,
    'forgejo_set_issue_labels',
    {
      title: 'Set issue labels',
      description: 'Replace the labels on an issue with the given label ids.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        index: indexParam,
        labels: z.array(z.number().int().positive()).describe('Label ids to keep.'),
      },
    },
    async ({ owner, repo, index, labels }) =>
      (
        await client.json<any[]>(`${issueBase(owner, repo)}/${index}/labels`, {
          method: 'PUT',
          body: { labels },
        })
      ).map(pickLabel),
  )

  registerTool(
    server,
    'forgejo_list_milestones',
    {
      title: 'List milestones',
      description: 'List milestones with ids, used when setting an issue milestone.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        state: stateParam,
        q: z.string().optional(),
        page: pageParam,
        limit: limitParam,
      },
      readOnly: true,
    },
    async ({ owner, repo, state, q, page, limit }) => {
      const { items, meta } = await client.list(
        `/api/v1/repos/${seg(owner)}/${seg(repo)}/milestones`,
        { state: state ?? 'open', q, page, limit },
      )
      return { milestones: items.map(pickMilestone), ...meta }
    },
  )

  registerTool(
    server,
    'forgejo_create_milestone',
    {
      title: 'Create a milestone',
      description: 'Create a milestone with an optional due date.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        title: z.string().trim().min(1).max(200),
        description: z.string().max(2000).optional(),
        due_on: z.string().optional().describe('ISO 8601 date-time.'),
        state: z.enum(['open', 'closed']).optional(),
      },
    },
    async ({ owner, repo, ...body }) =>
      pickMilestone(
        await client.json(
          `/api/v1/repos/${seg(owner)}/${seg(repo)}/milestones`,
          { method: 'POST', body },
        ),
      ),
  )
}

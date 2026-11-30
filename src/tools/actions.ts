import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { encodeSegment as seg, type ForgejoClient } from '../forgejo/client'
import { pickArtifact, pickJob, pickRun } from '../forgejo/shape'
import {
  limitParam,
  ownerParam,
  pageParam,
  registerTool,
  repoParam,
} from './shared'

/* eslint-disable @typescript-eslint/no-explicit-any */

const actionsBase = (owner: string, repo: string) =>
  `/api/v1/repos/${seg(owner)}/${seg(repo)}/actions`

/** Forgejo wraps most Actions lists in an envelope object. */
function envelope(payload: any, key: string, page: number, limit: number) {
  const items: any[] = Array.isArray(payload?.[key]) ? payload[key] : []
  const total =
    typeof payload?.total_count === 'number' ? payload.total_count : null
  const hasMore = total !== null ? page * limit < total : items.length >= limit
  return {
    items,
    meta: { page, limit, total, next_page: hasMore ? page + 1 : null },
  }
}

export function registerActionTools(
  server: McpServer,
  client: ForgejoClient,
): void {
  registerTool(
    server,
    'forgejo_list_workflow_runs',
    {
      title: 'List workflow runs',
      description: 'List Forgejo Actions workflow runs of a repository.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        status: z
          .enum(['success', 'failure', 'cancelled', 'skipped', 'waiting', 'running'])
          .optional(),
        event: z.string().optional().describe('Trigger event, for example push.'),
        actor: z.string().optional().describe('Login that triggered the run.'),
        head_branch: z.string().optional(),
        page: pageParam,
        limit: limitParam,
      },
      readOnly: true,
    },
    async ({ owner, repo, status, event, actor, head_branch, page, limit }) => {
      const resolvedPage = page ?? 1
      const resolvedLimit = limit ?? 30
      const payload = await client.json<any>(`${actionsBase(owner, repo)}/runs`, {
        query: { status, event, actor, head_branch, page: resolvedPage, limit: resolvedLimit },
      })
      const { items, meta } = envelope(payload, 'workflow_runs', resolvedPage, resolvedLimit)
      return { runs: items.map(pickRun), ...meta }
    },
  )

  registerTool(
    server,
    'forgejo_get_workflow_run',
    {
      title: 'Get a workflow run',
      description: 'Get one workflow run with its jobs and status detail.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        run_id: z.number().int().positive().describe('Run id from the runs list.'),
      },
      readOnly: true,
    },
    async ({ owner, repo, run_id }) =>
      client.json<any>(`${actionsBase(owner, repo)}/runs/${run_id}`),
  )

  registerTool(
    server,
    'forgejo_list_run_jobs',
    {
      title: 'List jobs of a run',
      description: 'List the jobs and step states of one workflow run.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        run_id: z.number().int().positive(),
        page: pageParam,
        limit: limitParam,
      },
      readOnly: true,
    },
    async ({ owner, repo, run_id, page, limit }) => {
      const resolvedPage = page ?? 1
      const resolvedLimit = limit ?? 30
      const payload = await client.json<any>(
        `${actionsBase(owner, repo)}/runs/${run_id}/jobs`,
        { query: { page: resolvedPage, limit: resolvedLimit } },
      )
      const { items, meta } = envelope(payload, 'jobs', resolvedPage, resolvedLimit)
      return { jobs: items.map(pickJob), ...meta }
    },
  )

  registerTool(
    server,
    'forgejo_dispatch_workflow',
    {
      title: 'Dispatch a workflow',
      description:
        'Trigger a workflow_dispatch run. The workflow file must declare workflow_dispatch.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        workflow_file: z
          .string()
          .trim()
          .min(1)
          .describe('Workflow file name, for example build.yml.'),
        ref: z.string().trim().min(1).describe('Branch or tag to run on.'),
        inputs: z
          .record(z.string(), z.string())
          .optional()
          .describe('Workflow input values as strings.'),
      },
    },
    async ({ owner, repo, workflow_file, ref, inputs }) => {
      await client.request(
        `${actionsBase(owner, repo)}/workflows/${seg(workflow_file)}/dispatches`,
        { method: 'POST', body: { ref, inputs } },
      )
      return { dispatched: workflow_file, ref, inputs: inputs ?? {} }
    },
  )

  registerTool(
    server,
    'forgejo_list_artifacts',
    {
      title: 'List run artifacts',
      description: 'List downloadable artifacts produced by workflow runs.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        page: pageParam,
        limit: limitParam,
      },
      readOnly: true,
    },
    async ({ owner, repo, page, limit }) => {
      const resolvedPage = page ?? 1
      const resolvedLimit = limit ?? 30
      const payload = await client.json<any>(`${actionsBase(owner, repo)}/artifacts`, {
        query: { page: resolvedPage, limit: resolvedLimit },
      })
      const { items, meta } = envelope(payload, 'artifacts', resolvedPage, resolvedLimit)
      return { artifacts: items.map(pickArtifact), ...meta }
    },
  )
}

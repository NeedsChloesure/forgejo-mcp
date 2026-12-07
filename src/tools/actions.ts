import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import {
  encodeSegment as seg,
  ForgejoError,
  type ForgejoClient,
} from '../forgejo/client'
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

/** Largest log window one tool result carries: MCP results are bounded. */
const DEFAULT_LOG_BYTES = 48_000

/**
 * Read at most `limit` bytes after skipping `skip`, then drop the connection.
 * Skipping makes paging advance even when the server ignores `Range`.
 */
async function readBounded(
  response: Response,
  limit: number,
  skip = 0,
): Promise<{ text: string; complete: boolean }> {
  const body = response.body
  if (!body) return { text: '', complete: true }
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let skipped = 0
  let size = 0
  let complete = false
  try {
    while (size < limit) {
      const { done, value } = await reader.read()
      if (done) {
        complete = true
        break
      }
      if (!value || value.length === 0) continue
      let chunk = value
      if (skipped < skip) {
        const drop = Math.min(skip - skipped, chunk.length)
        skipped += drop
        chunk = chunk.subarray(drop)
        if (chunk.length === 0) continue
      }
      const room = limit - size
      if (chunk.length > room) chunk = chunk.subarray(0, room)
      chunks.push(chunk)
      size += chunk.length
    }
  } finally {
    if (!complete) await reader.cancel().catch(() => {})
  }
  const bytes = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    bytes.set(chunk, at)
    at += chunk.length
  }
  return { text: new TextDecoder().decode(bytes), complete }
}

function parseContentRange(
  value: string | null,
): { start: number; total: number | null } | null {
  const match = /^bytes (\d+)-(\d+)\/(\d+|-)$/i.exec(value?.trim() ?? '')
  if (!match) return null
  return {
    start: Number(match[1]),
    total: match[3] === '-' ? null : Number(match[3]),
  }
}

/** A missing or unparseable Content-Length means the size is unknown, not 0. */
function parseLength(value: string | null): number | null {
  if (value === null || value.trim() === '') return null
  const length = Number(value)
  return Number.isFinite(length) ? length : null
}

/** True when a redirect moved the read to another origin (an expiring link). */
function servedElsewhere(url: string, baseUrl: string): boolean {
  if (!url || !baseUrl) return false
  try {
    return new URL(url).origin !== new URL(baseUrl).origin
  } catch {
    return false
  }
}

/**
 * Forgejo wraps most Actions lists in an envelope object, but job and artifact
 * lists are returned as a bare array.
 */
function envelope(payload: any, key: string, page: number, limit: number) {
  const items: any[] = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.[key])
      ? payload[key]
      : []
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
      description:
        'List the jobs of one workflow run with their status and attempt. A job\'s steps and their numbers come from the job detail endpoint through forgejo_api_request: GET /api/v1/repos/{owner}/{repo}/actions/jobs/{job_id}.',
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
    'forgejo_get_job_logs',
    {
      title: 'Read job logs',
      description:
        'Read a workflow job log as plain text, newest attempt by default. MCP tool results are limited, so one call returns one window (48 KB by default): the header reports next_offset and passing it back continues the log. Narrow with step or q when you only need part of it. Logs expire on the instance, and a job whose logs were cleaned up answers 404.',
      inputSchema: {
        owner: ownerParam,
        repo: repoParam,
        job_id: z
          .number()
          .int()
          .positive()
          .describe('Job id from forgejo_list_run_jobs.'),
        attempt: z
          .number()
          .int()
          .positive()
          .optional()
          .describe('Attempt number to read. Default: the latest attempt.'),
        step: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe(
            'Step number from the job detail (forgejo_api_request GET /api/v1/repos/{owner}/{repo}/actions/jobs/{job_id}), where 0 is "Set up job" and the last number is "Complete job". Narrows the log to that step.',
          ),
        q: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe('Only return lines containing this text (no regex).'),
        ignore_case: z
          .boolean()
          .optional()
          .describe('Match q case-insensitively.'),
        offset: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe('Byte offset from next_offset. Default 0, the start.'),
        max_bytes: z
          .number()
          .int()
          .min(500)
          .max(50_000)
          .optional()
          .describe('Window size in bytes. Default 48000.'),
      },
      readOnly: true,
    },
    async ({
      owner,
      repo,
      job_id,
      attempt,
      step,
      q,
      ignore_case,
      offset,
      max_bytes,
    }) => {
      const start = offset ?? 0
      const limit = max_bytes ?? DEFAULT_LOG_BYTES
      const filtering = typeof q === 'string' && q.length > 0

      let response: Response
      try {
        response = await client.request(
          `${actionsBase(owner, repo)}/jobs/${job_id}/logs`,
          {
            accept: 'text/plain',
            query: { attempt, step, q, qi: ignore_case ? true : undefined },
            // Forgejo serves logs from a seekable file and honours byte ranges,
            // but a filtered response is streamed and cannot be ranged.
            ...(filtering
              ? {}
              : { range: `bytes=${start}-${start + limit - 1}` }),
          },
        )
      } catch (error) {
        if (error instanceof ForgejoError && error.status === 404)
          throw new ForgejoError(
            404,
            `No log for job ${job_id}: ${error.message}`,
            'The job may not have started, the attempt or step may be out of range, or its logs have expired and been cleaned up. Rerun the job to produce a new log.',
          )
        throw error
      }

      const contentRange = parseContentRange(
        response.headers.get('content-range'),
      )
      const total = contentRange
        ? contentRange.total
        : parseLength(response.headers.get('content-length'))
      // A 200 answering a Range request starts at byte 0, so skip to the offset
      // ourselves: a signed link or an old instance may not support ranges.
      const windowStart = contentRange ? contentRange.start : start
      const { text: raw, complete } = await readBounded(
        response,
        limit,
        contentRange ? 0 : start,
      )

      let text = raw
      if (!complete) {
        // A window must not end inside a character or a line.
        text = text.replace(/\uFFFD+$/, '')
        const lastBreak = text.lastIndexOf('\n')
        if (lastBreak >= 0) text = text.slice(0, lastBreak + 1)
      }
      const end = windowStart + new TextEncoder().encode(text).length
      const more = total !== null ? end < total : !complete
      const next = more ? end : null

      const header =
        `job ${job_id}` +
        (attempt === undefined ? '' : ` attempt ${attempt}`) +
        (step === undefined ? '' : ` step ${step}`) +
        ` · bytes ${windowStart}-${Math.max(windowStart, end - 1)} of ${total ?? 'unknown'}` +
        (next === null ? ' · complete' : ` · next_offset ${next}`)

      const notes: string[] = []
      if (more && total === null)
        notes.push(
          'The log total is unknown because this response is streamed: page with next_offset, or narrow with attempt, step or q.',
        )
      if (servedElsewhere(response.url, client.baseUrl))
        notes.push(`Served through a redirect: ${response.url} (such links expire).`)

      return [header, ...notes, '---', text].join('\n')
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

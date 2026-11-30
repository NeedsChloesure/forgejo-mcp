import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { ForgejoError } from '../forgejo/client'

/** Longest text a single tool result may carry before it is truncated. */
export const MAX_RESULT_CHARS = 60_000

export const ownerParam = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .describe('Repository owner: a user or organisation login.')
export const repoParam = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .describe('Repository name, without the owner.')
export const pageParam = z
  .number()
  .int()
  .min(1)
  .optional()
  .describe('Page number, 1-based. Default 1.')
export const limitParam = z
  .number()
  .int()
  .min(1)
  .max(100)
  .optional()
  .describe('Items per page, 1-100. Default 30.')
export const indexParam = z
  .number()
  .int()
  .positive()
  .describe('Issue or pull request number (the # shown in the UI).')
export const commentIdParam = z
  .number()
  .int()
  .positive()
  .describe('Comment id from a list or create response.')
export const stateParam = z
  .enum(['open', 'closed', 'all'])
  .optional()
  .describe('Filter by state. Default open.')

export function truncated(
  text: string,
  limit: number = MAX_RESULT_CHARS,
): string {
  if (text.length <= limit) return text
  return `${text.slice(0, limit)}\n\n[truncated: showing ${limit} of ${text.length} characters. Use paging or read a smaller path.]`
}

export function render(value: unknown, limit?: number): string {
  if (typeof value === 'string') return truncated(value, limit)
  if (value === undefined || value === null) return 'Done.'
  return truncated(JSON.stringify(value, null, 2), limit)
}

function failure(error: unknown): CallToolResult {
  if (error instanceof ForgejoError) {
    const parts = [`Forgejo request failed (${error.status}): ${error.message}`]
    if (error.hint) parts.push(error.hint)
    return { isError: true, content: [{ type: 'text', text: parts.join('\n') }] }
  }
  const message = error instanceof Error ? error.message : String(error)
  return {
    isError: true,
    content: [{ type: 'text', text: `Unexpected error: ${message}` }],
  }
}

/**
 * Register a tool whose handler returns text or JSON. Forgejo errors become
 * readable tool results instead of protocol errors.
 */
export function registerTool<S extends z.ZodRawShape>(
  server: McpServer,
  name: string,
  config: {
    title: string
    description: string
    inputSchema: S
    readOnly?: boolean
    destructive?: boolean
    /** Overrides the default result size cap for this tool. */
    maxChars?: number
  },
  handler: (args: z.infer<z.ZodObject<S>>) => Promise<unknown>,
): void {
  const callback = async (
    args: z.infer<z.ZodObject<S>>,
  ): Promise<CallToolResult> => {
    try {
      return {
        content: [
          {
            type: 'text' as const,
            text: render(await handler(args), config.maxChars),
          },
        ],
      }
    } catch (error) {
      return failure(error)
    }
  }

  server.registerTool(
    name,
    {
      title: config.title,
      description: config.description,
      inputSchema: config.inputSchema,
      annotations: {
        readOnlyHint: config.readOnly ?? false,
        destructiveHint: config.destructive ?? false,
        idempotentHint: config.readOnly ?? false,
        openWorldHint: true,
      },
    },
    // The SDK resolves tool arguments from a concrete schema; a type parameter
    // cannot be resolved there, so the handler is cast at this one boundary.
    callback as never,
  )
}

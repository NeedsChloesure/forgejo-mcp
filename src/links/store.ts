import { ForgejoError } from '../forgejo/client'
import type { LinkRecord, MintRequest } from './durable'

export interface LinkBindings {
  /** One `CloneLink` object per link id. */
  CLONE_LINKS?: DurableObjectNamespace
}

/** 128 bits of randomness, so a link id cannot be guessed. */
const ID_PATTERN = /^[0-9a-f]{32}$/
const ID_BYTES = 16

export function isLinkId(value: string): boolean {
  return ID_PATTERN.test(value)
}

function newLinkId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(ID_BYTES))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function namespace(env: LinkBindings): DurableObjectNamespace {
  if (!env.CLONE_LINKS)
    throw new ForgejoError(
      500,
      'Clone links are not enabled on this deployment.',
      'Add the CLONE_LINKS Durable Object binding (and the CloneLink migration) to wrangler.jsonc, then deploy.',
    )
  return env.CLONE_LINKS
}

function stub(env: LinkBindings, id: string): DurableObjectStub {
  return namespace(env).get(namespace(env).idFromName(id))
}

export async function mintLink(
  env: LinkBindings,
  record: MintRequest,
): Promise<string> {
  const id = newLinkId()
  const response = await stub(env, id).fetch('https://clone-link/mint', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(record),
  })
  if (!response.ok)
    throw new ForgejoError(
      502,
      `The clone link store refused the record (${response.status}).`,
      'Check the CLONE_LINKS binding and its migration in wrangler.jsonc.',
    )
  return id
}

export async function resolveLink(
  env: LinkBindings,
  id: string,
): Promise<LinkRecord | null> {
  const response = await stub(env, id).fetch('https://clone-link/resolve')
  if (!response.ok) return null
  const payload = (await response.json()) as { record?: LinkRecord | null }
  return payload.record ?? null
}

export async function revokeLink(
  env: LinkBindings,
  id: string,
): Promise<boolean> {
  const response = await stub(env, id).fetch('https://clone-link/', {
    method: 'DELETE',
  })
  if (!response.ok) return false
  const payload = (await response.json()) as { revoked?: boolean }
  return payload.revoked === true
}

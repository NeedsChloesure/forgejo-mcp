/**
 * Git smart HTTP is three endpoints. Anything else on the Forgejo host stays
 * unreachable through a clone link, so a link cannot be retargeted at another
 * repository or at a non-git path.
 */

export type GitService = 'git-upload-pack' | 'git-receive-pack'

export interface GitEndpoint {
  /** Path below `<owner>/<repo>.git`. */
  suffix: 'info/refs' | 'git-upload-pack' | 'git-receive-pack'
  method: 'GET' | 'POST'
  service: GitService
}

export type EndpointResult =
  | { ok: true; endpoint: GitEndpoint }
  | { ok: false; status: 404 | 405 }

export function resolveGitEndpoint(
  method: string,
  rest: string,
  service: string | null,
): EndpointResult {
  if (rest === 'info/refs') {
    if (method !== 'GET') return { ok: false, status: 405 }
    if (service !== 'git-upload-pack' && service !== 'git-receive-pack')
      return { ok: false, status: 404 }
    return { ok: true, endpoint: { suffix: 'info/refs', method: 'GET', service } }
  }
  if (rest === 'git-upload-pack' || rest === 'git-receive-pack') {
    if (method !== 'POST') return { ok: false, status: 405 }
    return { ok: true, endpoint: { suffix: rest, method: 'POST', service: rest } }
  }
  return { ok: false, status: 404 }
}

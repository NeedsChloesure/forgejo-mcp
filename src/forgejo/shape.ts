/**
 * Response trimmers: Forgejo objects are large, and a model only needs a
 * stable subset. Full objects are returned by the get-by-id tools.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = Record<string, any>

const one = (value: any): Json | null => (value && typeof value === 'object' ? value : null)

export function pickUser(user: any): Json | null {
  const value = one(user)
  if (!value) return null
  return {
    login: value.login ?? null,
    id: value.id ?? null,
    full_name: value.full_name ?? null,
    html_url: value.html_url ?? null,
  }
}

export function pickLabel(label: any): Json | null {
  const value = one(label)
  if (!value) return null
  return {
    id: value.id ?? null,
    name: value.name ?? null,
    color: value.color ?? null,
    description: value.description ?? null,
  }
}

export function pickMilestone(milestone: any): Json | null {
  const value = one(milestone)
  if (!value) return null
  return {
    id: value.id ?? null,
    title: value.title ?? null,
    state: value.state ?? null,
    due_on: value.due_on ?? null,
    open_issues: value.open_issues ?? null,
    closed_issues: value.closed_issues ?? null,
  }
}

export function pickRepo(repo: any): Json | null {
  const value = one(repo)
  if (!value) return null
  return {
    full_name: value.full_name ?? null,
    description: value.description ?? null,
    private: value.private ?? null,
    fork: value.fork ?? null,
    empty: value.empty ?? null,
    archived: value.archived ?? null,
    default_branch: value.default_branch ?? null,
    language: value.language ?? null,
    open_issues_count: value.open_issues_count ?? null,
    open_pr_counter: value.open_pr_counter ?? null,
    stars_count: value.stars_count ?? null,
    forks_count: value.forks_count ?? null,
    updated_at: value.updated_at ?? null,
    html_url: value.html_url ?? null,
    clone_url: value.clone_url ?? null,
    ssh_url: value.ssh_url ?? null,
  }
}

export function pickIssue(issue: any): Json | null {
  const value = one(issue)
  if (!value) return null
  return {
    number: value.number ?? null,
    title: value.title ?? null,
    state: value.state ?? null,
    user: pickUser(value.user),
    labels: Array.isArray(value.labels) ? value.labels.map(pickLabel) : [],
    assignees: Array.isArray(value.assignees)
      ? value.assignees.map(pickUser)
      : [],
    milestone: pickMilestone(value.milestone),
    comments: value.comments ?? null,
    is_locked: value.is_locked ?? null,
    created_at: value.created_at ?? null,
    updated_at: value.updated_at ?? null,
    due_date: value.due_date ?? null,
    html_url: value.html_url ?? null,
    body: typeof value.body === 'string' ? value.body : null,
  }
}

export function pickPull(pull: any): Json | null {
  const value = one(pull)
  if (!value) return null
  return {
    number: value.number ?? null,
    title: value.title ?? null,
    state: value.state ?? null,
    draft: value.draft ?? null,
    merged: value.merged ?? null,
    mergeable: value.mergeable ?? null,
    merged_at: value.merged_at ?? null,
    user: pickUser(value.user),
    labels: Array.isArray(value.labels) ? value.labels.map(pickLabel) : [],
    requested_reviewers: Array.isArray(value.requested_reviewers)
      ? value.requested_reviewers.map(pickUser)
      : [],
    head: value.head
      ? { label: value.head.label ?? null, ref: value.head.ref ?? null, sha: value.head.sha ?? null }
      : null,
    base: value.base
      ? { label: value.base.label ?? null, ref: value.base.ref ?? null, sha: value.base.sha ?? null }
      : null,
    additions: value.additions ?? null,
    deletions: value.deletions ?? null,
    changed_files: value.changed_files ?? null,
    comments: value.comments ?? null,
    created_at: value.created_at ?? null,
    updated_at: value.updated_at ?? null,
    due_date: value.due_date ?? null,
    html_url: value.html_url ?? null,
    body: typeof value.body === 'string' ? value.body : null,
  }
}

export function pickComment(comment: any): Json | null {
  const value = one(comment)
  if (!value) return null
  return {
    id: value.id ?? null,
    user: pickUser(value.user),
    body: value.body ?? null,
    created_at: value.created_at ?? null,
    updated_at: value.updated_at ?? null,
    html_url: value.html_url ?? null,
  }
}

export function pickBranch(branch: any): Json | null {
  const value = one(branch)
  if (!value) return null
  return {
    name: value.name ?? null,
    protected: value.protected ?? null,
    user_can_push: value.user_can_push ?? null,
    commit: value.commit
      ? {
          id: value.commit.id ?? null,
          message: value.commit.message ?? null,
          timestamp: value.commit.timestamp ?? null,
          author: value.commit.author
            ? {
                login: value.commit.author.login ?? null,
                name: value.commit.author.name ?? null,
              }
            : null,
        }
      : null,
  }
}

export function pickCommit(commit: any): Json | null {
  const value = one(commit)
  if (!value) return null
  const inner = one(value.commit)
  return {
    sha: value.sha ?? null,
    message: inner?.message ?? null,
    author: inner?.author
      ? {
          name: inner.author.name ?? null,
          email: inner.author.email ?? null,
          date: inner.author.date ?? null,
        }
      : null,
    committer: inner?.committer
      ? {
          name: inner.committer.name ?? null,
          email: inner.committer.email ?? null,
          date: inner.committer.date ?? null,
        }
      : null,
    verification: inner?.verification
      ? { verified: inner.verification.verified ?? null }
      : null,
    stats: value.stats
      ? {
          additions: value.stats.additions ?? null,
          deletions: value.stats.deletions ?? null,
          total: value.stats.total ?? null,
        }
      : null,
    files: Array.isArray(value.files)
      ? value.files.map((file: Json) => ({
          filename: file.filename ?? null,
          status: file.status ?? null,
          additions: file.additions ?? null,
          deletions: file.deletions ?? null,
        }))
      : undefined,
    html_url: value.html_url ?? null,
  }
}

export function pickRelease(release: any): Json | null {
  const value = one(release)
  if (!value) return null
  return {
    id: value.id ?? null,
    tag_name: value.tag_name ?? null,
    target_commitish: value.target_commitish ?? null,
    name: value.name ?? null,
    draft: value.draft ?? null,
    prerelease: value.prerelease ?? null,
    author: pickUser(value.author),
    created_at: value.created_at ?? null,
    published_at: value.published_at ?? null,
    html_url: value.html_url ?? null,
    body: typeof value.body === 'string' ? value.body : null,
  }
}

export function pickTag(tag: any): Json | null {
  const value = one(tag)
  if (!value) return null
  return {
    name: value.name ?? null,
    id: value.id ?? null,
    commit: value.commit
      ? { sha: value.commit.sha ?? null, message: value.commit.message ?? null }
      : null,
  }
}

export function pickRun(run: any): Json | null {
  const value = one(run)
  if (!value) return null
  return {
    id: value.id ?? null,
    name: value.name ?? null,
    event: value.event ?? null,
    status: value.status ?? null,
    conclusion: value.conclusion ?? null,
    head_branch: value.head_branch ?? null,
    head_sha: value.head_sha ?? null,
    run_number: value.run_number ?? null,
    display_title: value.display_title ?? null,
    workflow_id: value.workflow_id ?? null,
    started_at: value.started_at ?? null,
    stopped_at: value.stopped_at ?? null,
    html_url: value.html_url ?? null,
  }
}

export function pickJob(job: any): Json | null {
  const value = one(job)
  if (!value) return null
  return {
    id: value.id ?? null,
    run_id: value.run_id ?? null,
    attempt: value.attempt ?? null,
    name: value.name ?? null,
    status: value.status ?? null,
    conclusion: value.conclusion ?? null,
    runner_name: value.runner_name ?? null,
    started_at: value.started_at ?? value.started ?? null,
    stopped_at: value.stopped_at ?? value.stopped ?? null,
    html_url: value.html_url ?? null,
    steps: Array.isArray(value.steps)
      ? value.steps.map((step: Json) => ({
          number: step.number ?? null,
          name: step.name ?? null,
          status: step.status ?? null,
          conclusion: step.conclusion ?? null,
        }))
      : undefined,
  }
}

export function pickArtifact(artifact: any): Json | null {
  const value = one(artifact)
  if (!value) return null
  return {
    id: value.id ?? null,
    name: value.name ?? null,
    size_in_bytes: value.size_in_bytes ?? null,
    expired: value.expired ?? null,
    created_at: value.created_at ?? null,
    archive_download_url: value.archive_download_url ?? null,
  }
}

export function pickNotification(thread: any): Json | null {
  const value = one(thread)
  if (!value) return null
  const subject = one(value.subject)
  return {
    id: value.id ?? null,
    unread: value.unread ?? null,
    pinned: value.pinned ?? null,
    updated_at: value.updated_at ?? null,
    url: value.url ?? null,
    subject: subject
      ? {
          title: subject.title ?? null,
          type: subject.type ?? null,
          state: subject.state ?? null,
          html_url: subject.html_url ?? null,
          latest_comment_url: subject.latest_comment_url ?? null,
        }
      : null,
    repository: value.repository ? pickRepo(value.repository) : null,
  }
}

export function pickPackage(pkg: any): Json | null {
  const value = one(pkg)
  if (!value) return null
  return {
    id: value.id ?? null,
    name: value.name ?? null,
    version: value.version ?? null,
    type: value.type ?? null,
    owner: pickUser(value.owner),
    html_url: value.html_url ?? null,
    created_at: value.created_at ?? null,
  }
}

export function pickWikiPage(page: any): Json | null {
  const value = one(page)
  if (!value) return null
  return {
    title: value.title ?? null,
    html_url: value.html_url ?? null,
    sub_url: value.sub_url ?? null,
    last_commit: value.last_commit
      ? { sha: value.last_commit.sha ?? null, message: value.last_commit.message ?? null }
      : null,
  }
}

export function pickOrg(org: any): Json | null {
  const value = one(org)
  if (!value) return null
  return {
    username: value.username ?? null,
    name: value.name ?? null,
    id: value.id ?? null,
    description: value.description ?? null,
    visibility: value.visibility ?? null,
    repo_admin_change_team_access: value.repo_admin_change_team_access ?? null,
    avatar_url: value.avatar_url ?? null,
  }
}

export function pickContentEntry(entry: any): Json | null {
  const value = one(entry)
  if (!value) return null
  return {
    name: value.name ?? null,
    path: value.path ?? null,
    type: value.type ?? null,
    size: value.size ?? null,
    sha: value.sha ?? null,
    html_url: value.html_url ?? null,
    download_url: value.download_url ?? null,
  }
}

export function pickTreeEntry(entry: any): Json | null {
  const value = one(entry)
  if (!value) return null
  return {
    path: value.path ?? null,
    type: value.type ?? null,
    size: value.size ?? null,
    sha: value.sha ?? null,
  }
}

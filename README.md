# Forgejo MCP proxy

A Cloudflare Worker that exposes the Forgejo REST API as [Model Context
Protocol](https://modelcontextprotocol.io) tools over stateless Streamable HTTP.
A model can do everything a regular Forgejo user can: repositories, files,
commits, issues, pull requests, reviews, Actions, wiki, packages and
notifications.

It is a Worker: one `fetch` handler, no static assets, no Pages project and no
sessions. `wrangler dev` runs it; `wrangler deploy` ships it.

The Worker **stores no credentials for API calls**. Your MCP client sends its own
Forgejo token with every request and the Worker forwards it, so all calls run as
that user with that token's scopes. Revoking the token in Forgejo ends access
immediately, and a public Worker URL is useless without a token.

The one exception is a **clone link**. `forgejo_create_clone_link` copies the
token into a Durable Object bound to a random link id, so plain `git clone` and
`git push` work over HTTPS with no credential helper. The link is bound to one
repository, read-only unless minted with `mode: "write"`, refused once expired,
and its Durable Object deletes its own storage on an alarm at expiry.

The instance admin API (`/api/v1/admin/*`) is deliberately unreachable, even for
tokens that belong to an administrator.

## Run and check

```sh
bun install
bun run dev        # wrangler dev on http://127.0.0.1:8787
bun test
bun run typecheck
bun run build      # wrangler deploy --dry-run, bundles to dist/
```

| Route        | What it is                                                                 |
| ------------ | -------------------------------------------------------------------------- |
| `POST /mcp`  | MCP endpoint (stateless Streamable HTTP)                                    |
| `GET /git/<link>/…` | Git smart HTTP through a minted clone link (`info/refs`, `git-upload-pack`, `git-receive-pack`) |
| `GET /health`| Liveness plus the configured instance                                       |
| `GET /heal`  | Readiness: validates `FORGEJO_BASE_URL` and the allowlist, never calls Forgejo. `200` when ready, `503` when misconfigured. |
| `GET /`      | JSON description of the service (there is no HTML page)                      |

## Clone and push links

```sh
# Mint with forgejo_create_clone_link { owner, repo, mode: "write", ttl_minutes: 60 }
git clone https://<worker-host>/git/<link>
git remote set-url origin https://<worker-host>/git/<new-link>   # after expiry
```

The Worker sends the stored credential to Forgejo as HTTP Basic (`login:token`),
so git needs no prompt and no credential helper. `/git/<link>` also refuses
anything that is not one of the three smart-HTTP endpoints, so a link cannot be
retargeted at another repository or at a non-git path on the instance.

Expiry has one source of truth: the alarm. The record stores no expiry time, so
nothing can disagree with the alarm; `/git/*` compares the current time to
`getAlarm()` and refuses the link when that has passed or the alarm has gone, and
the alarm handler calls `deleteAll()`, which drops the credential and — with this
Worker's compatibility date — the alarm itself, leaving the object with empty
storage. Alarms fire at or after the scheduled time, so that read check is what
makes expiry exact. `forgejo_revoke_clone_link` deletes a link early.

A link writes its own id into `.git/config` and into request URLs (Workers Logs
records those URLs); the token itself never leaves the Durable Object.

## Connect a client

Create a token in Forgejo → **Settings → Applications** and pick the scopes the
model should have (`read:repository`, `write:issue`, `write:repository`, …).

```sh
npx mcp-remote https://<worker-host>/mcp \
  --header "Authorization: Bearer $FORGEJO_TOKEN"
```

Clients with native remote MCP support use the same URL and header. `initialize`
and `tools/list` work without a token so a client can discover the tool surface;
tool calls then fail with an explicit "send an Authorization header" error.

## Configuration

| Variable                | Purpose                                                                 |
| ----------------------- | ----------------------------------------------------------------------- |
| `FORGEJO_BASE_URL`      | Instance origin, for example `https://git.example.com`.                  |
| `FORGEJO_ALLOWED_HOSTS` | Optional comma-separated hosts. When set, a client may pick an instance with the `X-Forgejo-Instance` header; unlisted hosts are refused (SSRF guard). |

Both are non-secret. `wrangler.jsonc` sets the base URL for local development and
for `wrangler deploy`; per-environment values belong in the Worker's dashboard
variables or a `[env.*]` block.

`wrangler.jsonc` also binds the `CLONE_LINKS` Durable Object namespace
(`CloneLink`, SQLite-backed, migration tag `v1`). Without that binding the
clone-link tools fail with an explicit error and everything else still works.
A link to one repository never exceeds 100 MB of packed data in a single push:
Cloudflare rejects larger request bodies before the Worker sees them.

## Tool surface

- **Orientation**: `forgejo_whoami`, `forgejo_search`, `forgejo_render_markdown`
- **Repositories**: list/get/create/delete/fork, branches, commits, file read and
  write, recursive tree, tags, releases
- **Issues**: list/get/create/edit, comments (list/create/edit/delete), labels,
  milestones, label assignment
- **Pull requests**: list/get/create/edit, diff, changed files, reviews and line
  comments, commits, merge
- **Actions**: workflow runs, run detail, jobs, job logs, dispatch, artifacts
- **Notifications**: list and mark read
- **Users and organisations**: profiles, orgs, members
- **Wiki and packages**: list/read/write pages, list packages
- **`forgejo_api_request`**: escape hatch for any user-level `/api/v1/` route.
  Paths must start with `/api/v1/`, may not contain `..`, `//`, encoded
  separators or a host, and may not touch `/api/v1/admin`.
- **Clone links**: `forgejo_create_clone_link`, `forgejo_revoke_clone_link`.

List tools return `page`, `limit`, `total` and `next_page`; pass `next_page` as
`page` to continue. Results are trimmed to the useful fields (full objects come
from the `forgejo_get_*` tools) and long text is truncated with a notice.

## How it works

- `src/index.ts` — Hono app: `/mcp`, `/git/*`, `/health`, `/heal`, `/`, JSON 404.
- `src/mcp/server.ts` — builds a fresh `McpServer` per request (stateless).
- `src/forgejo/client.ts` — forwards `Authorization`, resolves the instance,
  maps Forgejo errors, guards API paths, base64 helpers.
- `src/forgejo/shape.ts` — response trimmers.
- `src/tools/*.ts` — tool registrations.
- `src/links/durable.ts` — the `CloneLink` Durable Object: one record, read-side
  expiry, self-destructing alarm.
- `src/links/store.ts` — mint, resolve and revoke against `CLONE_LINKS`.
- `src/git/*` — the clone-link endpoint allowlist and the streaming proxy.

There is no D1, R2, realtime or sign-in binding. The only server-side state is
a clone link's Durable Object, which deletes itself at expiry.

## Deploy

```sh
bunx wrangler login   # once
bunx wrangler deploy
```

`wrangler.jsonc` holds `main`, the compatibility date, flags, the `CLONE_LINKS`
binding and its migration. Set `FORGEJO_BASE_URL` for any environment you deploy
to; without it the Worker still answers `/mcp` discovery but every tool call and
`/heal` report the missing configuration.

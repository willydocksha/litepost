# Litepost

A lightweight, local API client: a free alternative to Postman and Hoppscotch for people who do not want a heavy app or a paid workspace.

- Needs only Node 18+, no build step, plain JS/HTML/CSS frontend
- Multiple workspaces (one per project) and teams: invite people by email with owner / editor / viewer roles
- Two storage modes: plain JSON files (single user, zero dependencies) or Postgres (accounts, teams, deployable)
- MCP server so an AI assistant can bulk insert requests, change headers in a folder, and more
- Imports collections and environments from Hoppscotch, Postman and Insomnia
- GitHub-style dark and light theme (follows your system)

## Quick start

```bash
git clone git@github.com:willydocksha/litepost.git
cd litepost
npm start
# open http://localhost:4321
```

Options (environment variables):

| Variable         | Default       | What it does                                                         |
| ---------------- | ------------- | -------------------------------------------------------------------- |
| `PORT`           | `4321`        | Port to listen on                                                    |
| `WORKSPACE`      | `./workspace` | File mode: folder that holds all workspaces                          |
| `DATABASE_URL`   | empty         | Postgres connection string. Set it to switch to database mode        |
| `SESSION_SECRET` | derived       | Optional key for signing login cookies                               |
| `OWNER_EMAIL`    | empty         | Database mode: the only email that may create the first account. **Required on Vercel** |
| `ALLOW_SIGNUP`   | `false`       | Database mode: allow anyone to create an account                     |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | empty | Enable "Continue with GitHub"                      |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | empty | Enable "Continue with Google"                      |
| `APP_URL`        | request host  | Public URL, used to build the OAuth callback URL                     |
| `LITEPOST_USER`  | empty         | MCP server, database mode: your account email                        |

Variables can also live in `.env` or `.env.local` (see `.env.example`).

In file mode the server only listens on `127.0.0.1` and refuses to start on another host, because file mode has no login.

## Storage modes

**File mode (default)**: no `DATABASE_URL`. One local user, no login. Each workspace is a folder under `workspace/`:

```
workspace/<workspace name>/
  collections/<folder>/<request>.json   one file per request
  collections/<folder>/_folder.json     folder auth and headers (only when set)
  environments.json                     active environment and variables
  .history.json                         request history with responses
```

**Database mode**: set `DATABASE_URL` to a Postgres connection string (Supabase works, use the *transaction pooler* on port 6543). Tables are created automatically on first start. Accounts, workspaces, members, collections, environments and history all live in the database, and the same data is available from any machine.

## Accounts and teams (database mode)

- The first account created becomes the owner of a starter workspace. On a public host (Vercel) it must match `OWNER_EMAIL`, otherwise nobody can sign up, so a stranger can never claim an empty instance
- After that, signup is **invite only**: an owner adds an email under *Workspace menu > Members*, and that person signs up with the same email. Set `ALLOW_SIGNUP=true` to open signup to everyone
- Sign in with **email and password**, **GitHub** or **Google**. Social login buttons appear when the provider's client id and secret are set (see below)
- Roles per workspace: **owner** (manage members, rename and delete the workspace), **editor** (change requests and environments, send requests), **viewer** (read only)
- A workspace always keeps at least one owner
- Passwords are hashed with scrypt, sessions are signed httpOnly cookies, and an account is locked for 5 minutes after 5 wrong passwords
- Everyone in a workspace sees the same environment values and history, including tokens

### Setting up GitHub and Google login

Create an OAuth app at each provider and use these callback URLs (replace the host with your own):

| Provider | Where                                                               | Callback URL                                              |
| -------- | ------------------------------------------------------------------- | --------------------------------------------------------- |
| GitHub   | github.com/settings/developers > OAuth Apps > New                    | `https://<host>/api/auth/oauth/github/callback`           |
| Google   | console.cloud.google.com > APIs & Services > Credentials > OAuth client (web) | `https://<host>/api/auth/oauth/google/callback` |

For local testing use `http://localhost:4321/api/auth/oauth/<provider>/callback`. Put the ids and secrets in `.env.local` (or the Vercel environment variables).

How social login behaves:
- The provider must report a **verified email**. An existing account with the same email is signed in, so one person can use both a password and social login
- A new account follows the same rule as email signup: first account, invited email, or `ALLOW_SIGNUP=true`
- Accounts created through social login have no password until the user sets one from the account menu

## MCP server (AI assistant)

`mcp.js` is an MCP server over stdio. It uses the same storage as the app and needs no extra dependency.

Add it to Claude Code from the project folder (this repo already ships a `.mcp.json`):

```bash
claude mcp add litepost -- node mcp.js
```

In database mode put your account email in `.env.local` as `LITEPOST_USER`; your workspace roles are enforced.

Tools: `list_workspaces`, `list_requests`, `get_request`, `save_requests` (bulk insert), `delete_requests`, `get_folder`, `bulk_edit_headers` (set or remove headers on every request in a folder, optionally on folder-level headers), `find_replace`, `get_environments`, `set_env_vars`.

Every tool that changes data defaults to `dry_run: true` and only previews. The assistant must call it again with `dry_run: false` to write, so you can review the plan first.

## Features

### Requests
- Methods: GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS
- Query params, headers, with enable/disable toggles per row
- Body types: none, JSON, text, form (urlencoded), multipart (text fields)
- Auth: none, inherit, bearer, basic, API key (header or query)
- Requests are sent from the local server, so there are no CORS problems
- Copy the current request as a cURL command, or paste a cURL command into the URL field to fill the whole request (method, url, query, headers, body, bearer and basic auth)

### Workspaces
- One workspace per project, each with its own collections, environments and history
- Switch, create, rename and delete from the switcher at the top of the sidebar

### Collections
- Nested folders shown as a tree with icons, search by name, url or folder
- Folder level auth and headers are inherited by requests set to `inherit`
- Save, delete, collapse all folders

### Environments
- Edit environments as a table: variables are rows, environments are columns
- Use `<<NAME>>` or `{{NAME}}` in url, headers, params and body
- Copy values from another environment (fill empty or overwrite all)
- "Use this value in all environments" button on every cell
- Values of keys that look secret (token, password, key, ...) are masked, with a "Show secrets" toggle
- Warns about variables that are not defined before sending

### Response viewer
- Status code, time (ms) and size
- Pretty printed JSON, raw headers, and the request that was actually sent
- Copy body

### Stress test
- Press **Stress** next to cURL to fire the current request many times in parallel
- Run a fixed number of requests or keep going for a duration, with parallel workers and a per-request timeout
- Live sent / ok / failed counts, requests per second, p50 / p95 / p99 / max latency, status codes and errors, plus small charts of rate and latency
- Requests are fired by the Litepost server and are not saved to history; viewers cannot run it
- Limits, also shown next to each setting: 250 parallel, 20,000 requests or 300 s when self-hosted; 50 parallel, 2,000 requests or 45 s on Vercel (functions stop at 60 s)
- Only test servers you own or are allowed to load test

### Open in local
- The laptop button on a hosted Litepost opens `http://localhost:4321` in a new tab with the current request, unsaved edits included
- Litepost must already run on your computer (`npm start`), a web page cannot start it; when nothing answers, the command is shown
- Same database: the same workspace and saved request open. Another database: a standalone copy with variables, folder auth and headers filled in

### History
- Every sent request is stored locally in `workspace/.history.json` (latest 100)
- Each entry keeps url, method, headers, body, status code, response body (capped at 100 KB), headers, time and size
- Grouped by day; click an entry to restore the request and its saved response
- Delete one entry or clear everything

### UI
- Custom dropdowns, modals, menus, toasts and scrollbars (no native `select`, `confirm` or `alert`)
- Keyboard: arrows, Enter and Escape work in dropdowns and menus
- Built-in tutorial: the ? button at the top right walks through every part of the app step by step (arrows or Next / Back, Escape to leave)

## Keyboard shortcuts

| Shortcut               | Action         |
| ---------------------- | -------------- |
| `Cmd/Ctrl + Enter`     | Send request   |
| `Cmd/Ctrl + S`         | Save request   |

## Import from Hoppscotch, Postman and Insomnia

Click the import icon in the sidebar (collections and environments) or the **Import** button in the environment dialog. Pick one or more files; the format is detected automatically.

| Tool       | Export to pick                                   | What is imported                                         |
| ---------- | ------------------------------------------------ | -------------------------------------------------------- |
| Hoppscotch | `collections.json`, `environments.json`          | folders, requests, folder auth and headers, environments |
| Postman    | Collection v2.0 / v2.1 (JSON), Environment, Globals | folders, requests, auth, collection variables (as an environment), environments |
| Insomnia   | Export as **Insomnia v4 (JSON)**                 | folders, requests, auth, base and sub environments       |

- Params, headers and bodies (JSON, text, urlencoded, multipart, GraphQL as JSON) are kept
- Variables work as `{{VAR}}`; Insomnia `{{ _.var }}` is converted. Nested Insomnia environment values become dotted names (`a.b`)
- Folder level auth and headers are kept and inherited
- Auth types supported: none, inherit, bearer, basic, API key. OAuth2, digest, AWS and others are not supported yet and are set to none (the import summary tells you how many)
- Multipart file fields are skipped, scripts and tests are not imported
- Insomnia v5 (YAML) is not supported: export as v4 JSON instead
- Environments are merged into the current workspace. Importing again is safe: the same files are overwritten, nothing is duplicated
- On Vercel the upload limit is about 4 MB per file

## Export

Click the export icon in the sidebar (next to import). Exports always cover the current workspace:

- **Everything**, **Collections only** or **Environments only**: Litepost JSON. Importing the file again restores it, also into another workspace or instance
- **Postman collection (v2.1)**: requests, folders, folder auth, params, headers, bodies and auth. `<<VAR>>` becomes `{{VAR}}`. Folder level headers have no equivalent in Postman and are not exported

Exported files can contain tokens and passwords, keep them private.

## Sharing with a team

- **Database mode** (recommended): invite people to a workspace, everyone works on the same data
- **File mode**: commit `workspace/<name>/collections` to git (or point `WORKSPACE` to a shared repo). `environments.json` and `.history.json` are in `.gitignore` because they hold tokens

**Careful with secrets:** Exports from these tools often contain real tokens and passwords inside requests and folder settings, not only in environments. Move them into environment variables (`<<TOKEN>>`) before sharing collections.

## Security notes

- The server sends any request you ask it to. In file mode it is bound to localhost and has no login, so do not expose it
- In database mode every `/api/*` route needs a signed in user, and every workspace route checks membership and role. Signup is closed except for invited emails
- History stores the headers that were sent, including `Authorization` tokens, and environments store secrets in plain text in your database. Keep the database private and use a separate database project for Litepost
- Clear history from the History tab when needed

## Deploying

Serverless hosts such as Vercel have a read-only filesystem, so deploy in **database mode**: set `DATABASE_URL` (transaction pooler) and optionally `SESSION_SECRET`. Without `DATABASE_URL` the API refuses to run on Vercel. Request timeouts are limited by your plan (about 10 seconds by default on Hobby).

### Deploy your own

Litepost is meant to be a private instance: one person or team, their own database. If you want to use it, deploy your own copy instead of using someone else's:

1. Fork or clone this repo
2. Create a free Supabase project and copy the *transaction pooler* connection string (port 6543)
3. Import the repo into Vercel and set these environment variables: `DATABASE_URL`, `OWNER_EMAIL` (your email), optionally `SESSION_SECRET`, `GITHUB_*` / `GOOGLE_*`, `APP_URL`
4. Open your URL and sign up with `OWNER_EMAIL`, then invite teammates from *Workspace menu > Members*

How an instance stays private: every API route needs a login, signup is limited to `OWNER_EMAIL` and invited emails (unless you set `ALLOW_SIGNUP=true`), so strangers cannot create accounts or send requests through your server. Check your own Vercel and Supabase plan limits, free plans have usage caps.

## HTTP API

Used by the frontend. Send the workspace id in the `X-Workspace` header.

| Method | Path                | Purpose                                    |
| ------ | ------------------- | ------------------------------------------ |
| GET    | `/api/session`      | Current user and mode                      |
| POST   | `/api/signup` `/api/login` `/api/logout` | Accounts (database mode)      |
| GET/POST/PUT/DELETE | `/api/workspaces` | List, create, rename, delete workspaces |
| GET/PUT/DELETE | `/api/members` | Workspace members and roles (database mode) |
| GET    | `/api/load`         | Saved requests and folders in one call, `?env=1` adds environments |
| GET    | `/api/tree`         | All saved requests                         |
| PUT    | `/api/request`      | Save a request `{ path, data }`            |
| DELETE | `/api/request?path` | Delete a request                           |
| GET    | `/api/folders`      | Folder auth and headers                    |
| POST   | `/api/import`       | Import a Hoppscotch, Postman or Insomnia export |
| GET/PUT| `/api/env`          | Read or save environments                  |
| POST   | `/api/send`         | Send a request and record it in history    |
| POST   | `/api/stress`       | Stress test a request, streams ndjson progress lines |
| GET    | `/api/history`      | History list                               |
| GET    | `/api/history/:id`  | One history entry with full response       |
| DELETE | `/api/history`      | Clear history, or one entry with `?id=`    |

## Project structure

```
server.js        http server, api routes, accounts, request sender
store.js         picks the storage backend, loads .env
store-file.js    file storage (workspaces as folders)
store-pg.js      postgres storage (accounts, members, data)
importers.js     Hoppscotch, Postman and Insomnia import
mcp.js           MCP server for AI assistants
util.js          shared helpers
public/
  index.html     markup
  style.css      theme and components
  app.js         ui logic, state, dropdowns, modals, env editor
```

## Limits

- Response bodies larger than 5 MB (3 MB on Vercel) are truncated, history keeps 100 KB per body
- Request timeout is 30 seconds
- No scripts, tests, GraphQL, WebSocket or OAuth flows (yet)

## License

MIT

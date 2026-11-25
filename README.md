# litepost

A lightweight, local API client: a free alternative to Postman and Hoppscotch for people who do not want a heavy app or a paid workspace.

- Zero dependencies, needs only Node 18+
- Plain JS/HTML/CSS frontend, no build step
- Collections, environments and history are plain JSON files you own
- Imports Hoppscotch exports (collections and environments)
- GitHub-style dark and light theme (follows your system)

## Quick start

```bash
git clone git@github.com:willydocksha/litepost.git
cd litepost
npm start
# open http://localhost:4321
```

Options (environment variables):

| Variable    | Default       | What it does                                   |
| ----------- | ------------- | ---------------------------------------------- |
| `PORT`      | `4321`        | Port to listen on                              |
| `WORKSPACE` | `./workspace` | Folder that holds collections, envs and history |

Example: `PORT=5000 WORKSPACE=~/api-workspace npm start`

The server only listens on `127.0.0.1`, so it is not reachable from other machines.

## Features

### Requests
- Methods: GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS
- Query params, headers, with enable/disable toggles per row
- Body types: none, JSON, text, form (urlencoded), multipart (text fields)
- Auth: none, inherit, bearer, basic, API key (header or query)
- Requests are sent from the local server, so there are no CORS problems
- Copy the current request as a cURL command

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

### History
- Every sent request is stored locally in `workspace/.history.json` (latest 100)
- Each entry keeps url, method, headers, body, status code, response body (capped at 100 KB), headers, time and size
- Grouped by day; click an entry to restore the request and its saved response
- Delete one entry or clear everything

### UI
- Custom dropdowns, modals, menus, toasts and scrollbars (no native `select`, `confirm` or `alert`)
- Keyboard: arrows, Enter and Escape work in dropdowns and menus

## Keyboard shortcuts

| Shortcut               | Action         |
| ---------------------- | -------------- |
| `Cmd/Ctrl + Enter`     | Send request   |
| `Cmd/Ctrl + S`         | Save request   |

## Import from Hoppscotch

Click the import icon in the sidebar and pick the exported `collections.json` and/or `environments.json` (both at once is fine).

- Nested folders, requests, params, headers and bodies (JSON, text, urlencoded, multipart) are kept
- `<<VAR>>` variables work, environments are merged into `workspace/environments.json`
- Folder level auth and headers are kept and inherited
- Auth types supported: none, inherit, bearer, basic, API key. OAuth2, digest and AWS are not supported yet and are set to none (the import summary tells you how many)
- Multipart file fields are skipped (files cannot be exported), scripts are not imported
- Importing again is safe: the same files are overwritten, nothing is duplicated

## Workspace layout

Everything lives in the workspace folder as plain JSON:

```
workspace/
  collections/
    <folder>/<request>.json     one file per request
    <folder>/_folder.json       folder auth and headers (only when set)
  environments.json             active environment and all variables
  .history.json                 request history with responses
```

`environments.json` and `.history.json` are in `.gitignore` because they can hold tokens and passwords.

## Sharing collections with a team

Commit `workspace/collections` to git (or point `WORKSPACE` to a shared repo) and everyone gets the same collections. Keep secrets in environment variables (`<<TOKEN>>`), not inside requests.

**Careful with secrets:** Hoppscotch exports often contain real tokens and passwords inside requests and folder settings, not only in environments. Move them into environment variables before committing collections.

## Security notes

- litepost is built to run on your own machine. The server sends any request you ask it to, and exposes your collections, environments and history through its API
- Do not expose it to the internet or a shared network without adding authentication in front of it
- History stores the headers that were sent, including `Authorization` tokens. Clear it from the History tab when needed

## Deploying

The app writes collections, environments and history to the local disk. Serverless hosts such as Vercel have a read-only, temporary filesystem, so saved data will not persist there, and a public deployment would let anyone use your server to send requests. Use a host with a persistent disk and put authentication in front, or keep it local.

## HTTP API

Used by the frontend, handy for scripting.

| Method | Path                | Purpose                                    |
| ------ | ------------------- | ------------------------------------------ |
| GET    | `/api/tree`         | All saved requests                         |
| PUT    | `/api/request`      | Save a request `{ path, data }`            |
| DELETE | `/api/request?path` | Delete a request                           |
| GET    | `/api/folders`      | Folder auth and headers                    |
| POST   | `/api/import`       | Import a Hoppscotch export                 |
| GET/PUT| `/api/env`          | Read or save environments                  |
| POST   | `/api/send`         | Send a request and record it in history    |
| GET    | `/api/history`      | History list                               |
| GET    | `/api/history/:id`  | One history entry with full response       |
| DELETE | `/api/history`      | Clear history, or one entry with `?id=`    |

## Project structure

```
server.js        http server, api routes, request sender, history
importers.js     Hoppscotch import (collections and environments)
public/
  index.html     markup
  style.css      theme and components
  app.js         ui logic, state, dropdowns, modals, env editor
```

## Limits

- Response bodies larger than 5 MB are truncated, history keeps 100 KB per body
- Request timeout is 30 seconds
- No scripts, tests, GraphQL, WebSocket or OAuth flows (yet)

## License

MIT

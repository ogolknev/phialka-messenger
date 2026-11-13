# Phialka Messenger

A self-hosted messenger built around shareable plugins.

## Status

⚠️ **Early Development Stage**

The project is under active development. Many features are incomplete,
and the API may change without notice.

## Core Concept

Plugin system that allows users to share custom features with their contacts.
If someone sends content created by a plugin, the recipient can install it
to view and interact with that content.

## Tech Stack

- **Frontend:** Vue 3 + TypeScript + Vite
- **Backend:** Bun + Hono
- **Database:** SQLite / PostgreSQL
- **Realtime:** WebSocket

## Development

```bash
pnpm install
pnpm dev
```

The API listens on `http://127.0.0.1:8000`, and Vite serves the client on
`http://127.0.0.1:5173`. SQLite starts automatically and stores data in
`apps/server/data/phialka.sqlite`. Bun is installed with the server dependencies.

Register an account and sign in, then create a server and a channel.
The server owner can invite another registered user by their tag from the server
editing form. Members can read the channel history and exchange text messages.
Server and channel editing, invitations, and logo uploads require owner access.

To use PostgreSQL, create a database and set `DATABASE_URL` in
`apps/server/.env`, following `apps/server/.env.example`. Both adapters use
the same schema and queries. Migrations run on API startup. Each database keeps
its own data.

HTTP handles authentication, users, servers, channels, logos and message history.
`/ws` handles channel subscriptions and message sending and delivery.
The same connection notifies members about server and channel creation, updates,
logo changes, invitations and deletion. Clients refresh the directory and remove
deleted channels and their cached messages.
The client reconnects automatically and fetches missed messages from history.
Cookie sessions are HttpOnly and SameSite=Lax. Set `APP_ORIGIN` to the client
origin and `COOKIE_SECURE=true` when serving over HTTPS.

WebSocket connections and subscriptions are held in one API process. Run a
single API instance for message delivery to all connected clients.

[Testing instructions](docs/testing.md)

## License

MIT

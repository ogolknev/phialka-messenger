import { parse as parseCookie } from "hono/utils/cookie"
import { createApp, trustedOrigin } from "./app"
import { openDatabase } from "./db"
import { createRealtime, type SocketData } from "./realtime"
import { sessionHash, sessionUser } from "./service"
import process from "node:process"

const db = await openDatabase()
const realtime = createRealtime(db)
const app = createApp(db, realtime)
const server = Bun.serve<SocketData>({
  port: Number(process.env.PORT ?? 8000),
  hostname: process.env.HOST ?? "127.0.0.1",
  websocket: realtime.websocket,
  async fetch(request, server) {
    if (new URL(request.url).pathname !== "/ws") return app.fetch(request)
    if (!trustedOrigin(request)) return new Response("Untrusted origin", { status: 403 })
    const cookie = parseCookie(request.headers.get("cookie") ?? "").phialka_session
    const hash = sessionHash(cookie ?? "")
    try {
      await sessionUser(db, hash)
    } catch {
      return new Response("Sign in required", { status: 401 })
    }
    if (server.upgrade(request, { data: { sessionHash: hash, queue: Promise.resolve() } })) return
    return new Response("WebSocket upgrade required", { status: 426 })
  },
})
console.log(`Phialka API listening on ${server.url}`)
async function stop() {
  await server.stop(true)
  await db.close()
  process.exit(0)
}
process.on("SIGTERM", stop)
process.on("SIGINT", stop)

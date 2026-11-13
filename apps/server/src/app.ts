import { Hono } from "hono"
import { getCookie, setCookie, deleteCookie } from "hono/cookie"
import { bodyLimit } from "hono/body-limit"
import { HTTPException } from "hono/http-exception"
import { createHash } from "node:crypto"
import type { SQL } from "bun"
import type { createRealtime } from "./realtime"
import {
  parse,
  credentials,
  registration,
  serverInput,
  serverUpdate,
  channelInput,
  inviteInput,
  pageInteger,
} from "./validation"
import {
  requireServer,
  requireChannel,
  sessionUser,
  sessionHash,
  userView,
  withLogo,
  messageView,
} from "./service"

export function trustedOrigin(request: Request) {
  const origin = request.headers.get("origin")
  const allowed = process.env.APP_ORIGIN
    ? [process.env.APP_ORIGIN]
    : ["http://localhost:5173", "http://127.0.0.1:5173"]
  return !origin || origin === new URL(request.url).origin || allowed.includes(origin)
}

export function createApp(
  db: SQL,
  realtime: Pick<ReturnType<typeof createRealtime>, "notifyUser" | "notifyServer">,
) {
  const app = new Hono<{ Variables: { userId: string } }>()
  const cookieOptions = {
    httpOnly: true,
    sameSite: "Lax" as const,
    path: "/",
    secure: process.env.COOKIE_SECURE === "true",
    maxAge: 30 * 86400,
  }
  app.onError((error, c) => {
    if (error instanceof HTTPException) return c.json({ detail: error.message }, error.status)
    const databaseError = error as { code?: string; errno?: string | number }
    if (databaseError.errno === "23505" || databaseError.code === "SQLITE_CONSTRAINT_UNIQUE") {
      return c.json({ detail: "Already exists" }, 409)
    }
    if (databaseError.errno === "23503" || databaseError.code === "SQLITE_CONSTRAINT_FOREIGNKEY") {
      return c.json({ detail: "Related resource no longer exists" }, 409)
    }
    console.error(error)
    return c.json({ detail: "Internal server error" }, 500)
  })
  app.notFound((c) => c.json({ detail: "Not found" }, 404))
  app.use("*", bodyLimit({ maxSize: 6 * 1024 * 1024 }))
  app.use("*", async (c, next) => {
    if (c.req.method !== "GET" && !trustedOrigin(c.req.raw)) {
      throw new HTTPException(403, { message: "Untrusted origin" })
    }
    if (c.req.header("content-type")?.includes("application/json")) {
      try {
        await c.req.json()
      } catch {
        throw new HTTPException(400, { message: "Invalid JSON" })
      }
    }
    await next()
  })
  async function currentUser(c: Parameters<typeof getCookie>[0]) {
    return sessionUser(db, sessionHash(getCookie(c, "phialka_session") ?? ""))
  }
  async function startSession(c: Parameters<typeof getCookie>[0], userId: string) {
    const token = crypto.randomUUID() + crypto.randomUUID()
    const expires = new Date(Date.now() + cookieOptions.maxAge * 1000).toISOString()
    await db`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (${sessionHash(token)}, ${userId}, ${expires})`
    await db`DELETE FROM sessions WHERE expires_at <= ${new Date().toISOString()}`
    setCookie(c, "phialka_session", token, cookieOptions)
  }

  app.get("/", (c) => c.json({ status: "ok" }))
  app.post("/profile", async (c) => {
    const input = parse(registration, await c.req.json())
    const id = crypto.randomUUID()
    const hash = await Bun.password.hash(input.password, { algorithm: "argon2id" })
    const [user] = await db`
      INSERT INTO users (user_id, username, password_hash, name, tag, description, birthdate)
      VALUES (${id}, ${input.username}, ${hash}, ${input.name},
        ${input.tag ?? input.username}, ${input.description ?? null}, ${input.birthdate ?? null})
      RETURNING *
    `
    return c.json(userView(user), 201)
  })
  app.post("/auth", async (c) => {
    const input = parse(credentials, await c.req.json())
    const [user] = await db`SELECT * FROM users WHERE username = ${input.username}`
    if (!user || !(await Bun.password.verify(input.password, user.password_hash))) {
      throw new HTTPException(401, { message: "Incorrect username or password" })
    }
    await startSession(c, user.user_id)
    return c.json({ ok: true })
  })
  app.get("/auth/refresh", async (c) => {
    await currentUser(c)
    const token = getCookie(c, "phialka_session")!
    await db`UPDATE sessions SET expires_at = ${new Date(Date.now() + cookieOptions.maxAge * 1000).toISOString()}
      WHERE token_hash = ${sessionHash(token)}`
    setCookie(c, "phialka_session", token, cookieOptions)
    return c.json({ ok: true })
  })
  app.post("/auth/logout", async (c) => {
    await db`DELETE FROM sessions WHERE token_hash = ${sessionHash(getCookie(c, "phialka_session") ?? "")}`
    deleteCookie(c, "phialka_session", { path: "/" })
    return c.json({ ok: true })
  })
  app.get("/files/download/:id", async (c) => {
    const [file] =
      await db`SELECT data, mime_type FROM files WHERE download_id = ${c.req.param("id")}`
    if (!file) throw new HTTPException(404)
    return new Response(Buffer.from(file.data, "base64"), {
      headers: {
        "Content-Type": file.mime_type,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "public, max-age=86400",
      },
    })
  })
  app.use("*", async (c, next) => {
    c.set("userId", await currentUser(c))
    c.header("Cache-Control", "no-store")
    await next()
  })
  app.get("/profile", async (c) => {
    const [user] = await db`SELECT * FROM users WHERE user_id = ${c.get("userId")}`
    return c.json(userView(user))
  })
  app.get("/users/search", async (c) => {
    const prompt = (c.req.query("prompt") ?? "").trim().toLowerCase()
    if (!prompt) return c.json([])
    const pattern = "%" + prompt.replace(/[\\%_]/g, (character) => "\\" + character) + "%"
    const users = await db`
      SELECT * FROM users WHERE lower(username) LIKE ${pattern} ESCAPE ${"\\"}
        OR lower(tag) LIKE ${pattern} ESCAPE ${"\\"} OR lower(name) LIKE ${pattern} ESCAPE ${"\\"}
      ORDER BY CASE WHEN username = ${prompt} OR lower(tag) = ${prompt} THEN 0 ELSE 1 END, username
      LIMIT 30
    `
    return c.json(users.map(userView))
  })
  app.get("/users/:id", async (c) => {
    const [user] = await db`SELECT * FROM users WHERE user_id = ${c.req.param("id")}`
    if (!user) throw new HTTPException(404)
    return c.json(userView(user))
  })
  app.get("/servers", async (c) => {
    const servers =
      await db`SELECT s.* FROM servers s JOIN server_members m ON m.server_id = s.server_id
      WHERE m.user_id = ${c.get("userId")} ORDER BY s.created_at, s.server_id`
    return c.json(
      await Promise.all(servers.map((row: Record<string, unknown>) => withLogo(db, row))),
    )
  })
  app.post("/servers", async (c) => {
    const input = parse(serverInput, await c.req.json())
    const server = await db.begin(async (tx) => {
      const [row] =
        await tx`INSERT INTO servers (server_id, owner_id, title, description, created_at)
        VALUES (${crypto.randomUUID()}, ${c.get("userId")}, ${input.title}, ${input.description ?? null}, ${new Date().toISOString()})
        RETURNING *`
      await tx`INSERT INTO server_members (server_id, user_id) VALUES (${row.server_id}, ${c.get("userId")})`
      return row
    })
    await realtime.notifyServer(server.server_id)
    return c.json(await withLogo(db, server), 201)
  })
  app.patch("/servers/:id", async (c) => {
    await requireServer(db, c.req.param("id"), c.get("userId"), true)
    const input = parse(serverUpdate, await c.req.json())
    const [server] = await db`UPDATE servers SET title = COALESCE(${input.title ?? null}, title),
      description = CASE WHEN ${input.description !== undefined ? 1 : 0} = 1 THEN ${input.description ?? null} ELSE description END
      WHERE server_id = ${c.req.param("id")} RETURNING *`
    if (!server) throw new HTTPException(404, { message: "Server not found" })
    await realtime.notifyServer(server.server_id)
    return c.json(await withLogo(db, server))
  })
  app.delete("/servers/:id", async (c) => {
    const deleted = await db.begin(async (tx) => {
      await tx`UPDATE servers SET title = title WHERE server_id = ${c.req.param("id")}`
      const server = await requireServer(tx, c.req.param("id"), c.get("userId"), true)
      const members =
        await tx`SELECT user_id FROM server_members WHERE server_id = ${server.server_id}`
      const files = await tx`SELECT logo_id FROM servers WHERE server_id = ${c.req.param("id")}
        UNION SELECT logo_id FROM channels WHERE server_id = ${c.req.param("id")}`
      await tx`DELETE FROM servers WHERE server_id = ${c.req.param("id")}`
      for (const file of files) await tx`DELETE FROM files WHERE file_id = ${file.logo_id}`
      return { server, members }
    })
    for (const member of deleted.members) {
      await realtime.notifyUser(member.user_id, {
        type: "server_deleted",
        server_id: deleted.server.server_id,
        title: deleted.server.title,
      })
    }
    return c.json({ ok: true })
  })
  app.get("/servers/:id/getMembers", async (c) => {
    await requireServer(db, c.req.param("id"), c.get("userId"))
    const users = await db`SELECT u.* FROM users u JOIN server_members m ON m.user_id = u.user_id
      WHERE m.server_id = ${c.req.param("id")} ORDER BY u.name, u.user_id`
    return c.json(users.map(userView))
  })
  app.post("/servers/:id/invite", async (c) => {
    const input = parse(inviteInput, await c.req.json())
    const [user] = await db`SELECT user_id FROM users WHERE user_id = ${input.user_id}`
    if (!user) throw new HTTPException(404, { message: "User not found" })
    const { server, inserted } = await db.begin(async (tx) => {
      await tx`UPDATE servers SET title = title WHERE server_id = ${c.req.param("id")}`
      const server = await requireServer(tx, c.req.param("id"), c.get("userId"), true)
      const inserted = await tx`INSERT INTO server_members (server_id, user_id)
        VALUES (${server.server_id}, ${input.user_id}) ON CONFLICT DO NOTHING RETURNING server_id`
      return { server, inserted }
    })
    if (inserted.length) {
      await realtime.notifyUser(input.user_id, {
        type: "server_joined",
        server_id: server.server_id,
        title: server.title,
      })
      await realtime.notifyServer(server.server_id)
    }
    return c.json({ ok: true })
  })
  app.get("/servers/:id/getChannels", async (c) => {
    await requireServer(db, c.req.param("id"), c.get("userId"))
    const channels =
      await db`SELECT * FROM channels WHERE server_id = ${c.req.param("id")} ORDER BY created_at, channel_id`
    return c.json(
      await Promise.all(channels.map((row: Record<string, unknown>) => withLogo(db, row))),
    )
  })
  app.post("/channels", async (c) => {
    const input = parse(channelInput, await c.req.json())
    await requireServer(db, input.server_id, c.get("userId"), true)
    const [channel] =
      await db`INSERT INTO channels (channel_id, server_id, title, description, created_at)
      VALUES (${crypto.randomUUID()}, ${input.server_id}, ${input.title}, ${input.description ?? null}, ${new Date().toISOString()})
      RETURNING *`
    await realtime.notifyServer(channel.server_id)
    return c.json(await withLogo(db, channel), 201)
  })
  app.patch("/channels/:id", async (c) => {
    await requireChannel(db, c.req.param("id"), c.get("userId"), true)
    const input = parse(serverUpdate, await c.req.json())
    const [channel] = await db`UPDATE channels SET title = COALESCE(${input.title ?? null}, title),
      description = CASE WHEN ${input.description !== undefined ? 1 : 0} = 1 THEN ${input.description ?? null} ELSE description END
      WHERE channel_id = ${c.req.param("id")} RETURNING *`
    if (!channel) throw new HTTPException(404, { message: "Channel not found" })
    await realtime.notifyServer(channel.server_id)
    return c.json(await withLogo(db, channel))
  })
  app.delete("/channels/:id", async (c) => {
    const channel = await db.begin(async (tx) => {
      const channel = await requireChannel(tx, c.req.param("id"), c.get("userId"), true)
      await tx`DELETE FROM channels WHERE channel_id = ${channel.channel_id}`
      if (channel.logo_id) await tx`DELETE FROM files WHERE file_id = ${channel.logo_id}`
      return channel
    })
    await realtime.notifyServer(channel.server_id)
    return c.json({ ok: true })
  })
  for (const entity of ["servers", "channels"] as const) {
    app.put(`/${entity}/:id/logo`, async (c) => {
      const requireEntity = entity === "servers" ? requireServer : requireChannel
      const entityRow = await requireEntity(db, c.req.param("id"), c.get("userId"), true)
      const body = await c.req.parseBody()
      const logo = body.logo
      if (!(logo instanceof File) || logo.size === 0 || logo.size > 5 * 1024 * 1024) {
        throw new HTTPException(422, { message: "Logo must be an image up to 5 MB" })
      }
      const bytes = Buffer.from(await logo.arrayBuffer())
      const mime = imageType(bytes)
      if (!mime) throw new HTTPException(422, { message: "Use PNG, JPEG, GIF or WebP" })
      const fileId = crypto.randomUUID()
      await db.begin(async (tx) => {
        const previous = await requireEntity(tx, c.req.param("id"), c.get("userId"), true)
        await tx`INSERT INTO files (file_id, download_id, size, hash, mime_type, upload_at, data)
          VALUES (${fileId}, ${crypto.randomUUID()}, ${bytes.length}, ${createHash("sha256").update(bytes).digest("hex")},
            ${mime}, ${new Date().toISOString()}, ${bytes.toString("base64")})`
        const changed =
          entity === "servers"
            ? await tx`UPDATE servers SET logo_id = ${fileId} WHERE server_id = ${c.req.param("id")} RETURNING server_id`
            : await tx`UPDATE channels SET logo_id = ${fileId} WHERE channel_id = ${c.req.param("id")} RETURNING channel_id`
        if (!changed.length) throw new HTTPException(404, { message: "Resource not found" })
        if (previous.logo_id) await tx`DELETE FROM files WHERE file_id = ${previous.logo_id}`
      })
      await realtime.notifyServer(entityRow.server_id)
      return c.json({ ok: true })
    })
  }
  app.get("/channels/:id/messages", async (c) => {
    await requireChannel(db, c.req.param("id"), c.get("userId"))
    const count = pageInteger(c.req.query("count"), 30, 100)
    const sequence = pageInteger(c.req.query("sequence"), 0, 2147483647)
    const rows =
      c.req.query("sequence") === undefined
        ? await db`SELECT * FROM messages WHERE channel_id = ${c.req.param("id")} ORDER BY sequence DESC LIMIT ${count}`
        : await db`SELECT * FROM messages WHERE channel_id = ${c.req.param("id")} AND sequence >= ${sequence}
          ORDER BY sequence LIMIT ${count}`
    const messages = Array.from(rows, (row: Record<string, unknown>) => messageView(row))
    return c.json(messages.sort((a, b) => a.sequence - b.sequence))
  })
  return app
}

function imageType(bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    return "image/png"
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg"
  if (/^GIF8[79]a$/.test(bytes.subarray(0, 6).toString())) return "image/gif"
  if (bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP")
    return "image/webp"
  return null
}

import type { SQL } from "bun"
import type { ChannelMessage } from "@phialka/shared/realtime"
import { HTTPException } from "hono/http-exception"
import { createHash } from "node:crypto"

export type Database = SQL
export const sessionHash = (token: string) => createHash("sha256").update(token).digest("hex")

export async function sessionUser(db: Database, hash: string) {
  const [session] = await db`
    SELECT user_id FROM sessions WHERE token_hash = ${hash} AND expires_at > ${new Date().toISOString()}
  `
  if (!session) throw new HTTPException(401, { message: "Sign in required" })
  return session.user_id as string
}

export async function requireServer(db: Database, id: string, userId: string, owner = false) {
  const [server] = await db`
    SELECT s.* FROM servers s JOIN server_members m ON m.server_id = s.server_id
    WHERE s.server_id = ${id} AND m.user_id = ${userId}
  `
  if (!server) throw new HTTPException(404, { message: "Server not found" })
  if (owner && server.owner_id !== userId)
    throw new HTTPException(403, { message: "Owner permission required" })
  return server
}

export async function requireChannel(db: Database, id: string, userId: string, owner = false) {
  const [channel] = await db`SELECT * FROM channels WHERE channel_id = ${id}`
  if (!channel) throw new HTTPException(404, { message: "Channel not found" })
  await requireServer(db, channel.server_id, userId, owner)
  return channel
}

export function userView(user: Record<string, unknown>) {
  return {
    user_id: user.user_id as string,
    name: user.name as string,
    tag: user.tag as string,
    description: user.description as string | null,
    birthdate: user.birthdate as string | null,
    photo: null,
  }
}

export async function withLogo(db: Database, row: Record<string, unknown>) {
  const { logo_id, next_sequence: _, ...entity } = row
  const [logo] = logo_id
    ? await db`
    SELECT file_id, download_id, size, hash, mime_type, upload_at FROM files WHERE file_id = ${logo_id}
  `
    : []
  return { ...entity, logo: logo ?? null }
}

export function messageView(row: Record<string, unknown>): ChannelMessage {
  return {
    channel_id: row.channel_id as string,
    sequence: row.sequence as number,
    message: {
      message_id: row.message_id as string,
      author_id: row.author_id as string,
      content: row.content as string,
      created_at: row.created_at as string,
      attachments: [],
      reply_message_id: null,
      updated_at: null,
    },
  }
}

export async function createMessage(
  db: SQL,
  userId: string,
  channelId: string,
  content: string,
  requestId: string,
) {
  return db.begin(async (tx) => {
    await requireChannel(tx, channelId, userId)
    // Lock this channel before checking retries and allocating its sequence.
    await tx`UPDATE channels SET next_sequence = next_sequence WHERE channel_id = ${channelId}`
    const [existing] = await tx`SELECT * FROM messages
      WHERE channel_id = ${channelId} AND author_id = ${userId} AND request_id = ${requestId}`
    if (existing) return messageView(existing)
    const [counter] = await tx`
      UPDATE channels SET next_sequence = next_sequence + 1 WHERE channel_id = ${channelId}
      RETURNING next_sequence
    `
    if (!counter) throw new HTTPException(404, { message: "Channel not found" })
    const [message] = await tx`
      INSERT INTO messages (message_id, channel_id, author_id, content, request_id, sequence, created_at)
      VALUES (${crypto.randomUUID()}, ${channelId}, ${userId}, ${content}, ${requestId},
        ${counter.next_sequence}, ${new Date().toISOString()})
      RETURNING *
    `
    return messageView(message)
  })
}

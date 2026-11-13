import type { SQL, ServerWebSocket, WebSocketHandler } from "bun"
import type { ChannelMessage, ServerEvent } from "@phialka/shared/realtime"
import { HTTPException } from "hono/http-exception"
import { createMessage, requireChannel, sessionUser } from "./service"
import { parse, socketInput } from "./validation"

export interface SocketData {
  sessionHash: string
  channelId?: string
  queue: Promise<void>
}

export function createRealtime(db: SQL) {
  const sockets = new Set<ServerWebSocket<SocketData>>()
  function send(ws: ServerWebSocket<SocketData>, event: ServerEvent) {
    if (ws.readyState === 1) ws.send(JSON.stringify(event))
  }
  async function broadcast(message: ChannelMessage) {
    const sessions = await db`
      SELECT s.token_hash FROM sessions s JOIN server_members m ON m.user_id = s.user_id
      JOIN channels c ON c.server_id = m.server_id
      WHERE c.channel_id = ${message.channel_id} AND s.expires_at > ${new Date().toISOString()}
    `
    const allowed = new Set(sessions.map((row: { token_hash: string }) => row.token_hash))
    for (const socket of sockets) {
      if (socket.data.channelId === message.channel_id && allowed.has(socket.data.sessionHash)) {
        send(socket, { type: "message_created", data: message })
      }
    }
  }
  async function notifyUser(userId: string, event: ServerEvent) {
    const sessions = await db`
      SELECT token_hash FROM sessions
      WHERE user_id = ${userId} AND expires_at > ${new Date().toISOString()}
    `
    const allowed = new Set(sessions.map((row: { token_hash: string }) => row.token_hash))
    for (const socket of sockets) {
      if (allowed.has(socket.data.sessionHash)) send(socket, event)
    }
  }
  async function notifyServer(serverId: string) {
    const sessions = await db`
      SELECT s.token_hash FROM sessions s JOIN server_members m ON m.user_id = s.user_id
      WHERE m.server_id = ${serverId} AND s.expires_at > ${new Date().toISOString()}
    `
    const allowed = new Set(sessions.map((row: { token_hash: string }) => row.token_hash))
    for (const socket of sockets) {
      if (allowed.has(socket.data.sessionHash))
        send(socket, { type: "server_changed", server_id: serverId })
    }
  }
  async function handle(ws: ServerWebSocket<SocketData>, raw: string | Buffer) {
    let requestId: string | undefined
    try {
      let value: unknown
      try {
        value = JSON.parse(raw.toString())
      } catch {
        throw new HTTPException(400, { message: "Invalid JSON" })
      }
      if (
        value &&
        typeof value === "object" &&
        "request_id" in value &&
        typeof value.request_id === "string"
      ) {
        requestId = value.request_id.slice(0, 100)
      }
      const event = parse(socketInput, value)
      const userId = await sessionUser(db, ws.data.sessionHash)
      if (event.type === "unsubscribe") {
        ws.data.channelId = undefined
        send(ws, { type: "unsubscribed", request_id: event.request_id })
      } else if (event.type === "subscribe") {
        await requireChannel(db, event.channel_id, userId)
        ws.data.channelId = event.channel_id
        send(ws, { type: "subscribed", request_id: event.request_id, channel_id: event.channel_id })
      } else {
        const message = await createMessage(
          db,
          userId,
          event.channel_id,
          event.content,
          event.request_id,
        )
        send(ws, { type: "message_sent", request_id: event.request_id, data: message })
        await broadcast(message)
      }
    } catch (error) {
      const status = error instanceof HTTPException ? error.status : 500
      if (status === 500) console.error(error)
      send(ws, {
        type: "error",
        request_id: requestId,
        status,
        message: error instanceof HTTPException ? error.message : "Internal server error",
      })
      if (status === 401) ws.close(4001, "Session expired")
    }
  }
  const websocket: WebSocketHandler<SocketData> = {
    maxPayloadLength: 64 * 1024,
    idleTimeout: 60,
    sendPings: true,
    open(ws) {
      sockets.add(ws)
    },
    message(ws, raw) {
      ws.data.queue = ws.data.queue.then(() => handle(ws, raw))
    },
    close(ws) {
      sockets.delete(ws)
    },
  }
  return { websocket, notifyUser, notifyServer }
}

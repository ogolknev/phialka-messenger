import { afterAll, beforeAll, expect, it } from "vitest"
import { spawn, type ChildProcess } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import WebSocket from "ws"
import type { ClientEvent, ServerEvent } from "@phialka/shared/realtime"

let child: ChildProcess
let base: string
let directory: string
let alice: { cookie: string; id: string }
let bob: { cookie: string; id: string }
let outsider: { cookie: string; id: string }
let serverId: string
let channelId: string
const sockets: WebSocket[] = []
const suffix = crypto.randomUUID().slice(0, 8)

async function start() {
  child = spawn(
    fileURLToPath(new URL("../../node_modules/bun/bin/bun.exe", import.meta.url)),
    ["src/index.ts"],
    {
      cwd: fileURLToPath(new URL("../..", import.meta.url)),
      env: {
        ...process.env,
        PORT: "0",
        HOST: "127.0.0.1",
        DATABASE_URL: process.env.TEST_DATABASE_URL ?? `sqlite://${join(directory, "test.sqlite")}`,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  )
  base = await new Promise<string>((resolve, reject) => {
    let output = ""
    const timeout = setTimeout(
      () => reject(new Error("Server startup timed out: " + output)),
      10000,
    )
    child.stdout!.on("data", (chunk) => {
      output += chunk
      const url = output.match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0]
      if (url) {
        clearTimeout(timeout)
        resolve(url)
      }
    })
    child.stderr!.on("data", (chunk) => {
      output += chunk
    })
    child.once("exit", () => {
      clearTimeout(timeout)
      reject(new Error(output))
    })
    child.once("error", reject)
  })
}
async function stop() {
  if (child?.exitCode === null) {
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()))
    child.kill("SIGTERM")
    await exited
  }
}
async function request(path: string, cookie = "", method = "GET", body?: unknown, expected = 200) {
  const response = await fetch(new URL(path, base), {
    method,
    headers: {
      Cookie: cookie,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await response.json()
  expect(response.status, JSON.stringify(data)).toBe(expected)
  return { data, response }
}
async function account(name: string) {
  const username = name + suffix
  const { data } = await request(
    "/profile",
    "",
    "POST",
    { name, username, password: "test-password" },
    201,
  )
  const login = await request("/auth", "", "POST", { username, password: "test-password" })
  const cookie = login.response.headers.get("set-cookie")!.split(";")[0]
  return { cookie, id: data.user_id }
}
async function connect(cookie: string) {
  const ws = new WebSocket(base.replace("http:", "ws:") + "ws", { headers: { Cookie: cookie } })
  sockets.push(ws)
  const events: ServerEvent[] = []
  ws.on("message", (raw) => events.push(JSON.parse(raw.toString())))
  await new Promise<void>((resolve, reject) => {
    ws.once("open", resolve)
    ws.once("error", reject)
  })
  return {
    ws,
    events,
    send(event: ClientEvent) {
      ws.send(JSON.stringify(event))
    },
    async next(type: ServerEvent["type"]) {
      await expect.poll(() => events.some((event) => event.type === type)).toBe(true)
      return events.splice(
        events.findIndex((event) => event.type === type),
        1,
      )[0]
    },
  }
}

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "phialka-api-"))
  await start()
  alice = await account("alice")
  bob = await account("bob")
  outsider = await account("outsider")
  serverId = (await request("/servers", alice.cookie, "POST", { title: "Chat" }, 201)).data
    .server_id
  channelId = (
    await request("/channels", alice.cookie, "POST", { title: "General", server_id: serverId }, 201)
  ).data.channel_id
  await request(`/servers/${serverId}/invite`, alice.cookie, "POST", { user_id: bob.id })
}, 20000)
afterAll(async () => {
  for (const ws of sockets) ws.terminate()
  await stop()
  await rm(directory, { recursive: true, force: true })
})

it("validates credentials and scopes server management to its owner and members", async () => {
  await request("/profile", "", "GET", undefined, 401)
  await request(
    "/auth",
    "",
    "POST",
    { username: "alice" + suffix, password: "incorrect-password" },
    401,
  )
  await request(
    "/profile",
    "",
    "POST",
    { name: "Alice", username: "alice" + suffix, password: "test-password" },
    409,
  )
  await request("/servers", alice.cookie, "POST", { title: "" }, 422)
  const profile = (await request("/profile", alice.cookie)).data
  expect(profile).not.toHaveProperty("password_hash")
  expect(profile.user_id).toBe(alice.id)
  expect((await request("/users/search?prompt=bob" + suffix, alice.cookie)).data[0].user_id).toBe(
    bob.id,
  )
  expect((await request("/users/search?prompt=%25", alice.cookie)).data).toEqual([])
  await request(`/servers/${serverId}/getChannels`, outsider.cookie, "GET", undefined, 404)
  await request(`/channels/${channelId}/messages`, outsider.cookie, "GET", undefined, 404)
  await request(`/servers/${serverId}`, bob.cookie, "PATCH", { title: "Changed" }, 403)
  await request("/channels", bob.cookie, "POST", { title: "Private", server_id: serverId }, 403)
  await request(`/servers/${serverId}/invite`, bob.cookie, "POST", { user_id: outsider.id }, 403)
  // Repeated invitations preserve a single membership.
  await request(`/servers/${serverId}/invite`, alice.cookie, "POST", { user_id: bob.id })
  expect((await request(`/servers/${serverId}/getMembers`, bob.cookie)).data).toHaveLength(2)
})

it("notifies every active session of an invited user without a channel subscription", async () => {
  const recipient = await connect(bob.cookie)
  const secondTab = await connect(bob.cookie)
  const unrelated = await connect(outsider.cookie)
  const expiredLogin = await request("/auth", "", "POST", {
    username: "bob" + suffix,
    password: "test-password",
  })
  const expiredCookie = expiredLogin.response.headers.get("set-cookie")!.split(";")[0]
  const expired = await connect(expiredCookie)
  await request("/auth/logout", expiredCookie, "POST")
  const id = (await request("/servers", alice.cookie, "POST", { title: "New invitation" }, 201))
    .data.server_id
  await request(`/servers/${id}/invite`, alice.cookie, "POST", { user_id: bob.id })
  const expected = { type: "server_joined", server_id: id, title: "New invitation" }
  expect(await recipient.next("server_joined")).toEqual(expected)
  expect(await secondTab.next("server_joined")).toEqual(expected)
  expect((await request("/servers", bob.cookie)).data).toEqual(
    expect.arrayContaining([expect.objectContaining({ server_id: id })]),
  )
  await request(`/servers/${id}/invite`, alice.cookie, "POST", { user_id: bob.id })
  expect(recipient.events.filter((event) => event.type === expected.type)).toEqual([])
  expect(secondTab.events.filter((event) => event.type === expected.type)).toEqual([])
  expect(unrelated.events.filter((event) => event.type === expected.type)).toEqual([])
  expect(expired.events.filter((event) => event.type === expected.type)).toEqual([])
  await request(`/servers/${id}`, alice.cookie, "DELETE")
})

it("edits servers and channels, persists logos, and cascades deletion", async () => {
  const id = (await request("/servers", alice.cookie, "POST", { title: "Temporary" }, 201)).data
    .server_id
  const channel = (
    await request("/channels", alice.cookie, "POST", { server_id: id, title: "Temporary" }, 201)
  ).data.channel_id
  expect(
    (await request(`/servers/${id}`, alice.cookie, "PATCH", { title: "Updated" })).data.title,
  ).toBe("Updated")
  expect(
    (await request(`/channels/${channel}`, alice.cookie, "PATCH", { title: "Updated channel" }))
      .data.title,
  ).toBe("Updated channel")
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
    "base64",
  )
  for (const path of [`/servers/${id}`, `/channels/${channel}`]) {
    const form = new FormData()
    form.append("logo", new Blob([png], { type: "image/png" }), "pixel.png")
    const response = await fetch(new URL(path + "/logo", base), {
      method: "PUT",
      headers: { Cookie: alice.cookie },
      body: form,
    })
    expect(response.status).toBe(200)
  }
  const servers = (await request("/servers", alice.cookie)).data
  const logo = servers.find((server: { server_id: string }) => server.server_id === id).logo
  const downloaded = await fetch(new URL("/files/download/" + logo.download_id, base))
  expect(Buffer.from(await downloaded.arrayBuffer())).toEqual(png)
  await request(`/servers/${id}`, alice.cookie, "DELETE")
  await request(`/channels/${channel}/messages`, alice.cookie, "GET", undefined, 404)
  expect((await fetch(new URL("/files/download/" + logo.download_id, base))).status).toBe(404)
})

it("pushes server and channel changes and deletion to members across all sessions", async () => {
  const owner = await connect(alice.cookie)
  const unrelated = await connect(outsider.cookie)
  const id = (await request("/servers", alice.cookie, "POST", { title: "Live directory" }, 201))
    .data.server_id
  expect(await owner.next("server_changed")).toMatchObject({ server_id: id })
  await request(`/servers/${id}/invite`, alice.cookie, "POST", { user_id: bob.id })
  await owner.next("server_changed")
  const member = await connect(bob.cookie)
  const secondTab = await connect(bob.cookie)
  async function changed() {
    for (const client of [owner, member, secondTab]) {
      expect(await client.next("server_changed")).toMatchObject({ server_id: id })
    }
  }
  await request(`/servers/${id}`, alice.cookie, "PATCH", { title: "Renamed server" })
  await changed()
  const channel = (
    await request("/channels", alice.cookie, "POST", { server_id: id, title: "Live channel" }, 201)
  ).data.channel_id
  await changed()
  await request(`/channels/${channel}`, alice.cookie, "PATCH", { title: "Renamed channel" })
  await changed()
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
    "base64",
  )
  for (const path of [`/servers/${id}`, `/channels/${channel}`]) {
    const form = new FormData()
    form.append("logo", new Blob([png], { type: "image/png" }), "pixel.png")
    expect(
      (
        await fetch(new URL(path + "/logo", base), {
          method: "PUT",
          headers: { Cookie: alice.cookie },
          body: form,
        })
      ).status,
    ).toBe(200)
    await changed()
  }
  await request(`/channels/${channel}`, bob.cookie, "DELETE", undefined, 403)
  await request(`/channels/${channel}`, alice.cookie, "DELETE")
  await changed()
  expect((await request(`/servers/${id}/getChannels`, bob.cookie)).data).toEqual([])
  member.send({
    type: "send_message",
    request_id: "deleted-channel",
    channel_id: channel,
    content: "gone",
  })
  expect(await member.next("error")).toMatchObject({ status: 404 })
  const expiredLogin = await request("/auth", "", "POST", {
    username: "bob" + suffix,
    password: "test-password",
  })
  const expiredCookie = expiredLogin.response.headers.get("set-cookie")!.split(";")[0]
  const expired = await connect(expiredCookie)
  await request("/auth/logout", expiredCookie, "POST")
  await request(`/servers/${id}`, alice.cookie, "DELETE")
  for (const client of [owner, member, secondTab]) {
    expect(await client.next("server_deleted")).toEqual({
      type: "server_deleted",
      server_id: id,
      title: "Renamed server",
    })
  }
  expect(
    (await request("/servers", bob.cookie)).data.some(
      (server: { server_id: string }) => server.server_id === id,
    ),
  ).toBe(false)
  expect(unrelated.events).toEqual([])
  expect(expired.events).toEqual([])
})

it("delivers persisted messages over WebSocket, deduplicates retries, and paginates history after restart", async () => {
  const sender = await connect(alice.cookie)
  const recipient = await connect(bob.cookie)
  recipient.send({ type: "subscribe", request_id: "subscribe", channel_id: channelId })
  await recipient.next("subscribed")
  sender.send({
    type: "send_message",
    request_id: "first",
    channel_id: channelId,
    content: "Hello Bob",
  })
  const confirmation = await sender.next("message_sent")
  const delivered = await recipient.next("message_created")
  expect(delivered).toMatchObject({
    data: { sequence: 1, message: { content: "Hello Bob", author_id: alice.id } },
  })
  sender.send({
    type: "send_message",
    request_id: "first",
    channel_id: channelId,
    content: "Hello Bob",
  })
  expect(await sender.next("message_sent")).toEqual(confirmation)
  sender.send({ type: "send_message", request_id: "empty", channel_id: channelId, content: " " })
  expect(await sender.next("error")).toMatchObject({ status: 422 })
  const intruder = await connect(outsider.cookie)
  intruder.send({ type: "subscribe", request_id: "private", channel_id: channelId })
  expect(await intruder.next("error")).toMatchObject({ status: 404 })
  intruder.send({
    type: "send_message",
    request_id: "private-send",
    channel_id: channelId,
    content: "Intrusion",
  })
  expect(await intruder.next("error")).toMatchObject({ status: 404 })
  const otherSender = await connect(bob.cookie)
  for (let index = 0; index < 34; index++) {
    const client = index % 2 ? sender : otherSender
    client.send({
      type: "send_message",
      request_id: String(index),
      channel_id: channelId,
      content: "Message " + index,
    })
  }
  await expect
    .poll(
      async () =>
        (await request(`/channels/${channelId}/messages?count=100`, bob.cookie)).data.length,
    )
    .toBe(35)
  const latest = (await request(`/channels/${channelId}/messages?count=30`, bob.cookie)).data
  expect(latest.map((message: { sequence: number }) => message.sequence)).toEqual(
    Array.from({ length: 30 }, (_, index) => index + 6),
  )
  const older = (await request(`/channels/${channelId}/messages?sequence=1&count=5`, bob.cookie))
    .data
  expect(older.map((message: { sequence: number }) => message.sequence)).toEqual([1, 2, 3, 4, 5])
  await request(`/channels/${channelId}/messages?count=-1`, bob.cookie, "GET", undefined, 422)
  for (const ws of sockets) ws.terminate()
  await stop()
  await start()
  expect((await request("/profile", bob.cookie)).data.user_id).toBe(bob.id)
  expect(
    (await request(`/channels/${channelId}/messages?count=100`, bob.cookie)).data,
  ).toHaveLength(35)
}, 20000)

it("revokes a logged-out session for HTTP and existing WebSocket connections", async () => {
  const client = await connect(bob.cookie)
  await request("/auth/logout", bob.cookie, "POST")
  await request("/auth/refresh", bob.cookie, "GET", undefined, 401)
  client.send({ type: "subscribe", request_id: "expired", channel_id: channelId })
  expect(await client.next("error")).toMatchObject({ status: 401 })
})

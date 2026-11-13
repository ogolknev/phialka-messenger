import { createPinia, setActivePinia } from "pinia"
import { expect, it, vi } from "vitest"
import type { Message } from "@/entities/message/@x/channel"
import { getChannelMessages } from "../../api"
import { useChannelMessagesStore } from "../channel-messages-store"

vi.mock("../../api", () => ({ getChannelMessages: vi.fn() }))

function message(channelId: string, sequence: number): Message {
  return {
    id: String(sequence),
    sequence,
    authorId: "user",
    channelId,
    attachments: [],
    createdAt: null,
    updatedAt: null,
  }
}

it("keeps other channels cached when merging overlapping message pages", async () => {
  setActivePinia(createPinia())
  const store = useChannelMessagesStore()
  const fetchPage = vi.mocked(getChannelMessages)
  fetchPage.mockResolvedValueOnce([message("a", 32), message("a", 31)])
  await store.loadMessages("a")
  fetchPage.mockResolvedValueOnce([message("b", 9)])
  await store.loadMessages("b")
  const otherChannel = store.messages.b

  fetchPage.mockResolvedValueOnce([message("a", 31), message("a", 30)])
  await store.loadOldMessages("a")
  expect(fetchPage).toHaveBeenLastCalledWith({
    channelId: "a",
    pagination: { sequence: 1, count: 30 },
  })
  fetchPage.mockResolvedValueOnce([message("a", 33)])
  await store.loadNewMessages("a")
  expect(fetchPage).toHaveBeenLastCalledWith({
    channelId: "a",
    pagination: { sequence: 33, count: 30 },
  })
  expect(store.messages.a?.map((item) => item.sequence)).toEqual([30, 31, 32, 33])
  expect(store.messages.b).toBe(otherChannel)
  expect(store.lastMessages.a?.sequence).toBe(33)

  fetchPage.mockResolvedValueOnce([])
  await store.loadMessages("a")
  expect(store.messages.a).toEqual([])
  expect(store.lastMessages.a).toBeUndefined()
  expect(store.messages.b).toBe(otherChannel)
  store.resetMessages()
  expect(store.messages).toEqual({})
  expect(store.lastMessages).toEqual({})
})

it("preserves live messages received while the initial history is loading", async () => {
  setActivePinia(createPinia())
  const store = useChannelMessagesStore()
  vi.mocked(getChannelMessages).mockImplementationOnce(async () => {
    store.receiveMessage(message("a", 2))
    return [message("a", 1)]
  })
  await store.loadMessages("a")
  expect(store.messages.a?.map((item) => item.sequence)).toEqual([1, 2])
})

it("fetches every missed page when a live message arrives during reconnection", async () => {
  setActivePinia(createPinia())
  const store = useChannelMessagesStore()
  store.receiveMessage(message("a", 1))
  const page = (start: number, count: number) =>
    Array.from({ length: count }, (_, index) => message("a", start + index))
  vi.mocked(getChannelMessages)
    .mockImplementationOnce(async () => {
      store.receiveMessage(message("a", 80))
      return page(2, 30)
    })
    .mockResolvedValueOnce(page(32, 30))
    .mockResolvedValueOnce(page(62, 18))
  await store.syncMessages("a")
  expect(store.messages.a?.map((item) => item.sequence)).toEqual(
    Array.from({ length: 80 }, (_, index) => index + 1),
  )
})

it.each(["loadMessages", "loadOldMessages", "loadNewMessages", "syncMessages"] as const)(
  "discards an in-flight %s response after its channel is removed",
  async (action) => {
    setActivePinia(createPinia())
    const store = useChannelMessagesStore()
    store.receiveMessage(message("a", 32))
    let resolvePage!: (messages: Message[]) => void
    vi.mocked(getChannelMessages).mockReturnValueOnce(
      new Promise((resolve) => {
        resolvePage = resolve
      }),
    )
    const loading = store[action]("a")
    store.removeChannelMessages("a")
    resolvePage([message("a", 31)])
    await loading
    expect(store.messages.a).toBeUndefined()
    expect(store.lastMessages.a).toBeUndefined()
  },
)

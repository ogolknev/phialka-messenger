import { createPinia, setActivePinia } from "pinia"
import { expect, it, vi } from "vitest"
import { getChannels } from "../../api"
import type { Channel } from "../channel"
import { useChannelStore } from "../channel-store"

vi.mock("../../api", () => ({ getChannels: vi.fn() }))

function channel(serverId: string): Channel {
  return {
    id: serverId + "-channel",
    serverId,
    name: serverId,
    description: "",
    photo: null,
    createdAt: "",
  }
}

it("removes cached channels of deleted servers when the directory is refreshed", async () => {
  setActivePinia(createPinia())
  const store = useChannelStore()
  vi.mocked(getChannels)
    .mockResolvedValueOnce([channel("a")])
    .mockResolvedValueOnce([channel("b")])
    .mockResolvedValueOnce([channel("b")])
  await store.updateChannels(["a", "b"])
  await store.updateChannels(["b"])
  expect(store.channelsMap.a).toBeUndefined()
  expect(store.channels).toEqual([channel("b")])
})

it("does not restore a removed server from an in-flight channel response", async () => {
  setActivePinia(createPinia())
  const store = useChannelStore()
  vi.mocked(getChannels).mockResolvedValueOnce([channel("a")])
  await store.updateChannels(["a"])
  let resolvePage!: (channels: Channel[]) => void
  vi.mocked(getChannels).mockReturnValueOnce(
    new Promise((resolve) => {
      resolvePage = resolve
    }),
  )
  const loading = store.updateChannels(["a"])
  await store.updateChannels([])
  resolvePage([channel("a")])
  await loading
  expect(store.channelsMap).toEqual({})
})

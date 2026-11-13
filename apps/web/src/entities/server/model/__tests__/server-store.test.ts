import { createPinia, setActivePinia } from "pinia"
import { expect, it, vi } from "vitest"
import { getServers } from "../../api/get-servers"
import type { Server } from "../server"
import { useServerStore } from "../server-store"

vi.mock("../../api/get-servers", () => ({ getServers: vi.fn() }))

function server(id: string): Server {
  return { id, ownerId: "owner", name: id, description: "", photo: null, createdAt: null }
}

it("refreshes again when an invitation arrives during an existing server request", async () => {
  setActivePinia(createPinia())
  const store = useServerStore()
  let resolveInitial!: (servers: Server[]) => void
  vi.mocked(getServers)
    .mockReturnValueOnce(
      new Promise((resolve) => {
        resolveInitial = resolve
      }),
    )
    .mockResolvedValueOnce([server("initial"), server("invited")])

  const initial = store.updateServers()
  const invitation = store.updateServers()
  await vi.waitFor(() => expect(getServers).toHaveBeenCalledTimes(1))
  resolveInitial([server("initial")])
  await Promise.all([initial, invitation])

  expect(store.servers.map((item) => item.id)).toEqual(["initial", "invited"])
})

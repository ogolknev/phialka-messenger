import { defineStore } from "pinia"
import { computed, ref } from "vue"
import type { Server } from "./server"
import { getServers } from "../api/get-servers"
import { HTTPError } from "@/shared"

export const useServerStore = defineStore("server", () => {
  const servers = ref<Server[]>([])
  const selectedId = ref<string | null>(null)
  const selectedServer = computed(() => getServerById(selectedId.value ?? ""))

  function resetServers() {
    servers.value = []
  }

  function resetSelectedId() {
    selectedId.value = null
  }

  let updateQueue = Promise.resolve()
  function updateServers() {
    const update = updateQueue.then(async () => {
      try {
        servers.value = await getServers()
      } catch (error) {
        if (error instanceof HTTPError) console.warn(error.message)
        else throw error
      }
    })
    updateQueue = update.catch(() => {})
    return update
  }

  function selectServer(serverId: string) {
    selectedId.value = serverId
  }

  function getServerById(serverId: string) {
    return servers.value.find((server) => server.id === serverId)
  }

  return {
    servers,
    selectedId,
    selectedServer,
    resetServers,
    resetSelectedId,
    updateServers,
    selectServer,
    getServerById,
  }
})

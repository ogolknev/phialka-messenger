import { defineStore } from "pinia"
import { computed, ref } from "vue"
import { getChannels } from "../api"
import { HTTPError } from "@/shared"
import type { Channel } from "./channel"

export const useChannelStore = defineStore("channel", () => {
  const channelsMap = ref<{ [serverId: string]: Channel[] }>({})
  const channels = computed(getChannelsList)
  const loadingMap = ref<{ [serverId: string]: boolean }>({})
  const abortControllerMap = new Map<string, AbortController | null>()
  const selectedId = ref<string | null>(null)
  const selectedChannel = computed(() => getChannelById(selectedId.value ?? ""))

  function resetChannelsMap() {
    channelsMap.value = {}
  }

  function resetSelectedId() {
    selectedId.value = null
  }

  async function updateChannels(serverIds: string[]) {
    for (const serverId of Object.keys(channelsMap.value)) {
      if (!serverIds.includes(serverId)) {
        abortControllerMap.get(serverId)?.abort()
        abortControllerMap.delete(serverId)
        delete channelsMap.value[serverId]
        delete loadingMap.value[serverId]
      }
    }
    for (const serverId of serverIds) {
      await updateServerChannels(serverId)
    }
  }

  async function updateServerChannels(serverId: string) {
    abortControllerMap.get(serverId)?.abort()
    const controller = new AbortController()
    abortControllerMap.set(serverId, controller)
    loadingMap.value[serverId] = true
    try {
      const received = await getChannels({ serverId }, { signal: controller.signal })
      if (!controller.signal.aborted) channelsMap.value[serverId] = received
    } catch (err) {
      if (controller.signal.aborted) return
      if (err instanceof HTTPError && err.status === 404) delete channelsMap.value[serverId]
      else if (err instanceof HTTPError) console.warn(err.message)
      else throw err
    } finally {
      if (abortControllerMap.get(serverId) === controller) {
        abortControllerMap.delete(serverId)
        loadingMap.value[serverId] = false
      }
    }
  }

  function selectChannel(channelId: string) {
    selectedId.value = channelId
  }

  function getChannelById(channelId: string) {
    return channels.value.find((channel) => channel.id === channelId)
  }

  function getChannelsList() {
    return Object.values(channelsMap.value).flat()
  }

  return {
    channels,
    channelsMap,
    selectedId,
    selectedChannel,
    loadingMap,
    resetChannelsMap,
    resetSelectedId,
    updateChannels,
    selectChannel,
    getChannelById,
  }
})

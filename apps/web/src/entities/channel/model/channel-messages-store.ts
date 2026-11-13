import type { Message } from "@/entities/message/@x/channel"
import { defineStore } from "pinia"
import { reactive } from "vue"
import { getChannelMessages } from "../api"
import { HTTPError } from "@/shared"

export const useChannelMessagesStore = defineStore("channel-messages", () => {
  const messages = reactive<Record<string, Message[]>>({})
  const lastMessages = reactive<Record<string, Message | undefined>>({})
  const channelVersions = new Map<string, number>()
  const LOAD_COUNT = 30

  function resetMessages() {
    for (const channelId in messages) {
      removeChannelMessages(channelId)
    }
  }

  function removeChannelMessages(channelId: string) {
    channelVersions.set(channelId, (channelVersions.get(channelId) ?? 0) + 1)
    delete messages[channelId]
    delete lastMessages[channelId]
  }

  async function requestPage(parameters: Parameters<typeof getChannelMessages>[0]) {
    const channelId = parameters.channelId
    const version = channelVersions.get(channelId) ?? 0
    try {
      const page = await getChannelMessages(parameters)
      return { page, version }
    } catch (error) {
      if (error instanceof HTTPError && error.status === 404) {
        removeChannelMessages(channelId)
        return
      }
      if (version === (channelVersions.get(channelId) ?? 0)) throw error
    }
  }

  const isLoadMessagesRunning = reactive<{ [channelId: string]: boolean }>({})
  async function loadMessages(channelId: string) {
    if (isLoadMessagesRunning[channelId]) return
    isLoadMessagesRunning[channelId] = true
    const previousIds = new Set(messages[channelId]?.map((message) => message.id))

    try {
      const response = await requestPage({
        channelId,
        pagination: { count: LOAD_COUNT },
      })
      if (!response || response.version !== (channelVersions.get(channelId) ?? 0)) return

      const arrived = messages[channelId]?.filter((message) => !previousIds.has(message.id)) ?? []
      storePage(channelId, [], [...response.page, ...arrived])
    } finally {
      isLoadMessagesRunning[channelId] = false
    }
  }

  const isLoadOldMessagesRunning = reactive<{ [channelId: string]: boolean }>({})
  async function loadOldMessages(channelId: string) {
    if (isLoadOldMessagesRunning[channelId]) return
    isLoadOldMessagesRunning[channelId] = true

    try {
      const firstMessage = messages[channelId]?.[0]
      if (!firstMessage) return

      const sequence = Math.max(firstMessage.sequence - LOAD_COUNT, 0)
      const count = firstMessage.sequence - sequence
      if (!count) return
      const response = await requestPage({
        channelId,
        pagination: { sequence, count },
      })
      if (!response || response.version !== (channelVersions.get(channelId) ?? 0)) return

      storePage(channelId, messages[channelId] ?? [], response.page)
    } finally {
      isLoadOldMessagesRunning[channelId] = false
    }
  }

  const isLoadNewMessagesRunning = reactive<{ [channelId: string]: boolean }>({})
  async function loadNewMessages(channelId: string) {
    if (isLoadNewMessagesRunning[channelId]) return
    isLoadNewMessagesRunning[channelId] = true

    try {
      const lastMessage = lastMessages[channelId]
      const sequence = lastMessage ? lastMessage.sequence + 1 : undefined
      const count = LOAD_COUNT
      const response = await requestPage({
        channelId,
        pagination: { sequence, count },
      })
      if (!response || response.version !== (channelVersions.get(channelId) ?? 0)) return

      storePage(channelId, messages[channelId] ?? [], response.page)
      return response.page.length
    } finally {
      isLoadNewMessagesRunning[channelId] = false
    }
  }

  function storePage(channelId: string, existing: Message[], incoming: Message[]) {
    let sorted = existing
    if (incoming.length) {
      const byId = new Map(existing.map((message) => [message.id, message]))
      for (const message of incoming) {
        if (!byId.has(message.id)) byId.set(message.id, message)
      }
      if (byId.size !== existing.length) {
        sorted = Array.from(byId.values()).sort((a, b) => a.sequence - b.sequence)
      }
    }
    messages[channelId] = sorted
    lastMessages[channelId] = sorted[sorted.length - 1]
  }

  function receiveMessage(message: Message) {
    storePage(message.channelId, messages[message.channelId] ?? [], [message])
  }

  async function syncMessages(channelId: string) {
    if (!messages[channelId]) {
      await loadMessages(channelId)
      return
    }
    let sequence = (lastMessages[channelId]?.sequence ?? 0) + 1
    let page: Message[]
    do {
      const received = await requestPage({ channelId, pagination: { sequence, count: LOAD_COUNT } })
      if (!received || received.version !== (channelVersions.get(channelId) ?? 0)) return
      page = received.page
      storePage(channelId, messages[channelId] ?? [], page)
      sequence = (page[page.length - 1]?.sequence ?? sequence - 1) + 1
    } while (page.length === LOAD_COUNT)
  }

  return {
    messages,
    lastMessages,
    isLoadMessagesRunning,
    isLoadOldMessagesRunning,
    isLoadNewMessagesRunning,
    resetMessages,
    removeChannelMessages,
    loadMessages,
    loadOldMessages,
    loadNewMessages,
    receiveMessage,
    syncMessages,
  }
})

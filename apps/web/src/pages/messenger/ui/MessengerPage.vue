<template>
  <div class="grid h-full grid-cols-[auto_1fr_3fr] gap-2">
    <div ref="server-panel" class="grid grid-rows-[auto_minmax(0,1fr)] gap-2 overflow-hidden">
      <UIButton
        aria-label="Создать сервер"
        class="text-xl"
        icon="lucide:plus"
        color="primary"
        variant="outline"
        to="/server/create"></UIButton>

      <div class="scrollbar-hidden flex flex-col gap-1 overflow-auto scroll-smooth">
        <template v-for="server in serverStore.servers" :key="server.id">
          <ServerBubble class="size-12" :server></ServerBubble>
        </template>
      </div>
    </div>

    <div ref="chat-list-panel" class="scrollbar-hidden relative overflow-hidden">
      <div class="card scrollbar-hidden h-full overflow-auto scroll-smooth bg-neutral-900 p-2">
        <template v-if="serverStore.selectedId">
          <template
            v-for="(channel, index) in channelStore.channelsMap[serverStore.selectedId]"
            :key="channel.id">
            <ChannelCard
              class="w-full overflow-hidden"
              :class="[
                index === 0 ? 'rounded-t-lg' : '',
                index === channelStore.channels.length - 1 ? 'rounded-b-lg' : '',
              ]"
              :channel></ChannelCard>

            <div
              v-if="index !== channelStore.channels.length - 1"
              class="my-2 h-px bg-neutral-800"></div>
          </template>
        </template>
      </div>

      <UIButton
        aria-label="Создать канал"
        v-if="serverStore.selectedId"
        class="absolute right-1 bottom-1 p-3"
        icon="lucide:pen"
        color="primary"
        @click="() => router.push(`/server/${serverStore.selectedId}/channel/create`)"></UIButton>
    </div>

    <div class="chat grid grid-rows-[auto_1fr_auto] gap-2 overflow-hidden">
      <header
        class="card grid h-12 grid-cols-[auto_1fr_auto] items-center gap-2 bg-neutral-900 px-2">
        <UIImage
          class="aspect-square size-8"
          :src="channelStore.selectedChannel?.photo?.url"></UIImage>
        <span class="h-8">
          {{ status || channelStore.selectedChannel?.name || "Выбери канал" }}
        </span>
        <UIButton class="text-sm" icon="lucide:x" color="error" variant="soft"></UIButton>
      </header>
      <div class="overflow-hidden">
        <UIInfiniteScroll
          v-if="channelStore.selectedId"
          :key="channelStore.selectedId"
          class="h-full"
          :load-start-data="loadOldMessages"
          :no-more-start-data="noMoreOldMessages"
          :no-more-end-data="true">
          <div class="flex flex-col gap-2 overflow-hidden w-9/10 mx-auto">
            <template
              v-for="message in channelMessagesStore.messages[channelStore.selectedId ?? '']"
              :key="message.id">
              <MessageBubble
                class="size-fit max-w-1/2"
                :class="
                  message.authorId === profileStore.profile?.id ? 'ml-auto flex-row-reverse' : ''
                "
                :message></MessageBubble>
            </template>
          </div>
        </UIInfiniteScroll>
      </div>
      <footer
        class="card grid grid-cols-[auto_1fr_auto] grid-rows-[1fr] items-start gap-2 bg-neutral-900 p-2">
        <UIButton class="p-3.5 text-sm" icon="lucide:paperclip" variant="soft"></UIButton>

        <UITextarea v-model="newMessageText" :max-rows="5" color="primary"></UITextarea>

        <UIButton
          aria-label="Отправить сообщение"
          class="p-3.5 text-sm"
          icon="lucide:send-horizontal"
          variant="soft"
          color="primary"
          :disabled="sending || !channelStore.selectedId"
          @click="sendMessage"></UIButton>
      </footer>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue"
import {
  ChannelCard,
  MessageBubble,
  ServerBubble,
  useChannelStore,
  useProfileStore,
  useServerStore,
} from "@/entities"
import { apiClient, UIImage, UIInfiniteScroll, UITextarea } from "@/shared"
import UIButton from "@/shared/ui/button/ui/UIButton.vue"
import { useRouter } from "vue-router"
import { useChannelMessagesStore } from "@/entities/channel/model/channel-messages-store"
import { sendChannelMessage } from "@/features/send-channel-message"
import { createRealtimeClient } from "@/shared/api/realtime"
import { adaptApiMessage } from "@/entities/message/api/adapters"

const router = useRouter()
const profileStore = useProfileStore()
const serverStore = useServerStore()
const channelStore = useChannelStore()
const channelMessagesStore = useChannelMessagesStore()

const newMessageText = ref("")
const status = ref("")
const sending = ref(false)
let connection: ReturnType<typeof createRealtimeClient> | undefined
let disposed = false
let directorySync = Promise.resolve()
const noMoreOldMessages = computed(() => {
  const first = channelMessagesStore.messages[channelStore.selectedId ?? ""]?.[0]
  return !first || first.sequence <= 1
})

async function sendMessage() {
  const channelId = channelStore.selectedId
  const content = newMessageText.value.trim()
  if (!content || !channelId || !connection || sending.value) return
  sending.value = true
  try {
    await sendChannelMessage({ channelId, content, connection })
    newMessageText.value = ""
    status.value = ""
  } catch (error) {
    status.value = error instanceof Error ? error.message : "Не удалось отправить сообщение"
  } finally {
    sending.value = false
  }
}

async function loadOldMessages() {
  if (channelStore.selectedId) await channelMessagesStore.loadOldMessages(channelStore.selectedId)
}

watch(
  () => channelStore.selectedId,
  (id) => {
    newMessageText.value = ""
    connection?.subscribe(id)
  },
)

watch(
  () => serverStore.selectedId,
  (id) => {
    const channels = channelStore.channelsMap[id ?? ""] ?? []
    if (!channels.some((channel) => channel.id === channelStore.selectedId)) {
      channelStore.selectedId = channels[0]?.id ?? null
    }
  },
)

watch(
  () => serverStore.servers,
  (servers) => {
    if (!servers.some((server) => server.id === serverStore.selectedId)) {
      serverStore.selectedId = servers[0]?.id ?? null
    }
  },
)

function syncDirectory() {
  const sync = directorySync.then(async () => {
    if (disposed) return
    const previousChannelIds = channelStore.channels.map((channel) => channel.id)
    await serverStore.updateServers()
    await channelStore.updateChannels(serverStore.servers.map((server) => server.id))
    if (disposed) return
    const currentChannelIds = new Set(channelStore.channels.map((channel) => channel.id))
    for (const id of previousChannelIds) {
      if (!currentChannelIds.has(id)) channelMessagesStore.removeChannelMessages(id)
    }
    if (!serverStore.getServerById(serverStore.selectedId ?? "")) {
      serverStore.selectedId = serverStore.servers[0]?.id ?? null
    }
    const channels = channelStore.channelsMap[serverStore.selectedId ?? ""] ?? []
    if (!channels.some((channel) => channel.id === channelStore.selectedId)) {
      channelStore.selectedId = channels[0]?.id ?? null
      newMessageText.value = ""
    }
  })
  directorySync = sync.catch(() => {})
  return sync
}

onMounted(async () => {
  const { response } = await apiClient.GET("/auth/refresh")
  if (!response.ok) {
    router.push("/login")
    return
  }
  await profileStore.updateProfile()
  if (disposed) return
  connection = createRealtimeClient({
    onConnected: syncDirectory,
    onDirectoryChanged: syncDirectory,
    onStatus: (value) => {
      status.value = value
    },
    onMessage: (data) => {
      if (!channelStore.getChannelById(data.channel_id)) return
      channelMessagesStore.receiveMessage(
        adaptApiMessage({
          apiMessage: data.message,
          channelId: data.channel_id,
          sequence: data.sequence,
        }),
      )
    },
    onSubscribed: (id) => channelMessagesStore.syncMessages(id),
  })
  if (channelStore.selectedId) connection.subscribe(channelStore.selectedId)
})

onUnmounted(() => {
  disposed = true
  connection?.close()
})
</script>

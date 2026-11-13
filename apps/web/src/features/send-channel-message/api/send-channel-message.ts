import type { createRealtimeClient } from "@/shared/api/realtime"

export async function sendChannelMessage({
  channelId,
  content,
  connection,
}: SendChannelMessageParameters) {
  return connection.sendMessage(channelId, content)
}

type SendChannelMessageParameters = {
  channelId: string
  content: string
  connection: ReturnType<typeof createRealtimeClient>
}

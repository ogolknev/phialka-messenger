import type { ChannelMessage, ClientEvent, ServerEvent } from "@phialka/shared/realtime"

type Callbacks = {
  onMessage: (message: ChannelMessage) => void
  onSubscribed: (channelId: string) => Promise<void>
  onStatus: (status: string) => void
  onConnected: () => Promise<void>
  onDirectoryChanged: (
    event: Extract<ServerEvent, { type: "server_joined" | "server_changed" | "server_deleted" }>,
  ) => Promise<void>
}

export function createRealtimeClient(callbacks: Callbacks) {
  let socket: WebSocket | undefined
  let channelId: string | null = null
  let retry: ReturnType<typeof setTimeout> | undefined
  let closed = false
  let retries = 0
  const pending = new Map<
    string,
    {
      resolve: () => void
      reject: (error: Error) => void
      timer: ReturnType<typeof setTimeout>
    }
  >()

  function transmit(event: ClientEvent) {
    if (socket?.readyState !== WebSocket.OPEN) throw new Error("Соединение с сервером потеряно")
    socket.send(JSON.stringify(event))
  }
  function subscribe(id: string | null) {
    channelId = id
    if (socket?.readyState === WebSocket.OPEN) {
      const requestId = crypto.randomUUID()
      transmit(
        id
          ? { type: "subscribe", request_id: requestId, channel_id: id }
          : { type: "unsubscribe", request_id: requestId },
      )
    }
  }
  function connect() {
    socket = new WebSocket(
      `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws`,
    )
    callbacks.onStatus("Подключение…")
    socket.onopen = async () => {
      retries = 0
      callbacks.onStatus("")
      try {
        await callbacks.onConnected()
        if (!closed) subscribe(channelId)
      } catch {
        callbacks.onStatus("Не удалось обновить список серверов. Переподключение…")
        socket?.close()
      }
    }
    socket.onmessage = async ({ data }) => {
      const event: ServerEvent = JSON.parse(data)
      if (
        event.type === "server_joined" ||
        event.type === "server_changed" ||
        event.type === "server_deleted"
      ) {
        try {
          await callbacks.onDirectoryChanged(event)
        } catch {
          callbacks.onStatus("Не удалось обновить список серверов. Переподключение…")
          socket?.close()
        }
      }
      if (event.type === "message_created" || event.type === "message_sent")
        callbacks.onMessage(event.data)
      if (event.type === "subscribed" && event.channel_id === channelId) {
        try {
          await callbacks.onSubscribed(event.channel_id)
        } catch {
          callbacks.onStatus("Не удалось загрузить историю. Переподключение…")
          socket?.close()
        }
      }
      if (event.type === "message_sent" || event.type === "error") {
        const request = event.request_id ? pending.get(event.request_id) : undefined
        if (request) {
          clearTimeout(request.timer)
          pending.delete(event.request_id!)
          if (event.type === "error") request.reject(new Error(event.message))
          else request.resolve()
        }
        if (event.type === "error") callbacks.onStatus(event.message)
      }
    }
    socket.onclose = (event) => {
      for (const request of pending.values()) {
        clearTimeout(request.timer)
        request.reject(new Error("Соединение прервано. Проверь историю перед повторной отправкой"))
      }
      pending.clear()
      if (closed) return
      if (event.code === 4001) {
        callbacks.onStatus("Сессия истекла. Войди заново")
        return
      }
      callbacks.onStatus("Соединение потеряно. Переподключение…")
      retry = setTimeout(connect, Math.min(1000 * 2 ** retries++, 10000))
    }
  }
  function sendMessage(id: string, content: string) {
    const requestId = crypto.randomUUID()
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(requestId)
        reject(new Error("Сервер не подтвердил отправку. Проверь историю перед повтором"))
      }, 10000)
      pending.set(requestId, { resolve, reject, timer })
      try {
        transmit({ type: "send_message", request_id: requestId, channel_id: id, content })
      } catch (error) {
        clearTimeout(timer)
        pending.delete(requestId)
        reject(error)
      }
    })
  }
  function close() {
    closed = true
    clearTimeout(retry)
    socket?.close()
  }
  connect()
  return { subscribe, sendMessage, close }
}

export interface ChannelMessage {
  channel_id: string
  sequence: number
  message: {
    message_id: string
    author_id: string
    content: string
    attachments: []
    reply_message_id: string | null
    updated_at: string | null
    created_at: string
  }
}

export type ClientEvent =
  | { type: "subscribe"; request_id: string; channel_id: string }
  | { type: "unsubscribe"; request_id: string }
  | { type: "send_message"; request_id: string; channel_id: string; content: string }

export type ServerEvent =
  | { type: "subscribed"; request_id: string; channel_id: string }
  | { type: "unsubscribed"; request_id: string }
  | { type: "server_joined"; server_id: string; title: string }
  | { type: "server_changed"; server_id: string }
  | { type: "server_deleted"; server_id: string; title: string }
  | { type: "message_created"; data: ChannelMessage }
  | { type: "message_sent"; request_id: string; data: ChannelMessage }
  | { type: "error"; request_id?: string; status: number; message: string }

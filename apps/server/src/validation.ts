import { z } from "zod"
import { HTTPException } from "hono/http-exception"

const title = z.string().trim().min(1).max(100)
const description = z.string().max(2000).nullable().optional()
export const credentials = z.object({
  username: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .transform((value) => value.toLowerCase()),
  password: z.string().min(8).max(256),
})
export const registration = credentials.extend({
  name: title,
  tag: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[\p{L}\p{N}_.-]+$/u)
    .optional()
    .nullable(),
  description,
  birthdate: z.iso.date().optional().nullable(),
})
export const serverInput = z.object({ title, description })
export const serverUpdate = serverInput.partial()
export const channelInput = serverInput.extend({ server_id: z.uuid() })
export const inviteInput = z.object({ user_id: z.uuid() })
export const messageInput = z.object({ content: z.string().trim().min(1).max(10000) })
export const socketInput = z.discriminatedUnion("type", [
  z.object({ type: z.literal("unsubscribe"), request_id: z.string().min(1).max(100) }),
  z.object({
    type: z.literal("subscribe"),
    request_id: z.string().min(1).max(100),
    channel_id: z.uuid(),
  }),
  z.object({
    type: z.literal("send_message"),
    request_id: z.string().min(1).max(100),
    channel_id: z.uuid(),
    content: messageInput.shape.content,
  }),
])

export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success)
    throw new HTTPException(422, {
      message: result.error.issues.map((issue) => issue.message).join(", "),
    })
  return result.data
}

export function pageInteger(value: string | undefined, fallback: number, max: number) {
  if (value === undefined) return fallback
  const number = Number(value)
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number > max) {
    throw new HTTPException(422, { message: "Invalid pagination" })
  }
  return number
}

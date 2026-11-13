import createClient from "openapi-fetch"
import type { paths } from "../types/api"

const apiClient = createClient<paths>({
  baseUrl: "/api",
  credentials: "include",
})

export default apiClient

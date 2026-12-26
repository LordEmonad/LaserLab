import type { Kind } from './imgn'

/** Saved index and URL index refer to the same asset. An empty remote URL means
 * that imgnAI is disabled. Local URLs only work with an unlocked workspace. */
export type GalleryItem = {
  id: string
  kind: Kind
  prompt: string
  model: string
  created: number
  urls: string[]
  saved: (string | null)[]
  text?: string
  credits?: number
  favorite: boolean
  chatId?: string
}

export type GalleryPage = {
  items: GalleryItem[]
  total: number
  savedBytes: number
  capacityBytes: number
}

import { shallowReactive } from 'vue'

// The descriptions, apart from the rows: a board and the lists come without them, and one is asked for when its task is
// opened. Each is kept with the time of the row it belongs to, so a later change to the task is known to need a new read.

export interface TaskText {
  html: string
  updatedAt: number
}

const texts = shallowReactive(new Map<string, TaskText>())

export function taskText(id: string | null | undefined): TaskText | undefined {
  return id ? texts.get(id) : undefined
}

/** Keeps a description, unless a newer one is there already: answers can arrive out of order. */
export function keepTaskText(id: string, html: string, updatedAt: number) {
  const known = texts.get(id)
  if (known && (known.updatedAt > updatedAt || (known.updatedAt === updatedAt && known.html === html))) return
  texts.set(id, { html, updatedAt })
}

/** Whether what is kept is at least as new as the row on screen. */
export function isTextCurrent(id: string, rowUpdatedAt: number): boolean {
  const known = texts.get(id)
  return !!known && known.updatedAt >= rowUpdatedAt
}

export function forgetTaskTexts() {
  texts.clear()
}

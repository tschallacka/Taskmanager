import { checklistProgress, taskDueDate } from './board'

/**
 * What a board shows of a task's description. The board is sent with this in the description's place: the text itself is
 * most of a board's weight, and only the task panel needs it.
 */
export interface TaskCard {
  // The first words, as plain text.
  snippet?: string
  checklist?: { done: number, total: number }
  // The day an `@date` in the text stands for, when the task has no due date of its own.
  due?: number
  // The images in the text, in order; the first is the card's cover.
  images?: string[]
}

const SNIPPET_LENGTH = 160
const IMAGE = /<img[^>]+src="(\/api\/attachments\/tasks\/[^"]+)"/g

export function descriptionSnippet(description: string): string {
  return description
    .replace(/<(br|\/p|\/h[1-6]|\/li|\/blockquote)>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, SNIPPET_LENGTH)
}

/** Only what there is: a task without a description has an empty card. */
export function taskCardOf(description: string | null | undefined): TaskCard {
  if (!description) return {}
  const snippet = descriptionSnippet(description)
  const checklist = checklistProgress(description)
  const due = taskDueDate(description)
  const images = [...description.matchAll(IMAGE)].map(match => match[1]!)
  return {
    ...(snippet && { snippet }),
    ...(checklist && { checklist }),
    ...(due !== null && { due }),
    ...(images.length && { images })
  }
}

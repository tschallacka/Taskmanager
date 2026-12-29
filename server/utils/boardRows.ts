import type { ProjectTask } from '../db/schema'
import { taskCardOf } from '#shared/utils/taskCard'
import type { TaskCard } from '#shared/utils/taskCard'

// The small form of a board's tasks: what a card draws, without the description. Empty values are left out; the app reads a
// missing one as empty.

export type SmallTask = Partial<Omit<ProjectTask, 'description'>> & Pick<ProjectTask, 'id' | 'title' | 'columnId' | 'position' | 'createdAt' | 'updatedAt'> & { card?: TaskCard }

export function smallTask(row: ProjectTask): SmallTask {
  const { description, createdBy: _createdBy, deletedBy: _deletedBy, previousColumnId: _previousColumnId, tags, ...rest } = row
  const card = taskCardOf(description)
  // A subtask is a line in its parent's panel: its first words are never shown.
  if (row.parentTaskId) delete card.snippet
  const kept = Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== null)) as unknown as Omit<SmallTask, 'card'>
  return {
    ...kept,
    ...(tags.length && { tags }),
    ...(Object.keys(card).length && { card })
  }
}

/**
 * A board's rows as cards and subtasks. Subtasks share their parent's column but are not cards, and can nest to any depth. One is
 * only kept while walking up its chain of parents reaches a live top-level task: a trashed top-level task (or a parent that
 * was filtered out of the rows) hides everything under it, at every depth, until it goes back or goes for good.
 */
export function liveRows<T extends { id: string, parentTaskId: string | null, deletedAt: number | null }>(rows: T[]): { tasks: T[], subtasks: T[] } {
  const byId = new Map(rows.map(row => [row.id, row]))
  const hasLiveTopLevelAncestor = (row: T): boolean => {
    let current = row
    while (current.parentTaskId) {
      const parent = byId.get(current.parentTaskId)
      if (!parent) return false
      current = parent
    }
    return !current.deletedAt
  }
  return { tasks: rows.filter(row => !row.parentTaskId), subtasks: rows.filter(row => row.parentTaskId && hasLiveTopLevelAncestor(row)) }
}

/** The named tasks and everything nested under them, at any depth. */
export function withDescendants<T extends { id: string, parentTaskId: string | null }>(rows: T[], ids: Iterable<string>): T[] {
  const wanted = new Set(ids)
  let grew = true
  while (grew) {
    grew = false
    for (const row of rows) {
      if (row.parentTaskId && wanted.has(row.parentTaskId) && !wanted.has(row.id)) {
        wanted.add(row.id)
        grew = true
      }
    }
  }
  return rows.filter(row => wanted.has(row.id))
}

/** The `tasks` of a request for a few tasks: at most fifty ids, or null when the whole board is asked for. */
export function askedTaskIds(value: unknown): string[] | null {
  if (typeof value !== 'string' || !value) return null
  const ids = [...new Set(value.split(',').filter(Boolean))]
  return ids.length && ids.length <= 50 ? ids : null
}

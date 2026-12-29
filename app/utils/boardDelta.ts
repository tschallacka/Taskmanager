import { chainIds, type BoardRows, type WriteColumn, type WriteTask } from './boardWrites'

// A few changed tasks put into the board that is on screen (server/utils/boardChanges.ts).

interface DeltaTask extends WriteTask {
  blocked?: boolean
  blockedBy?: string[]
}

export interface BoardDelta<T extends DeltaTask> {
  tasks: T[]
  subtasks: T[]
  // Where the cards and subtasks beside the changed ones are now.
  places: Record<string, number>
  // Every task on the board that waits for another.
  blocked: Record<string, { blocked: boolean, blockedBy?: string[] }>
  // How many live rows the board has.
  total: number
}

const sameIds = (a: string[] = [], b: string[] = []) => a.length === b.length && a.every((id, i) => id === b[i])

/**
 * The rows with the asked tasks as the answer has them: an asked task that is missing from it is gone, with everything under
 * it. Rows that did not change stay the same objects, so their cards are not drawn again. `complete` is false when the
 * result does not have as many rows as the server counted: something else was missed, and the board has to be read again.
 */
export function applyBoardDelta<T extends DeltaTask, C extends WriteColumn>(rows: BoardRows<T, C>, asked: string[], delta: BoardDelta<T>): { rows: BoardRows<T, C>, gone: string[], complete: boolean } {
  const dropped = new Set<string>()
  for (const id of asked) for (const member of chainIds(id, rows.subtasks)) dropped.add(member)
  const answered = new Set([...delta.tasks, ...delta.subtasks].map(task => task.id))

  const settle = (task: T): T => {
    const position = delta.places[task.id] ?? task.position
    const mark = delta.blocked[task.id]
    const marked = !!mark?.blocked === !!task.blocked && sameIds(mark?.blockedBy, task.blockedBy)
    if (position === task.position && marked) return task
    return { ...task, position, ...(marked ? {} : { blocked: !!mark?.blocked, blockedBy: mark?.blockedBy }) }
  }
  const merge = (current: T[], fresh: T[]) => [...current.filter(task => !dropped.has(task.id) && !answered.has(task.id)), ...fresh].map(settle)

  const tasks = merge(rows.tasks, delta.tasks)
  const subtasks = merge(rows.subtasks, delta.subtasks)
  return {
    rows: { columns: rows.columns, tasks, subtasks },
    gone: [...dropped].filter(id => !answered.has(id)),
    complete: tasks.length + subtasks.length === delta.total
  }
}

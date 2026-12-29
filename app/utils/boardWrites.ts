// Changes the person made that the server has not answered yet.
//
// The store keeps the rows as the server last gave them, and draws them with every waiting change applied on top. An
// answer replaces the server's row and drops the change; a refusal only drops it, which puts the screen back. A board read
// that lands in between replaces the server's rows and leaves the waiting changes in place, so nothing jumps back and forth.

export interface WriteTask {
  id: string
  columnId: string
  parentTaskId?: string | null
  position: number
  deletedAt?: number | null
}

export interface WriteColumn {
  id: string
  position: number
}

export interface BoardRows<T extends WriteTask, C extends WriteColumn> {
  columns: C[]
  tasks: T[]
  subtasks: T[]
}

export type RowsChange<T extends WriteTask, C extends WriteColumn> = (rows: BoardRows<T, C>) => BoardRows<T, C>

export function applyChanges<T extends WriteTask, C extends WriteColumn>(rows: BoardRows<T, C>, changes: RowsChange<T, C>[]): BoardRows<T, C> {
  return changes.reduce((current, change) => change(current), rows)
}

/**
 * Where a row lands between its neighbours, by the same rule as positionBetween on the server: only the first named
 * neighbour counts, and the other bound is that neighbour's own, so a card a filter hides is not landed on.
 */
export function slotBetween(siblings: { id: string, position: number }[], beforeId: string | null, afterId: string | null): number {
  const ordered = [...siblings].sort((a, b) => a.position - b.position)
  const beforeIdx = beforeId ? ordered.findIndex(row => row.id === beforeId) : -1
  const afterIdx = afterId ? ordered.findIndex(row => row.id === afterId) : -1
  let before: number | null = null
  let after: number | null = null
  if (beforeIdx >= 0) {
    before = ordered[beforeIdx]!.position
    after = ordered[beforeIdx + 1]?.position ?? null
  } else if (afterIdx >= 0) {
    before = ordered[afterIdx - 1]?.position ?? null
    after = ordered[afterIdx]!.position
  }
  if (before === null && after === null) {
    if (afterId && !beforeId) return (ordered[0]?.position ?? 1000) - 1000
    return (ordered.at(-1)?.position ?? -1000) + 1000
  }
  if (before === null) return after! - 1000
  if (after === null) return before + 1000
  // With no whole number left the server spreads the list out. The half keeps the order on screen until it has.
  return after - before <= 1 ? (before + after) / 2 : Math.floor((before + after) / 2)
}

function mapTask<T extends WriteTask, C extends WriteColumn>(rows: BoardRows<T, C>, id: string, change: (task: T) => T): BoardRows<T, C> {
  if (rows.tasks.some(task => task.id === id)) return { ...rows, tasks: rows.tasks.map(task => task.id === id ? change(task) : task) }
  if (rows.subtasks.some(task => task.id === id)) return { ...rows, subtasks: rows.subtasks.map(task => task.id === id ? change(task) : task) }
  return rows
}

export function patchTask<T extends WriteTask, C extends WriteColumn>(id: string, patch: Partial<T>): RowsChange<T, C> {
  return rows => mapTask(rows, id, task => ({ ...task, ...patch }))
}

/** Puts a row in, or merges it over the one that is there: an answer without the board's derived marks keeps them. */
export function putTask<T extends WriteTask, C extends WriteColumn>(task: T): RowsChange<T, C> {
  return (rows) => {
    if (rows.tasks.some(row => row.id === task.id) || rows.subtasks.some(row => row.id === task.id)) {
      return mapTask(rows, task.id, row => ({ ...row, ...task }))
    }
    return task.parentTaskId ? { ...rows, subtasks: [...rows.subtasks, task] } : { ...rows, tasks: [...rows.tasks, task] }
  }
}

/** A new row at the end of its column, or of its parent's list. */
export function addTask<T extends WriteTask, C extends WriteColumn>(task: T): RowsChange<T, C> {
  return (rows) => {
    if (rows.tasks.some(row => row.id === task.id) || rows.subtasks.some(row => row.id === task.id)) return rows
    const siblings = task.parentTaskId
      ? rows.subtasks.filter(row => row.parentTaskId === task.parentTaskId)
      : rows.tasks.filter(row => row.columnId === task.columnId && row.deletedAt == null)
    return putTask<T, C>({ ...task, position: slotBetween(siblings, null, null) })(rows)
  }
}

export function moveCard<T extends WriteTask, C extends WriteColumn>(id: string, columnId: string, beforeId: string | null, afterId: string | null): RowsChange<T, C> {
  return (rows) => {
    if (!rows.tasks.some(task => task.id === id)) return rows
    const siblings = rows.tasks.filter(task => task.columnId === columnId && task.id !== id && task.deletedAt == null)
    const position = slotBetween(siblings, beforeId, afterId)
    const moved = mapTask(rows, id, task => ({ ...task, columnId, position }))
    // Subtasks carry their parent's column.
    return moved.subtasks.some(task => task.parentTaskId === id && task.columnId !== columnId)
      ? { ...moved, subtasks: moved.subtasks.map(task => task.parentTaskId === id ? { ...task, columnId } : task) }
      : moved
  }
}

export function moveUnder<T extends WriteTask, C extends WriteColumn>(id: string, parentTaskId: string, beforeId: string | null, afterId: string | null): RowsChange<T, C> {
  return (rows) => {
    const siblings = rows.subtasks.filter(task => task.parentTaskId === parentTaskId && task.id !== id)
    return mapTask(rows, id, task => ({ ...task, parentTaskId, position: slotBetween(siblings, beforeId, afterId) }))
  }
}

/** The row and everything nested under it, at any depth. */
export function chainIds(id: string, subtasks: WriteTask[]): Set<string> {
  const ids = new Set([id])
  let grew = true
  while (grew) {
    grew = false
    for (const task of subtasks) {
      if (task.parentTaskId && ids.has(task.parentTaskId) && !ids.has(task.id)) {
        ids.add(task.id)
        grew = true
      }
    }
  }
  return ids
}

export function dropTask<T extends WriteTask, C extends WriteColumn>(id: string): RowsChange<T, C> {
  return (rows) => {
    const gone = chainIds(id, rows.subtasks)
    return { ...rows, tasks: rows.tasks.filter(task => task.id !== id), subtasks: rows.subtasks.filter(task => !gone.has(task.id)) }
  }
}

export function patchColumn<T extends WriteTask, C extends WriteColumn>(id: string, patch: Partial<C>): RowsChange<T, C> {
  return rows => ({ ...rows, columns: rows.columns.map(column => column.id === id ? { ...column, ...patch } : column) })
}

export function placeColumn<T extends WriteTask, C extends WriteColumn>(id: string, beforeId: string | null, afterId: string | null): RowsChange<T, C> {
  return rows => patchColumn<T, C>(id, { position: slotBetween(rows.columns.filter(column => column.id !== id), beforeId, afterId) } as Partial<C>)(rows)
}

/** An id the browser gives a new row, in the server's own form (genId), so the row keeps it once it is saved. */
export function newRowId(): string {
  const random = crypto.getRandomValues(new Uint32Array(3))
  return Date.now().toString(36) + [...random].map(part => part.toString(36).padStart(7, '0')).join('').slice(0, 14)
}

/**
 * Sends changes in the order they were made where the order matters: a change waits for the earlier ones that share a
 * key with it, and for nothing else. A failed one does not hold back the next.
 */
export function createWriteQueue(onCount: (waiting: number) => void = () => {}) {
  const tails = new Map<string, Promise<unknown>>()
  let waiting = 0

  function run<R>(keys: string[], send: () => Promise<R>): Promise<R> {
    onCount(++waiting)
    const earlier = keys.map(key => tails.get(key)).filter(tail => tail !== undefined)
    const result = earlier.length ? Promise.all(earlier).then(send) : send()
    const tail: Promise<unknown> = result.then(() => {}, () => {}).then(() => {
      for (const key of keys) if (tails.get(key) === tail) tails.delete(key)
      onCount(--waiting)
    })
    for (const key of keys) tails.set(key, tail)
    return result
  }

  /** Resolves once everything sent under the key so far is answered; at once when there is nothing. */
  function settled(key: string): Promise<unknown> {
    return tails.get(key) ?? Promise.resolve()
  }

  return { run, settled }
}

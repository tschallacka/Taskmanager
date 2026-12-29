import { and, asc, count, eq, inArray, isNotNull, isNull } from 'drizzle-orm'
import { db } from '../db'
import { projectColumns, projectTasks, taskComments } from '../db/schema'
import type { Audience } from './auth-helpers'
import { commentVisibilityFilter, taskVisibilityFilter } from './auth-helpers'
import { listFields, loadFieldValues } from './customFields'
import { githubBadgesForBoard } from './githubBadges'
import { blockedMark } from './mcpBlockerLinks'
import { blockedStatesOn } from './taskDependencyService'
import { liveRows, smallTask, withDescendants } from './boardRows'

/** How much is in a board's trash: the tasks trashed on their own and the trashed columns. */
export async function trashedCountOf(projectId: string): Promise<number> {
  const [[tasks], [columns]] = await Promise.all([
    db
      .select({ total: count() })
      .from(projectTasks)
      .where(and(eq(projectTasks.projectId, projectId), isNotNull(projectTasks.deletedAt), isNull(projectTasks.parentTaskId))),
    db
      .select({ total: count() })
      .from(projectColumns)
      .where(and(eq(projectColumns.projectId, projectId), isNotNull(projectColumns.deletedAt)))
  ])
  return Number(tasks?.total ?? 0) + Number(columns?.total ?? 0)
}

/**
 * What a few changed tasks look like now, for a screen that has the rest of the board: their rows with everything nested
 * under them, and what a change to one task does to others. An asked task that is not in the answer is gone, or not this
 * reader's to see: the two look the same.
 *
 * - `places`: where the cards beside them are, since making room moves them too.
 * - `blocked`: every task on the board that waits for another, since finishing one frees others.
 * - `total`: how many live rows the reader's board has, so a screen that missed something can tell and read it all again.
 */
export async function boardChanges(project: { id: string, audience: Audience }, ids: string[]) {
  const { id, audience } = project
  const isCustomer = audience === 'customer'
  // The whole board without its texts, to walk the nesting and count.
  const light = liveRows(await db
    .select({
      id: projectTasks.id,
      columnId: projectTasks.columnId,
      parentTaskId: projectTasks.parentTaskId,
      position: projectTasks.position,
      deletedAt: projectTasks.deletedAt
    })
    .from(projectTasks)
    .innerJoin(projectColumns, eq(projectColumns.id, projectTasks.columnId))
    .where(and(
      eq(projectColumns.projectId, id),
      isNull(projectColumns.deletedAt),
      isNull(projectTasks.deletedAt),
      taskVisibilityFilter(audience)
    ))
    .orderBy(asc(projectTasks.position)))
  const all = [...light.tasks, ...light.subtasks]
  const changed = withDescendants(all, ids)
  const changedIds = changed.map(row => row.id)
  const cardIds = changed.filter(row => !row.parentTaskId).map(row => row.id)

  const [rows, comments, trashedCount, fieldValues, githubBadges, states] = await Promise.all([
    changedIds.length ? db.select().from(projectTasks).where(inArray(projectTasks.id, changedIds)) : [],
    cardIds.length
      ? db
          .select({ taskId: taskComments.taskId, total: count() })
          .from(taskComments)
          .where(and(inArray(taskComments.taskId, cardIds), commentVisibilityFilter(audience)))
          .groupBy(taskComments.taskId)
      : [],
    isCustomer ? 0 : trashedCountOf(id),
    isCustomer || !changedIds.length ? {} : listFields(id).then(fields => fields.length ? loadFieldValues(changedIds) : {}),
    githubBadgesForBoard(id, changedIds, audience),
    blockedStatesOn(id, light.tasks.map(row => row.id))
  ])

  const columns = new Set(changed.filter(row => !row.parentTaskId).map(row => row.columnId))
  const parents = new Set(changed.map(row => row.parentTaskId).filter(Boolean))
  return {
    tasks: rows.filter(row => !row.parentTaskId).map(smallTask),
    subtasks: rows.filter(row => row.parentTaskId).map(smallTask),
    places: Object.fromEntries(all
      .filter(row => row.parentTaskId ? parents.has(row.parentTaskId) : columns.has(row.columnId))
      .map(row => [row.id, row.position])),
    blocked: Object.fromEntries([...states].filter(([, state]) => state.blocked).map(([taskId, state]) => [taskId, blockedMark(state, audience)])),
    total: all.length,
    commentCounts: Object.fromEntries(comments.map(row => [row.taskId, Number(row.total)])),
    fieldValues,
    githubBadges,
    trashedCount
  }
}

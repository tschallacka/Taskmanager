import { db } from '../../../db'
import { projects, projectColumns } from '../../../db/schema'
import { eq } from 'drizzle-orm'
import { requireProject, requireStaff, projectColumnsOrdered, positionBetween, genId } from '../../../utils/projects'
import { publishFromEvent } from '../../../utils/realtime'
import { newRowIdFrom, requireInserted } from '../../../utils/clientIds'

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')!
  requireStaff(await requireProject(event, id))

  const body = await readBody<{ id?: string, name?: string, beforeId?: string | null, afterId?: string | null }>(event)
  const name = body.name?.trim() || 'New column'

  const existing = await projectColumnsOrdered(id)
  const position = await positionBetween(
    existing.map(c => ({ id: c.id, position: c.position })),
    body.beforeId ?? null,
    body.afterId ?? null,
    async (ids) => {
      for (const [idx, cid] of ids.entries()) {
        await db.update(projectColumns).set({ position: idx * 1000 }).where(eq(projectColumns.id, cid))
      }
    }
  )

  const [inserted] = await db.insert(projectColumns).values({
    id: newRowIdFrom(body.id, genId),
    projectId: id,
    name,
    position,
    createdAt: Date.now()
  }).onConflictDoNothing({ target: projectColumns.id }).returning()
  const column = requireInserted(inserted)

  await db.update(projects).set({ updatedAt: Date.now() }).where(eq(projects.id, id))

  await publishFromEvent(event, { type: 'board', projectId: id })
  return column
})

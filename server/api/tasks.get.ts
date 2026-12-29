import { db } from '../db'
import { projects, projectTasks } from '../db/schema'
import { and, eq, asc, desc, gt, inArray, isNull, or } from 'drizzle-orm'
import { askedTaskIds } from '../utils/boardRows'
import { getProjectAccessFilter } from '../utils/projects'
import { audienceFor, getUserActiveTeamId } from '../utils/auth-helpers'
import { memberTeamsOf, realNeighbourIsOpenable, treeNeighbours } from '../utils/boardTree'

// Flat task list across every accessible project — powers global search and
// deep links into boards without loading each board first.
export default defineEventHandler(async (event) => {
  const filter = await getProjectAccessFilter(event)
  const visibleProjects = await db
    .select({ id: projects.id, userId: projects.userId, teamId: projects.teamId })
    .from(projects)
    .where(filter)

  if (!visibleProjects.length) return []

  // A contact searches only what was shared with them; on the team's own
  // boards every task is theirs to find.
  const userId = event.context.session.user.id
  const teamId = await getUserActiveTeamId(event)
  // The crew shadow boards the list adds for the real board's staff are read as staff, as on the board page. The real
  // boards the list shows beside a crew's shadow are label rows only, so their tasks are never served here.
  // A crew's shadow board the person may not see (hiddenCrewShadows) is not searched either: the same rule as the list.
  const found = await treeNeighbours(userId, visibleProjects.map(p => p.id))
  const listed = visibleProjects.filter(p => !found.hidden.has(p.id))
  // A real board the list shows as an ordinary row (the person belongs to its workspace) is searched too; a label row is not.
  const memberTeams = await memberTeamsOf(userId)
  const candidateIds = [...found.shadowIds, ...found.realIds]
  const candidateRows = candidateIds.length
    ? await db.select({ id: projects.id, userId: projects.userId, teamId: projects.teamId }).from(projects).where(inArray(projects.id, candidateIds))
    : []
  const neighbourRows = candidateRows.filter(row => found.shadowIds.includes(row.id) || realNeighbourIsOpenable(row.teamId, memberTeams))
  const neighbourIds = new Set(neighbourRows.map(row => row.id))
  const allProjects = [...listed, ...neighbourRows]
  if (!allProjects.length) return []
  const staffProjectIds = allProjects
    .filter(p => neighbourIds.has(p.id) || audienceFor(userId, teamId, p) === 'staff')
    .map(p => p.id)

  // `?fields=counts` is the slim mode the sidebar uses for its open-task counts (Speed, card mwibpggp): the same rows and the same
  // access rules, with only the id, the board and the column. It carries no text, so it is small on a large board.
  // `?fields=list` is every row without its description, which is what the app's lists show. `?fields=text` is only the
  // descriptions, for the search; `since` leaves out those the search has already.
  // `?ids=` asks for a few tasks: the ones that changed. One that is not in the answer is gone, or not for this person.
  const query = getQuery(event)
  const fields = ['counts', 'list', 'text'].includes(String(query.fields)) ? String(query.fields) as 'counts' | 'list' | 'text' : 'full'
  const asked = askedTaskIds(query.ids)
  const since = Number(query.since)
  const countFields = {
    id: projectTasks.id,
    projectId: projectTasks.projectId,
    columnId: projectTasks.columnId
  }
  const textFields = {
    id: projectTasks.id,
    description: projectTasks.description,
    updatedAt: projectTasks.updatedAt
  }
  const listFields = {
    id: projectTasks.id,
    projectId: projectTasks.projectId,
    projectName: projects.name,
    columnId: projectTasks.columnId,
    title: projectTasks.title,
    tags: projectTasks.tags,
    visibility: projectTasks.visibility,
    assigneeId: projectTasks.assigneeId,
    dueOn: projectTasks.dueOn,
    completedAt: projectTasks.completedAt,
    updatedAt: projectTasks.updatedAt
  }

  return db
    .select({ counts: countFields, list: listFields, text: textFields, full: { ...listFields, description: projectTasks.description } }[fields])
    .from(projectTasks)
    .innerJoin(projects, eq(projects.id, projectTasks.projectId))
    .where(and(
      inArray(projectTasks.projectId, allProjects.map(p => p.id)),
      asked ? inArray(projectTasks.id, asked) : undefined,
      Number.isFinite(since) && since > 0 ? gt(projectTasks.updatedAt, since) : undefined,
      staffProjectIds.length === allProjects.length
        ? undefined
        : or(
            staffProjectIds.length ? inArray(projectTasks.projectId, staffProjectIds) : undefined,
            eq(projectTasks.visibility, 'customer')
          ),
      // Trashed cards stay out of global search and out of the deep links it
      // hands back, so a hit never opens a board on a card that is not drawn.
      isNull(projectTasks.deletedAt),
      // The sidebar counts cards from this list; a subtask is not one.
      isNull(projectTasks.parentTaskId)
    ))
    .orderBy(desc(projectTasks.updatedAt), asc(projectTasks.id))
})

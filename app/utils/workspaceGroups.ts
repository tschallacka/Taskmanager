// The sidebar lists every board a person may open, under the workspace it is in. Which workspace is open does not hide the
// others: it comes first, and it is where the projects page lands.
import type { TreeProject, TreeRow } from './crewTreeRows'

export interface PlacedProject extends TreeProject {
  teamId?: string | null
  teamName?: string | null
  audience?: 'staff' | 'customer'
  readOnly?: boolean
}

export interface WorkspaceGroup<P extends TreeProject> {
  key: string
  label: string
  rows: TreeRow<P>[]
}

export const PERSONAL_LABEL = 'Personal Workspace'
export const SHARED_LABEL = 'Shared with you'

/** A crew's real board, shown to a member of the crew as a name only: it opens nothing. */
export function isLabelRow(project: Pick<PlacedProject, 'role' | 'readOnly'>): boolean {
  return project.role === 'real' && project.readOnly === true
}

/**
 * The rows under the workspace of their top-level board, in the order of the list. The open workspace is first, then the
 * teams by name, the personal workspace, and the boards shared with the person. A nested crew row stays with its board. A
 * label row has no workspace of its own to name, so it goes with its crew's boards.
 */
export function workspaceGroups<P extends PlacedProject>(
  rows: TreeRow<P>[],
  input: { projects: readonly P[], teams: readonly { id: string, name: string }[], activeTeamId: string | null }
): WorkspaceGroup<P>[] {
  const groups = new Map<string, WorkspaceGroup<P>>()
  let current: WorkspaceGroup<P> | null = null
  for (const row of rows) {
    if (row.depth === 0 || !current) {
      const { key, label } = placeOf(row.project, input)
      current = groups.get(key) ?? { key, label, rows: [] }
      groups.set(key, current)
    }
    current.rows.push(row)
  }
  const active = input.activeTeamId ?? 'personal'
  const rank = (key: string) => key === active ? 0 : key === 'personal' ? 2 : key === 'shared' ? 3 : 1
  return [...groups.values()].sort((a, b) => rank(a.key) - rank(b.key) || a.label.localeCompare(b.label))
}

function placeOf<P extends PlacedProject>(project: P, input: { projects: readonly P[], teams: readonly { id: string, name: string }[] }): { key: string, label: string } {
  if (project.audience === 'customer') return { key: 'shared', label: SHARED_LABEL }
  const placed = isLabelRow(project)
    ? input.projects.find(other => other.role === 'shadow' && other.realBoard?.id === project.id) ?? project
    : project
  if (!placed.teamId) return { key: 'personal', label: PERSONAL_LABEL }
  return { key: placed.teamId, label: placed.teamName ?? input.teams.find(team => team.id === placed.teamId)?.name ?? 'Team' }
}

/** Whether a person works on a board as part of this workspace (null is the personal one). */
export function isInWorkspace(project: PlacedProject, teamId: string | null): boolean {
  return project.audience !== 'customer' && !isLabelRow(project) && (project.teamId ?? null) === teamId
}

/** The board to open first: the open workspace's most recent one, else the most recent of all. The list is newest first. */
export function landingBoard<P extends PlacedProject>(projects: readonly P[], teamId: string | null): P | undefined {
  return projects.find(project => isInWorkspace(project, teamId)) ?? projects.find(project => !isLabelRow(project))
}

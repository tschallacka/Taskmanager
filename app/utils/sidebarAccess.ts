// What the sidebar shows for a person by what they can reach. Team items show only for a person who is a member
// of a team. The projects shared with a customer contact show as a group named after the organisation.

export interface SharedGroupInput {
  organizationName: string
  projects: { id: string, name: string }[]
}

export interface SidebarAccess {
  teamItems: boolean
  groups: { label: string, projects: { id: string, name: string }[] }[]
}

export function sidebarAccess(input: { teamCount: number, sharedGroups: SharedGroupInput[] }): SidebarAccess {
  return {
    teamItems: input.teamCount > 0,
    groups: input.sharedGroups.map(group => ({ label: group.organizationName, projects: group.projects }))
  }
}

/** A person with no team and nothing of their own to see is not offered Create one (a contact only follows boards). */
export function mayCreateProjects(input: { teamCount: number, contact: boolean, teamsPending?: boolean }): boolean {
  // While the teams load, nothing is hidden: the create entry stays as it is until the answer is known.
  if (input.teamsPending) return true
  return !(input.teamCount === 0 && input.contact)
}

/**
 * Whether the PROJECTS list shows a project: one shared with the person (as a contact or a guest) is in its own group
 * only. A person with no team has no other projects than their own; for a team member the audience tells them apart.
 * While the teams load, every project stays listed (as the sidebar keeps its team items while loading).
 */
export function panelListsProject(
  input: { teamCount: number, sharedIds: Set<string>, teamsPending?: boolean },
  projectId: string,
  audience?: 'staff' | 'customer'
): boolean {
  if (input.teamsPending) return true
  return !(input.sharedIds.has(projectId) && (input.teamCount === 0 || audience === 'customer'))
}

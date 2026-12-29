import { and, asc, eq, inArray, isNull, or } from 'drizzle-orm'
import { db } from '../db'
import { member, organization, projects } from '../db/schema'
import { customerIdsOf } from './auth-helpers'
import { projectsOfCustomers } from './customerProjects'
import { guestProjectIdsOf } from './guests'

/**
 * Boards a person can open in one of their workspaces: every board of a team they are in,
 * their own personal boards, and the boards of a customer they log in for, which open in the
 * personal workspace (as sessionProjectFilter has it).
 */
export async function reachOf(userId: string) {
  const teamIds = (await db.select({ id: member.organizationId }).from(member).where(eq(member.userId, userId))).map(r => r.id)
  const customerIds = await customerIdsOf(userId)
  const guestIds = await guestProjectIdsOf(userId)
  const filter = or(
    and(eq(projects.userId, userId), isNull(projects.teamId)),
    teamIds.length ? inArray(projects.teamId, teamIds) : undefined,
    customerIds.length ? inArray(projects.customerId, customerIds) : undefined,
    guestIds.length ? inArray(projects.id, guestIds) : undefined
  )
  return { teamIds: new Set(teamIds), filter }
}

/**
 * The boards a person can open now: their own, those of the workspaces in memberTeamIds, those of their
 * customers, and the ones they are a guest on. The browser's list, a board opened by its address, a key's
 * reach and the open-board list all start here.
 */
export async function openBoardScope(userId: string, memberTeamIds: string[]) {
  const [customerIds, guestIds] = await Promise.all([customerIdsOf(userId), guestProjectIdsOf(userId)])
  const open = or(
    memberTeamIds.length ? inArray(projects.teamId, memberTeamIds) : undefined,
    and(eq(projects.userId, userId), isNull(projects.teamId)),
    customerIds.length ? projectsOfCustomers(customerIds) : undefined,
    guestIds.length ? inArray(projects.id, guestIds) : undefined
  )!
  return { open, customerIds, guestIds }
}

/** The workspace a board opens in: the team when the person is in it, else the personal one (null). */
export function workspaceTeam(teamIds: Set<string>, projectTeamId: string | null): string | null {
  return projectTeamId && teamIds.has(projectTeamId) ? projectTeamId : null
}

/**
 * The workspace a new session starts in: the team the person joined first, or the personal one (null) for someone with
 * no team or with boards of their own. It decides whose goals and customers show first and where a new project goes;
 * what they can open does not depend on it.
 */
export async function startingTeamOf(userId: string): Promise<string | null> {
  const [own] = await db.select({ id: projects.id }).from(projects)
    .where(and(eq(projects.userId, userId), isNull(projects.teamId), isNull(projects.archivedAt)))
    .limit(1)
  if (own) return null
  const [first] = await db.select({ teamId: member.organizationId }).from(member)
    .where(eq(member.userId, userId))
    .orderBy(asc(member.createdAt), asc(member.id))
    .limit(1)
  return first?.teamId ?? null
}

/** Where a board opens for this person, or null when they cannot open it at all. */
export async function workspaceOf(userId: string, projectId: string): Promise<{ teamId: string | null, teamName: string | null } | null> {
  const [{ teamIds, filter }, customerIds] = await Promise.all([reachOf(userId), customerIdsOf(userId)])
  const [row] = await db
    .select({ teamId: projects.teamId, teamName: organization.name })
    .from(projects)
    .leftJoin(organization, eq(organization.id, projects.teamId))
    // A project shared with a second customer opens for that customer's contacts too (openBoardScope lets them in).
    .where(and(eq(projects.id, projectId), or(filter, projectsOfCustomers(customerIds))))
  if (!row) return null
  const teamId = workspaceTeam(teamIds, row.teamId)
  return { teamId, teamName: teamId ? row.teamName : null }
}

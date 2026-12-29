// The sidebar's boards under the workspace each one is in, and that nothing in the app switches workspace to open a board. Run:
//   node --import tsx --test tests/workspace-groups.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { crewTreeRows } from '../app/utils/crewTreeRows'
import { isInWorkspace, landingBoard, workspaceGroups } from '../app/utils/workspaceGroups'
import type { PlacedProject } from '../app/utils/workspaceGroups'
import { panelListsProject } from '../app/utils/sidebarAccess'

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const teams = [{ id: 'z', name: 'Zebra' }, { id: 'a', name: 'Apple' }, { id: 'm', name: 'Mango' }]
const groupsOf = (projects: PlacedProject[], activeTeamId: string | null, open: string[] = []) =>
  workspaceGroups(crewTreeRows(projects, open), { projects, teams, activeTeamId }).map(group => [group.label, group.rows.map(row => row.project.id)])

const list: PlacedProject[] = [
  { id: 'shared', teamId: 'other', audience: 'customer' },
  { id: 'own', teamId: null, audience: 'staff' },
  { id: 'm1', teamId: 'm', audience: 'staff' },
  { id: 'z1', teamId: 'z', audience: 'staff' },
  { id: 'a1', teamId: 'a', audience: 'staff' },
  { id: 'z2', teamId: 'z', audience: 'staff' }
]

test('the open workspace is first, then the teams by name, the personal workspace and the shared boards', () => {
  assert.deepEqual(groupsOf(list, 'z'), [['Zebra', ['z1', 'z2']], ['Apple', ['a1']], ['Mango', ['m1']], ['Personal Workspace', ['own']], ['Shared with you', ['shared']]])
  assert.equal(groupsOf(list, null)[0]![0], 'Personal Workspace')
})

test('a crew board of another team stays under its real board, and a label row goes with its crew', () => {
  const real: PlacedProject = { id: 'real', teamId: 'a', role: 'real' }
  const shadow: PlacedProject = { id: 'shadow', teamId: 'z', role: 'shadow', realBoard: { id: 'real' } }
  assert.deepEqual(groupsOf([shadow, real], 'a', ['real']), [['Apple', ['real', 'shadow']]])
  assert.deepEqual(groupsOf([{ id: 'real', role: 'real', readOnly: true }, shadow], 'z'), [['Zebra', ['real']]])
})

test('the projects page lands on the open workspace\'s most recent board, else on the most recent one that opens', () => {
  assert.equal(landingBoard(list, 'z')?.id, 'z1')
  assert.equal(landingBoard(list, null)?.id, 'own')
  assert.equal(landingBoard(list, 'empty')?.id, 'shared')
  assert.equal(landingBoard([{ id: 'label', role: 'real', readOnly: true }], null), undefined)
  assert.equal(isInWorkspace(list[0]!, 'other'), false, 'a board that is only shared is not in the workspace')
})

test('a board shared with a team member is in its own group only', () => {
  const sharedIds = new Set(['p1'])
  assert.equal(panelListsProject({ teamCount: 1, sharedIds }, 'p1', 'customer'), false)
  assert.equal(panelListsProject({ teamCount: 1, sharedIds }, 'p1', 'staff'), true)
})

test('opening a board, a pin, an inbox item or a crew board switches no workspace', () => {
  for (const path of ['app/pages/projects/[id].vue', 'app/pages/projects/inbox.vue', 'app/components/ProjectsListPanel.vue', 'app/components/AppSidebar.vue', 'app/components/TeamCrewsPanel.vue']) {
    assert.doesNotMatch(read(path), /switchWorkspace|switchToBoard|setActiveTeam/, path)
  }
})

<script setup lang="ts">
import { relativeTime } from '~/composables/useRelativeTime'
import type { Project } from '~/composables/useProjects'
import type { PinnedBoard } from '~/composables/usePins'
import { crewUpdatePrompt } from '~/utils/crewUpdatePrompt'
import { taskCountLabel } from '#shared/utils/board'
import { crewChildLabel, crewTreeRows, rowGutter } from '~/utils/crewTreeRows'
import { mayCreateProjects, panelListsProject } from '~/utils/sidebarAccess'
import { teamToOpenFor } from '~/utils/teamEntry'
import { isLabelRow, workspaceGroups } from '~/utils/workspaceGroups'
import { healthTint, kindIcon, projectKind } from '~/utils/projectKind'

const { ready, projects, taskCounts, deleteProject, renameProject, ensureTaskCounts } = useProjects()
const route = useRoute()
const { unread: inboxUnread } = useNotifications()
const { pins, pinsLoaded, loadPins, isPinned, pinBoard, unpinBoard } = usePins()
const { activeTeamId, teams, isPending: teamsPending } = useTeams()

// A customer contact or guest sees the projects shared with them in their own group (AppSidebar), so the PROJECTS list
// leaves them out for a person with no team: each shared project is listed once. Like the sidebar, nothing is hidden
// while the teams load.
const { data: sharedData } = useFetch<{ groups: { projects: { id: string }[] }[], contact: boolean }>('/api/shared-with-me', { key: 'shared-with-me', server: false, lazy: true, dedupe: 'defer' })
const sharedIds = computed(() => new Set((sharedData.value?.groups ?? []).flatMap(group => group.projects.map(project => project.id))))
const listedProjects = computed(() => projects.value.filter(project => panelListsProject({ teamCount: teams.value.length, sharedIds: sharedIds.value, teamsPending: teamsPending.value }, project.id, project.audience)))
const mayCreate = computed(() => mayCreateProjects({ teamCount: teams.value.length, contact: sharedData.value?.contact ?? false, teamsPending: teamsPending.value }))
// A person with nothing in the list and a team: the projects page opens their team, so the empty line waits. asksNew is false here on purpose: the sidebar's own "new project"
// link (?new=1) is not a reason to keep the team unopened, so only the projects page reads it.
const openingTeam = computed(() => teamToOpenFor({ asksNew: false, hasProjects: projects.value.length > 0, activeTeamId: activeTeamId.value, teamIds: teams.value.map(team => team.id) }) !== null)
const toast = useToast()

const activeId = computed(() => (route.params.id as string | undefined) ?? null)

function openProject(id: string) {
  if (route.path !== `/projects/${id}`) navigateTo(`/projects/${id}`)
}

// ─── Crew tree ─────────────────────────────────────────────
// A real board lists the shadow boards its crews work on, nested under it. Collapsed by default; the open
// boards are remembered in this browser (a per-person convenience, so a lost copy only means they close again).
const TREE_KEY = 'taskmanager.boardTree.open'
const openTrees = ref<string[]>([])

onMounted(() => {
  // Merged with what a watcher may already have opened before mount, so neither is lost.
  let stored: string[] = []
  try {
    const raw = localStorage.getItem(TREE_KEY)
    stored = raw ? JSON.parse(raw) as string[] : []
  } catch {
    stored = []
  }
  openTrees.value = [...new Set([...stored, ...openTrees.value])]
  openActiveTree()
})

function saveOpenTrees() {
  try {
    localStorage.setItem(TREE_KEY, JSON.stringify(openTrees.value))
  } catch {
    // Storage can be off (a private window): the toggle still works for this visit.
  }
}

function toggleTree(id: string) {
  openTrees.value = openTrees.value.includes(id)
    ? openTrees.value.filter(x => x !== id)
    : [...openTrees.value, id]
  saveOpenTrees()
}

// A shadow board nests under its real board when that board is in the list; otherwise it stays a top-level row.
// The arrow and the nested rows come from the same computation (app/utils/crewTreeRows.ts).
const treeRows = computed(() => crewTreeRows(listedProjects.value, openTrees.value))

// A shadow board reads "crew: Crew name" under its project and "Real board › crew: Crew name" on its own (see crewChildLabel).
function boardLabel(project: Project, depth: 0 | 1 = 0) {
  return crewChildLabel(project, depth)
}

// A real board a crew's member sees beside the crew's shadow is a label: it opens nothing and shows no tasks here.
function openRow(project: Project) {
  if (!isLabelRow(project)) openProject(project.id)
}

// ─── Workspaces ────────────────────────────────────────────
// Every board this person may open is in the list, under the workspace it is in. The headings show once there is more
// than one workspace, and each folds; the folded ones are remembered in this browser.
const FOLDED_KEY = 'taskmanager.workspaces.folded'
const folded = ref<string[]>([])
const groups = computed(() => workspaceGroups(treeRows.value, { projects: listedProjects.value, teams: teams.value, activeTeamId: activeTeamId.value }))
const showHeadings = computed(() => groups.value.length > 1)

onMounted(() => {
  try {
    folded.value = JSON.parse(localStorage.getItem(FOLDED_KEY) ?? '[]') as string[]
  } catch {
    folded.value = []
  }
})

function isFolded(key: string) {
  return showHeadings.value && folded.value.includes(key)
}

function toggleGroup(key: string) {
  folded.value = folded.value.includes(key) ? folded.value.filter(other => other !== key) : [...folded.value, key]
  try {
    localStorage.setItem(FOLDED_KEY, JSON.stringify(folded.value))
  } catch {
    // As with the tree: it works for this visit.
  }
}

// The line under a board's name, in two parts. `start` (the customer, the time) may truncate. `end` (the read-only
// marker and the task count) never does: a cut-off count tells the reader nothing, so the long part gives way first.
function rowNote(project: Project) {
  const customer = project.customerName ? `${project.customerName} · ` : ''
  if (isLabelRow(project)) return { start: `${customer}crew's real board`, end: 'read-only' }
  const kind = project.role === 'crew_home' ? 'crew home · ' : ''
  const marker = project.readOnly ? 'read-only · ' : ''
  return {
    start: `${kind}${customer}${relativeTime(project.updatedAt)}`,
    end: `${marker}${countLabel(project)} ${countsFor(project).total === 1 ? 'task' : 'tasks'}`
  }
}

// Opening a shadow board from the URL, or from the board header's link, opens the tree it sits in. It runs again
// once the list has loaded, because a board opened by its address is only in the list then.
function openActiveTree() {
  const project = projects.value.find(p => p.id === activeId.value)
  const realId = project?.role === 'shadow' ? project.realBoard?.id : undefined
  if (realId && !openTrees.value.includes(realId)) {
    openTrees.value = [...openTrees.value, realId]
    saveOpenTrees()
  }
}
watch([activeId, ready], openActiveTree)

// ─── Pins ──────────────────────────────────────────────────
// Pins come from every workspace. A pinned board shows its live name from the project list.

onMounted(() => {
  if (!pinsLoaded.value) loadPins().catch(() => {})
  // The open count per board reads the slim task rows (id, board, column), not the full list (Speed, card mwibpggp).
  ensureTaskCounts().catch(() => {})
})
// A team switch can add or drop a membership's boards (joining, leaving), so reload then.
watch(activeTeamId, () => loadPins().catch(() => {}))

function pinName(pin: PinnedBoard) {
  return projects.value.find(p => p.id === pin.projectId)?.name ?? pin.name
}

function pinPlace(pin: PinnedBoard) {
  return [pin.teamName ?? 'Personal Workspace', pin.customerName].filter(Boolean).join(' · ')
}

async function togglePin(projectId: string) {
  try {
    await (isPinned(projectId) ? unpinBoard(projectId) : pinBoard(projectId))
  } catch (error) {
    // The server answers 409 when eight boards are already pinned; say so in its own words.
    const message = (error as { data?: { message?: string } })?.data?.message
    toast.add({ title: message ?? 'Could not change the pin', color: 'error' })
  }
}

// Project creation lives on one surface only: /projects?new=1.
function newProject() {
  navigateTo('/projects?new=1')
}

// "47 tasks" on a board six months old says nothing — almost all of them are
// finished. Counting what is still short of the board's finishing columns says
// how much is left, and the total is still there behind it. The store computes it (taskCounts).

function countsFor(project: Project) {
  return taskCounts.value.get(project.id) ?? { open: 0, total: 0 }
}

function countLabel(project: Project) {
  const { open, total } = countsFor(project)
  return taskCountLabel(open, total, (project.terminalColumnIds?.length ?? 0) > 0)
}

function countTitle(project: Project) {
  const { open, total } = countsFor(project)
  return project.terminalColumnIds?.length ? `${open} open of ${total}` : `${total} in total`
}

// The icon and the open count take the board's health as their tint; the open row is primary (projectKind.ts).
function kindTint(project: Project) {
  return healthTint(project, activeId.value === project.id)
}

// ─── Inline rename / delete ────────────────────────────────

const renamingId = ref<string | null>(null)
const renameValue = ref('')

async function startRename(project: { id: string, name: string }) {
  renamingId.value = project.id
  renameValue.value = project.name
  // A `ref` inside v-for collects into an array, so the one mounted input is
  // picked up from the DOM instead.
  await nextTick()
  document.querySelector<HTMLInputElement>('[data-project-rename]')?.select()
}

async function commitRename(project: { id: string, name: string }) {
  const id = renamingId.value
  const name = renameValue.value.trim()
  renamingId.value = null
  if (id && name && name !== project.name) {
    await renameProject(id, name)
    if (isPinned(id)) loadPins().catch(() => {})
  }
}

const WORKSPACE_LINKS = [
  { to: '/projects/home', label: 'Home', icon: 'i-lucide-house' },
  { to: '/projects/inbox', label: 'Inbox', icon: 'i-lucide-inbox' },
  { to: '/projects/my-tasks', label: 'My tasks', icon: 'i-lucide-circle-check' },
  { to: '/projects/browse', label: 'All projects', icon: 'i-lucide-folder-search' },
  // Goals, Portfolios and Timesheet are in the sidebar's Planning group (AppSidebar), once.
  { to: '/projects/profile', label: 'Profile', icon: 'i-lucide-user-round' }
]

const deleteTarget = ref<{ id: string, name: string, crewBoard?: boolean } | null>(null)
// The board whose management token dialog is open ("Put an AI crew to work on this board").
const managementBoard = ref<{ id: string, name: string, crewSlug?: string | null } | null>(null)

async function confirmDelete() {
  const target = deleteTarget.value
  deleteTarget.value = null
  if (!target) return
  await deleteProject(target.id, target.crewBoard)
  if (isPinned(target.id)) loadPins().catch(() => {})
  if (activeId.value === target.id) navigateTo('/projects')
}

// The "…" trigger is hidden until hover on a fine pointer (a mouse). Below lg, and on any screen
// without a hover, it stays visible on every row, so no control is tapped unseen.
const menuTriggerClass = 'mt-0.5 shrink-0 opacity-100 transition-opacity lg:opacity-0 lg:group-hover:opacity-100 lg:focus-visible:opacity-100'

// A pinned row has the same menu as a board row. While the list loads there is no project to build the menu from, so
// it carries only the pin.
function pinMenuItems(pin: PinnedBoard) {
  const project = projects.value.find(p => p.id === pin.projectId)
  if (project) return menuItems(project)
  return [[{
    label: 'Unpin',
    icon: 'i-lucide-pin-off',
    onSelect: () => togglePin(pin.projectId)
  }]]
}

// The delete of a crew's shadow board that the server says this person may make: confirmed first, then the crew route.
function crewDeleteItem(project: Project) {
  return {
    label: 'Delete board',
    icon: 'i-lucide-trash-2',
    color: 'error' as const,
    onSelect: () => { deleteTarget.value = { id: project.id, name: project.name, crewBoard: true } }
  }
}

// "Update this crew's kit": copies the fire-and-forget prompt; it needs no token, the kit is public.
async function copyCrewUpdatePrompt() {
  try {
    await navigator.clipboard.writeText(crewUpdatePrompt(window.location.origin))
    toast.add({ title: 'Update prompt copied', description: 'Paste it into the agent that runs the crew.', icon: 'i-lucide-check' })
  } catch {
    toast.add({ title: 'Could not copy the prompt', color: 'error' })
  }
}

// Anyone may pin a board they can open; a customer's board is the organisation's to rename or delete.
function menuItems(project: Project) {
  const pinned = isPinned(project.id)
  const pin = [{
    label: pinned ? 'Unpin' : 'Pin to sidebar',
    icon: pinned ? 'i-lucide-pin-off' : 'i-lucide-pin',
    onSelect: () => togglePin(project.id)
  }]
  // The two agent links sit next to the pin: the Connect window for this board, and the one crew action for it.
  const agent = [
    {
      label: 'Connect your Claude',
      icon: 'i-lucide-plug',
      onSelect: () => { void navigateTo({ path: '/connect', query: { board: project.id } }) }
    },
    {
      // A crew's own board gets the same window for that crew's token (card mwdd9d2vtgqhfr6izq).
      label: project.crew?.slug ? 'Manage this crew' : 'Put an AI crew to work on this board',
      icon: 'i-lucide-users-round',
      onSelect: () => { managementBoard.value = { id: project.id, name: project.name, crewSlug: project.crew?.slug ?? null } }
    },
    {
      label: 'Update this crew\'s kit',
      icon: 'i-lucide-refresh-cw',
      onSelect: () => { void copyCrewUpdatePrompt() }
    }
  ]
  // A crew board seen from the other side of the tree is read-only here, so it gets no rename or delete: only the
  // crew's delete, when the server says this person may make it.
  if (project.audience === 'customer' || project.readOnly) return project.crewDeletable ? [pin, agent, [crewDeleteItem(project)]] : [pin, agent]
  const manage: { label: string, icon: string, onSelect: () => unknown }[] = [
    { label: 'Rename', icon: 'i-lucide-pencil', onSelect: () => startRename(project) }
  ]
  // A crew's shadow board this person may delete gets Delete board instead, which confirms and runs the crew route.
  // "Give it a crew" is gone from the menu: the add-a-crew window on the board replaces it.
  const remove = project.crewDeletable
    ? crewDeleteItem(project)
    : {
        label: 'Delete project',
        icon: 'i-lucide-trash-2',
        color: 'error' as const,
        onSelect: () => { deleteTarget.value = project }
      }
  return [pin, agent, manage, [remove]]
}
</script>

<template>
  <div class="flex flex-col gap-0.5">
    <nav
      class="mb-2 flex flex-col gap-0.5 border-b border-default pb-2"
      aria-label="Workspace"
    >
      <NuxtLink
        v-for="link in WORKSPACE_LINKS"
        :key="link.to"
        :to="link.to"
        class="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-muted transition-colors hover:bg-elevated hover:text-default"
        active-class="bg-elevated font-medium text-default"
      >
        <UIcon
          :name="link.icon"
          class="size-4"
        />
        {{ link.label }}
        <span
          v-if="link.to === '/projects/inbox' && inboxUnread"
          class="ml-auto rounded-full bg-primary px-1.5 py-0.5 text-[0.625rem] font-semibold leading-none tabular-nums text-inverted"
          data-inbox-badge
        >{{ inboxUnread > 99 ? '99+' : inboxUnread }}</span>
      </NuxtLink>
    </nav>

    <RunningTimer />

    <template v-if="pins.length">
      <div class="px-2 pb-1">
        <span class="text-xs font-semibold uppercase tracking-wider text-dimmed">Pinned</span>
      </div>
      <div
        v-for="pin in pins"
        :key="pin.projectId"
        class="group flex cursor-pointer items-start gap-2 rounded-lg px-2.5 py-1.5 transition-colors"
        :class="activeId === pin.projectId ? 'bg-elevated' : 'hover:bg-elevated/60'"
        data-pinned-board
        @click="openProject(pin.projectId)"
      >
        <UIcon
          name="i-lucide-pin"
          class="mt-0.5 size-4 shrink-0"
          :class="activeId === pin.projectId ? 'text-primary' : 'text-dimmed group-hover:text-muted'"
        />
        <div class="min-w-0 flex-1">
          <p class="truncate text-sm font-medium leading-snug text-default">
            {{ pinName(pin) }}
          </p>
          <p class="truncate text-xs text-muted">
            {{ pinPlace(pin) }}
          </p>
        </div>
        <!-- The same "…" menu as a board row below, so a tap on the right side opens it, and Unpin is one of its items. -->
        <UDropdownMenu
          :items="pinMenuItems(pin)"
          :content="{ align: 'start', collisionPadding: 12 }"
        >
          <UButton
            icon="i-lucide-ellipsis"
            size="xs"
            color="neutral"
            variant="ghost"
            :class="menuTriggerClass"
            :aria-label="`Options for ${pinName(pin)}`"
            @click.stop
          />
        </UDropdownMenu>
      </div>
      <div class="mb-2 border-b border-default pb-2" />
    </template>

    <div class="flex items-center justify-between px-2 pb-1">
      <span class="text-xs font-semibold uppercase tracking-wider text-dimmed">Projects</span>
      <UButton
        v-if="mayCreate"
        icon="i-lucide-plus"
        size="xs"
        color="neutral"
        variant="ghost"
        aria-label="New project"
        @click="newProject"
      />
    </div>

    <p
      v-if="ready && projects.length === 0 && mayCreate && !teamsPending && !openingTeam"
      class="px-2 py-3 text-xs text-dimmed"
    >
      No projects yet.
      <button
        class="text-primary hover:underline"
        @click="newProject"
      >
        Create one
      </button>
    </p>

    <template
      v-for="group in groups"
      :key="group.key"
    >
      <button
        v-if="showHeadings"
        type="button"
        class="mt-1 flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-xs font-medium text-muted transition-colors hover:bg-elevated/60 hover:text-default max-md:min-h-11"
        :aria-expanded="!isFolded(group.key)"
        :data-workspace-group="group.key"
        @click="toggleGroup(group.key)"
      >
        <UIcon
          :name="isFolded(group.key) ? 'i-lucide-chevron-right' : 'i-lucide-chevron-down'"
          class="size-3.5 shrink-0"
        />
        <span class="min-w-0 truncate">{{ group.label }}</span>
        <span class="ml-auto shrink-0 tabular-nums text-dimmed">{{ group.rows.filter(row => row.depth === 0).length }}</span>
      </button>
      <template
        v-for="{ key, project, depth, shadowCount, open } in isFolded(group.key) ? [] : group.rows"
        :key="key"
      >
        <input
          v-if="renamingId === project.id"
          v-model="renameValue"
          data-project-rename
          class="w-full rounded-lg bg-default px-2.5 py-1.5 text-sm font-medium text-default outline-none ring-1 ring-primary"
          @keydown.enter.prevent="commitRename(project)"
          @keydown.escape="renamingId = null"
          @blur="commitRename(project)"
        >
        <div
          v-else
          class="group flex items-start gap-2 rounded-lg px-2.5 py-1.5 transition-colors"
          :class="[
            isLabelRow(project) ? '' : 'cursor-pointer',
            activeId === project.id ? 'bg-elevated' : isLabelRow(project) ? '' : 'hover:bg-elevated/60',
            depth ? 'ml-6 min-h-11 border-l border-default py-1 pl-3' : ''
          ]"
          :data-board-row="project.role ?? 'board'"
          :data-depth="depth"
          :data-label-row="isLabelRow(project) ? '' : undefined"
          @click="openRow(project)"
        >
          <!-- Every top-level row reserves the arrow's width, so the names line up whether or not the board has crews. -->
          <UButton
            v-if="rowGutter({ depth, shadowCount }) === 'toggle'"
            :icon="open ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
            size="sm"
            color="neutral"
            variant="ghost"
            class="-my-2 -ml-2 min-h-11 min-w-11 shrink-0 justify-center"
            :aria-expanded="open"
            :aria-label="`${open ? 'Hide' : 'Show'} the crew boards of ${project.name}`"
            data-tree-toggle
            @click.stop="toggleTree(project.id)"
          />
          <span
            v-else-if="rowGutter({ depth, shadowCount }) === 'spacer'"
            class="-my-2 -ml-2 min-h-11 min-w-11 shrink-0"
            aria-hidden="true"
            data-tree-spacer
          />
          <UIcon
            :name="kindIcon(project)"
            class="mt-0.5 shrink-0"
            :class="[depth ? 'size-3.5' : 'size-4', kindTint(project)]"
            :data-kind="projectKind(project)"
            :data-health="project.status ?? 'unset'"
          />
          <div class="min-w-0 flex-1">
            <!-- A nested crew reads as the child: a lighter weight and a muted colour, so the project above it is the main item. -->
            <p
              class="truncate leading-snug"
              :class="depth ? 'text-xs font-normal text-muted' : 'text-sm font-medium text-default'"
            >
              {{ boardLabel(project, depth) }}
            </p>
            <p
              class="flex min-w-0 text-xs text-muted"
              :title="countTitle(project)"
            >
              <span class="min-w-0 truncate">{{ rowNote(project).start }}</span>
              <span
                v-if="rowNote(project).end"
                class="shrink-0 whitespace-nowrap"
              >&nbsp;· {{ rowNote(project).end }}</span>
            </p>
          </div>
          <!-- The open count, in the board's health tint: the design's number at the row's right edge. -->
          <span
            v-if="!isLabelRow(project) && countsFor(project).open"
            class="mt-0.5 shrink-0 text-xs font-semibold tabular-nums"
            :class="kindTint(project)"
            :title="countTitle(project)"
            data-open-count
          >{{ countsFor(project).open }}</span>
          <!-- The menu keeps its slot even when invisible, so rows never jump on hover. -->
          <UDropdownMenu
            v-if="!isLabelRow(project)"
            :items="menuItems(project)"
            :content="{ align: 'start', collisionPadding: 12 }"
          >
            <UButton
              icon="i-lucide-ellipsis"
              size="xs"
              color="neutral"
              variant="ghost"
              :class="[menuTriggerClass, 'max-md:min-h-11 max-md:min-w-11']"
              aria-label="Project options"
              @click.stop
            />
          </UDropdownMenu>
        </div>
      </template>
    </template>

    <ManagementTokenDialog
      :open="managementBoard !== null"
      :board="managementBoard"
      @update:open="(v: boolean) => { if (!v) managementBoard = null }"
    />

    <UModal
      :open="deleteTarget !== null"
      :title="deleteTarget?.crewBoard ? 'Delete crew board?' : 'Delete project?'"
      :description="deleteTarget?.crewBoard ? 'Its tasks, comments and files are deleted for good, and the crew stops working on its real board. This cannot be undone.' : 'Columns, tasks and updates are deleted with it. This cannot be undone.'"
      :ui="{ footer: 'justify-end' }"
      @update:open="(v: boolean) => { if (!v) deleteTarget = null }"
    >
      <template #footer>
        <UButton
          label="Cancel"
          color="neutral"
          variant="ghost"
          @click="deleteTarget = null"
        />
        <UButton
          :label="deleteTarget?.crewBoard ? 'Delete board' : 'Delete project'"
          color="error"
          @click="confirmDelete"
        />
      </template>
    </UModal>
  </div>
</template>

<script setup lang="ts">
import type { ProjectTask } from '~/composables/useProjects'
import { taskCountLabel, terminalColumnIds } from '#shared/utils/board'
import { boardLoadMessage, isBoardId } from '~/utils/boardLoad'
import { queryForView } from '~/utils/projectViewQuery'
import { initialsOf } from '~/utils/avatarInitials'
import { tagChipAttrs } from '~/utils/tagColors'
import { boardLabelColor, boardPeople as projectPeople } from '~/composables/useProjects'
import { UNASSIGNED, personLabel } from '~/utils/boardFilter'
import { queryWithoutTask, taskPanelPath, taskQueryAsPanelAddress } from '~/utils/taskPanelUrl'
import { panelTaskById } from '~/utils/subtaskPanel'

// One page for the board and for its task panel addresses: the same key keeps the board mounted while the panel opens.
definePageMeta({ layout: 'app', key: route => `projects/${route.params.id}` })

const route = useRoute()
// The instance admin may load a backup into a crew's board, which everyone else only reads (owner, 2026-11-12).
const { isInstanceAdmin } = useAuth()
const importOpen = ref(false)

const {
  activeProject,
  isCustomerView,
  isReadOnlyBoard,
  loadBoard,
  board,
  boardColumns,
  renameProject,
  setProjectCustomer,
  updateProjectSharing,
  unarchiveProject,
  activeTags,
  searchText,
  setSearchText,
  boardTagCounts,
  toggleTagFilter,
  clearTagFilter,
  assigneeFilter,
  boardFiltering,
  toggleAssigneeFilter,
  clearAssigneeFilter,
  compactCards,
  toggleCompactCards,
  restoreCompactCards,
  showTrashed,
  trashedCount,
  toggleShowTrashed,
  isTrashed,
  crewBoard,
  linkedCrews,
  subtasks
} = useProjects()

const projectId = computed(() => route.params.id as string)
// The board's own component, for the New task button in the view row (its newTask opens the first column's composer).
const boardRef = ref<{ newTask: () => void } | null>(null)

const VIEWS = [
  { key: 'overview', label: 'Overview', icon: 'i-lucide-layout-dashboard' },
  { key: 'board', label: 'Board', icon: 'i-lucide-kanban' },
  { key: 'office', label: 'Office', icon: 'i-lucide-building-2' },
  { key: 'list', label: 'List', icon: 'i-lucide-list' },
  { key: 'timeline', label: 'Timeline', icon: 'i-lucide-gantt-chart' },
  { key: 'calendar', label: 'Calendar', icon: 'i-lucide-calendar-days' },
  { key: 'dashboard', label: 'Dashboard', icon: 'i-lucide-chart-column' },
  { key: 'messages', label: 'Messages', icon: 'i-lucide-message-square' },
  { key: 'time', label: 'Time', icon: 'i-lucide-clock' },
  { key: 'files', label: 'Files', icon: 'i-lucide-paperclip' },
  { key: 'settings', label: 'Settings', icon: 'i-lucide-settings' }
] as const

// Time, messages and settings are the team's own: a customer's contact has no tab for them.
const STAFF_ONLY_VIEWS: string[] = ['messages', 'time', 'settings']
// The office is a crew's: it shows on a crew board, and on a real board a crew is linked to. Only the team's staff see it.
const visibleViews = computed(() => VIEWS.filter(v => (v.key !== 'office' || crewBoard.value || linkedCrews.value.length > 0) && (!STAFF_ONLY_VIEWS.includes(v.key) || !isCustomerView.value)))

const tabViews = computed(() => visibleViews.value.filter(v => v.key !== 'settings'))
// Overview, Messages, Time and Files sit under the More menu (the owner's design, page06); the rest stay tabs.
// The office is no panel of this page, so ?view=office falls back to the board instead of showing files.
// The view a person last chose on a board is the one a visit without ?view= opens (the design: remembered per board).
// It is kept in this browser only; a link that names a view still wins. A browser that refuses storage remembers nothing.
const lastViewKey = (id: string) => `tm-last-view:${id}`
function rememberedView(id: string): string | null {
  try {
    return localStorage.getItem(lastViewKey(id))
  } catch {
    return null
  }
}
function rememberView(id: string, key: string) {
  try {
    localStorage.setItem(lastViewKey(id), key)
  } catch {
    // Storage refused: the choice is only for this visit.
  }
}
const view = computed(() => {
  const available = visibleViews.value.filter(v => v.key !== 'office')
  const fromLink = available.find(v => v.key === route.query.view)?.key
  if (fromLink) return fromLink
  const remembered = projectId.value ? rememberedView(projectId.value) : null
  return available.find(v => v.key === remembered)?.key ?? 'board'
})

function setView(key: string) {
  if (projectId.value) rememberView(projectId.value, key)
  navigateTo({ path: route.path, query: queryForView(route.query, key) }, { replace: true })
}

// The office is a page of its own, not a view of the board: the tab leads there. On a real board with more than one
// crew, the tab opens a menu of them instead (see officeCrewItems), and each item leads to that crew's office.
function openOffice(crewId?: string) {
  navigateTo(crewId ? `/office/${projectId.value}?crew=${crewId}` : `/office/${projectId.value}`)
}
const officeCrewItems = computed(() => linkedCrews.value.map(crew => ({
  label: crew.name,
  icon: 'i-lucide-building-2',
  onSelect: () => openOffice(crew.id)
})))

// The view switcher's row: the five main views as tabs, in the design's order (page 01); every other view sits under More.
const PRIMARY_VIEWS = ['board', 'list', 'calendar', 'timeline', 'dashboard']
const primaryViews = computed(() => PRIMARY_VIEWS
  .map(key => tabViews.value.find(v => v.key === key))
  .filter((v): v is NonNullable<typeof v> => Boolean(v)))
const moreViews = computed(() => tabViews.value.filter(v => !PRIMARY_VIEWS.includes(v.key)))
const moreItems = computed(() => moreViews.value.flatMap((v) => {
  if (v.key === 'office' && linkedCrews.value.length > 1) return officeCrewItems.value
  return [{
    label: v.label,
    icon: v.icon,
    onSelect: () => (v.key === 'office' ? openOffice() : setView(v.key))
  }]
}))

// The tab row scrolls sideways on a phone. Its edges fade where tabs are cut off,
// so it is clear that the row goes on.
const tabsEl = ref<HTMLElement | null>(null)
const moreLeft = ref(false)
const moreRight = ref(false)
function updateTabCues() {
  const el = tabsEl.value
  if (!el) return
  moreLeft.value = el.scrollLeft > 1
  moreRight.value = el.scrollLeft + el.clientWidth < el.scrollWidth - 1
}
const tabsMaskStyle = computed(() => {
  if (!moreLeft.value && !moreRight.value) return {}
  const start = moreLeft.value ? 'transparent 0, black 2.5rem' : 'black 0'
  const end = moreRight.value ? 'black calc(100% - 2.5rem), transparent 100%' : 'black 100%'
  const mask = `linear-gradient(to right, ${start}, ${end})`
  return { maskImage: mask, WebkitMaskImage: mask }
})
watch(visibleViews, () => nextTick(updateTabCues))
// The Filter's assignee rows: everyone the board's tasks can be assigned to, and the name the Filter button shows.
const assignablePeople = computed(() => projectPeople())
const assigneeFilterLabel = computed(() => {
  if (assigneeFilter.value === null) return ''
  if (assigneeFilter.value === UNASSIGNED) return 'Unassigned'
  const person = assignablePeople.value.find(p => p.id === assigneeFilter.value)
  return person ? personLabel(person) : 'Assignee'
})
onMounted(() => {
  restoreCompactCards()
  updateTabCues()
  window.addEventListener('resize', updateTabCues)
})
onBeforeUnmount(() => window.removeEventListener('resize', updateTabCues))

const loadFailed = ref(false)
// Why the board did not load, for the sentence the page shows (boardLoad.ts): a bad id, or the HTTP status of the failure.
const loadInvalidId = ref(false)
const loadFailStatus = ref<number | null>(null)
// The team a board that will not open here belongs to, when the caller is in that team.
const teamHint = ref<{ teamId: string, teamName: string } | null>(null)

const { switchWorkspace, switchToBoard } = useWorkspace()
// The board the workspace was last switched for (openBoard).
let switchedFor: string | null = null

async function openBoard(id: string): Promise<void> {
  loadFailed.value = false
  loadInvalidId.value = false
  loadFailStatus.value = null
  teamHint.value = null
  try {
    await loadBoard(id)
  } catch (error) {
    // Deleted in another tab, a board from a workspace this session no longer has, or a request that timed out:
    // the spinner must never stay. The sentence says which (boardLoadMessage).
    const failure = error as { statusCode?: number, status?: number } | null
    // A link to a board in another workspace of this person opens it there, instead of asking them to switch first. Once per
    // board, so a board that still does not open shows its sentence.
    if ((failure?.statusCode ?? failure?.status) === 404 && switchedFor !== id) {
      switchedFor = id
      if (await switchToBoard(id).catch(() => false) && projectId.value === id) return openBoard(id)
    }
    loadFailStatus.value = failure?.statusCode ?? failure?.status ?? null
    loadFailed.value = true
    teamHint.value = await $fetch<{ teamId: string, teamName: string }>(`/api/projects/${id}/team-hint`).catch(() => null)
  }
}

watch(projectId, (id) => {
  if (!id) return
  // A bad id (for example a hyphen) is not a board: the page says so instead of spinning.
  if (!isBoardId(id)) {
    loadFailed.value = true
    loadInvalidId.value = true
    return
  }
  openBoard(id)
}, { immediate: true })

// The board's team is one click away: switch the workspace to it and open the board.
async function switchToHintTeam() {
  const hint = teamHint.value
  if (!hint) return
  await setActiveTeam(hint.teamId)
  await refreshProjects()
  await openBoard(projectId.value)
}

// ─── Task panel ────────────────────────────────────────────

// The open task is in the path: /projects/<id>/<task>. Opening one pushes an entry, so Back and Forward open and close the
// panel; closing goes back to the plain board address.
const drawerTaskId = computed<string | null>(() => {
  const id = route.params.task
  return typeof id === 'string' && id ? id : null
})

// The panel's code loads apart from the board: at once for a link to a task, else when the board is drawn, so the first click
// does not wait for it.
// It is put on the page only after the page is mounted: a part that is still loading would hold the first frame back.
const panelWanted = ref(false)
if (route.params.task || route.query.task) import('~/components/kanban/TaskDrawer.vue').catch(() => {})
onMounted(() => {
  if (drawerTaskId.value) {
    panelWanted.value = true
    return
  }
  onNuxtReady(() => {
    panelWanted.value = true
  })
})
watch(drawerTaskId, (id) => {
  if (id) panelWanted.value = true
})

// Opens a card's panel. A comment, when given, stays in the path (/projects/<id>/<task>/<comment>), so the panel jumps to it.
// The click is answered in the next frame with the panel's title and text (TaskPanelPreview.vue); the panel is built after
// that frame is on screen, and takes its place.
const previewTask = shallowRef<ProjectTask | null>(null)
let previewTimer: ReturnType<typeof setTimeout> | null = null
function endPreview() {
  if (previewTimer) clearTimeout(previewTimer)
  previewTimer = null
  previewTask.value = null
}
onBeforeUnmount(endPreview)
function openDrawerTask(taskId: string, commentId?: string | null) {
  const open = () => navigateTo({ path: taskPanelPath(String(route.params.id), taskId, commentId), query: queryWithoutTask(route.query) })
  const task = drawerTaskId.value || !board.value ? null : panelTaskById(taskId, board.value.tasks, subtasks.value)
  if (!task) return void open()
  previewTask.value = task
  // Whatever happens to the panel, the preview does not stay.
  previewTimer = setTimeout(endPreview, 5000)
  requestAnimationFrame(() => setTimeout(open))
}

function closeDrawer() {
  navigateTo({ path: taskPanelPath(String(route.params.id)), query: queryWithoutTask(route.query) }, { replace: true })
}

// ─── The picture of the last visit ─────────────────────────

// Until the board is drawn the page shows how it looked last time (utils/pagePicture.ts). A card that was clicked on the
// picture opens as soon as the board is there.
onMounted(() => {
  const stop = watch(() => Boolean(board.value) || loadFailed.value, (drawn) => {
    if (!drawn) return
    nextTick(() => {
      stop()
      requestAnimationFrame(() => {
        const clicked = endPicture()
        if (clicked && !drawerTaskId.value) openDrawerTask(clicked)
      })
    })
  }, { immediate: true })
})
// A new one is taken once the board has been still for a moment: of the board alone, as an address without extras opens it.
let pictureTimer: ReturnType<typeof setTimeout> | null = null
watch([board, () => route.fullPath, boardFiltering, showTrashed], () => {
  if (pictureTimer) clearTimeout(pictureTimer)
  pictureTimer = setTimeout(() => {
    const path = `/projects/${projectId.value}`
    if (!board.value || loadFailed.value || route.fullPath !== path || boardFiltering.value || showTrashed.value) return
    const take = () => void takePicture(path)
    if ('requestIdleCallback' in window) requestIdleCallback(take, { timeout: 5000 })
    else take()
  }, 3000)
}, { immediate: true })
onBeforeUnmount(() => {
  if (pictureTimer) clearTimeout(pictureTimer)
})

// The old deep link ?task=<id>[&comment=<id>] (outside links, saved bookmarks) is rewritten to the path form, once. The
// comment stays in the query, so the panel can jump to it; the panel removes it after the jump.
watch(() => route.query.task, () => {
  const address = taskQueryAsPanelAddress(String(route.params.id), route.query)
  if (address) navigateTo({ path: address.path, query: address.query }, { replace: true })
}, { immediate: true })

// A subtask is kept beside the cards (useProjects), so its address is looked up in both lists (subtaskPanel.ts).
const drawerTask = computed<ProjectTask | null>(() =>
  drawerTaskId.value && board.value ? panelTaskById(drawerTaskId.value, board.value.tasks, subtasks.value) : null
)

// A task URL whose task is not on this board (or cannot be read here): the board opens with no panel, and says so.
const unknownTask = computed(() => Boolean(drawerTaskId.value && board.value && !drawerTask.value))

// ─── Project name (inline rename) ──────────────────────────

const renaming = ref(false)
const nameDraft = ref('')
const nameEl = ref<HTMLInputElement | null>(null)

async function startRename() {
  if (!activeProject.value || isCustomerView.value) return
  nameDraft.value = activeProject.value.name
  renaming.value = true
  await nextTick()
  nameEl.value?.select()
}

async function commitRename() {
  const name = nameDraft.value.trim()
  const project = activeProject.value
  renaming.value = false
  if (project && name && name !== project.name) await renameProject(project.id, name)
}

async function unarchiveNow() {
  const project = activeProject.value
  if (!project) return
  await unarchiveProject(project.id)
}

// Whether the person asked to hear about every new task here. It comes with the board answer (see the sync below),
// so opening a board makes no request of its own for it.
const boardWatch = useBoardWatch(() => projectId.value)

// The trash entry earns its place only when there is something in it — or when
// it is already on, so there is a way back. A board with nothing deleted looks
// exactly as it did before.
const projectMenu = computed(() => {
  const trash = trashedCount.value > 0 || showTrashed.value
    ? [[{
        label: showTrashed.value ? 'Hide trashed' : `Show trashed (${trashedCount.value})`,
        icon: showTrashed.value ? 'i-lucide-eye-off' : 'i-lucide-trash-2',
        onSelect: () => { toggleShowTrashed() }
      }]]
    : []

  return [
    [
      { label: 'Rename project', icon: 'i-lucide-pencil', onSelect: startRename },
      { label: boardWatch.watching.value ? 'Stop notifying me of new tasks' : 'Notify me of new tasks', icon: boardWatch.watching.value ? 'i-lucide-bell-off' : 'i-lucide-bell', onSelect: () => boardWatch.set(!boardWatch.watching.value) },
      { label: 'Settings', icon: 'i-lucide-settings', onSelect: () => setView('settings') }
    ],
    ...trash
  ]
})

// The open board knows its own columns, so the count is read from them live
// rather than from the shape cached with the project list.
// Trashed rows are only in state while "Show trashed" is on, and they are not
// part of how much work the board holds.
const liveColumns = computed(() => boardColumns.value.filter(column => !isTrashed(column)))
const liveTasks = computed(() => (board.value?.tasks ?? []).filter(task => !isTrashed(task)))

const taskCount = computed(() => liveTasks.value.length)

const taskCountText = computed(() => {
  const terminal = new Set(terminalColumnIds(liveColumns.value))
  const open = liveTasks.value.filter(task => !terminal.has(task.columnId)).length
  return taskCountLabel(open, liveTasks.value.length, terminal.size > 0)
})

const taskCountTitle = computed(() => {
  const terminal = new Set(terminalColumnIds(liveColumns.value))
  const tasks = liveTasks.value
  if (!terminal.size) return `${tasks.length} in total`
  return `${tasks.filter(task => !terminal.has(task.columnId)).length} open of ${tasks.length}`
})

// ─── Customer ──────────────────────────────────────────────

// Only an organisation's boards can belong to a customer; a personal board has
// nobody to share with.
const { activeTeamId, setActiveTeam, teams } = useTeams()
// The team a board belongs to, for the top-bar crumb "Team › Project". Empty for a board with no team.
const teamName = computed(() => {
  const id = activeProject.value?.teamId
  return id ? (teams.value.find(team => team.id === id)?.name ?? null) : null
})
// The project's health, as set on Overview, shown as a chip in the top bar. Nothing is shown when no status is set.
const HEALTH = {
  on_track: { label: 'On track', tone: 'tm-tone-ok', dot: 'tm-dot-ok' },
  at_risk: { label: 'At risk', tone: 'tm-tone-warn', dot: 'tm-dot-warn' },
  off_track: { label: 'Off track', tone: 'tm-tone-danger', dot: 'tm-dot-danger' }
} as const
const healthChip = computed(() => {
  const status = activeProject.value?.status
  return status ? HEALTH[status] : null
})
const { refresh: refreshProjects, boardMembers, boardWatching } = useProjects()
// Who is on the board, for the avatars in the top bar: the members list, four shown and a count after. It comes with the
// board answer (useProjects), so a visit makes no request of its own for it. A customer sees none.
const boardPeople = computed(() => isCustomerView.value ? [] : boardMembers.value)
// The notify flag from the board answer, shown in the board's menu.
watch(boardWatching, (value) => {
  boardWatch.watching.value = value
}, { immediate: true })
const { customers, ensureLoaded: ensureCustomers } = useCustomers()
const toast = useToast()

const canPickCustomer = computed(() => Boolean(activeTeamId.value) && !isCustomerView.value)

watch(canPickCustomer, (can) => {
  if (can) ensureCustomers().catch(() => {})
}, { immediate: true })

async function pickCustomer(customerId: string | null, customerName: string | null) {
  const project = activeProject.value
  // "Team only" is always sent: it also ends a share left behind on a project that already reads as Team only.
  if (!project || (customerId !== null && project.customerId === customerId)) return
  try {
    await setProjectCustomer(project.id, customerId, customerName)
  } catch {
    toast.add({ title: 'Could not change the customer', icon: 'i-lucide-alert-triangle', color: 'error' })
  }
}

const customerMenu = computed(() => [
  [{
    label: 'Team only',
    icon: 'i-lucide-lock',
    onSelect: () => pickCustomer(null, null)
  }],
  customers.value.map(c => ({
    label: c.name,
    icon: c.id === activeProject.value?.customerId ? 'i-lucide-check' : 'i-lucide-building-2',
    onSelect: () => pickCustomer(c.id, c.name)
  }))
])

// ─── Crew tree ─────────────────────────────────────────────

// The real board of a shadow is a link only when this person belongs to its workspace (the server sets `openable`).
// Otherwise, a crew's member, the breadcrumb names it without a link.
const realBoardOpenable = computed(() => activeProject.value?.realBoard?.openable === true)

// Opening the real board: a board in another workspace switches to it first, as the team switcher does.
async function openRealBoard() {
  const real = activeProject.value?.realBoard
  if (!real) return
  if (real.teamId && real.teamId !== activeTeamId.value) await switchWorkspace(real.teamId)
  await navigateTo(`/projects/${real.id}`)
}

// The shadow boards of a real board, one menu entry each. The list brings them (only the ones this person sees).
const shadowMenu = computed(() => [
  (activeProject.value?.shadows ?? []).map(shadow => ({
    label: `crew: ${shadow.crewName}`,
    icon: 'i-lucide-users-round',
    onSelect: () => navigateTo(`/projects/${shadow.id}`)
  }))
])

// ─── Sharing ───────────────────────────────────────────────

const publicLink = computed(() =>
  activeProject.value && import.meta.client
    ? `${window.location.origin}/public/project/${activeProject.value.id}`
    : ''
)

function saveSharing(isPublic: boolean, publicUntil: number | null) {
  return updateProjectSharing(projectId.value, isPublic, publicUntil)
}

useSeoMeta({
  title: computed(() => activeProject.value?.name || 'Projects')
})
</script>

<template>
  <div class="flex min-w-0 flex-1 flex-col">
    <p
      v-if="isReadOnlyBoard"
      class="shrink-0 border-b border-default bg-elevated px-4 py-1.5 text-xs text-muted lg:px-6"
      data-readonly-board
    >
      This is a crew's board. You can read it here; only the crew's team changes it.
      <button
        v-if="isInstanceAdmin && activeProject"
        type="button"
        class="ml-2 rounded border border-default px-2 py-0.5 text-default transition-colors hover:bg-default"
        data-load-backup
        @click="importOpen = true"
      >
        Load a backup into this board
      </button>
    </p>
    <UModal
      v-if="isInstanceAdmin && isReadOnlyBoard && activeProject"
      v-model:open="importOpen"
      title="Load a backup into this board"
      description="Choose a board backup file. You see what it would add before anything is written."
      :ui="{ content: 'max-w-lg' }"
    >
      <template #body>
        <div data-load-backup-dialog>
          <KanbanBoardImport
            :project-id="activeProject.id"
            @imported="loadBoard(activeProject.id)"
          />
        </div>
      </template>
    </UModal>
    <!-- The crew tree: a shadow board links back to the real board it works for -->
    <nav
      v-if="activeProject?.realBoard"
      class="flex min-w-0 shrink-0 flex-wrap items-center gap-x-1 px-4 pt-2 text-xs text-muted lg:px-6"
      aria-label="Breadcrumb"
      data-shadow-breadcrumb
    >
      <button
        v-if="realBoardOpenable"
        type="button"
        class="inline-flex min-h-11 min-w-0 items-center rounded px-1 transition-colors hover:text-default hover:underline"
        data-real-board-link
        @click="openRealBoard"
      >
        <span class="truncate">{{ activeProject.realBoard.name }}</span>
      </button>
      <span
        v-else
        class="inline-flex min-h-11 min-w-0 items-center px-1"
        data-real-board-name
      >
        <span class="truncate">{{ activeProject.realBoard.name }}</span>
      </span>
      <span aria-hidden="true">›</span>
      <span class="px-1">(shadow)</span>
    </nav>
    <!-- Team › Project: the crumb above the board header. A shadow board has its own crumb (above), so it is left out here. -->
    <nav
      v-if="activeProject && !activeProject.realBoard && teamName"
      class="flex min-w-0 shrink-0 flex-wrap items-center gap-x-1 px-4 pt-2 text-xs text-muted lg:px-6"
      aria-label="Breadcrumb"
      data-team-crumb
    >
      <span class="truncate">{{ teamName }}</span>
      <span aria-hidden="true">›</span>
      <span class="truncate text-default">{{ activeProject.name }}</span>
    </nav>
    <!-- Board header: the name, the crew and customer badges and the task count go into the shared top bar's title;
         the label filter, settings, share and options go into its actions. -->
    <Teleport
      defer
      to="#app-topbar-title"
    >
      <div class="flex min-w-0 flex-1 items-center gap-2">
        <input
          v-if="renaming"
          ref="nameEl"
          v-model="nameDraft"
          class="min-w-0 max-w-80 flex-1 rounded bg-elevated px-2 py-1 text-base font-semibold text-default outline-none ring-1 ring-primary"
          @keydown.enter.prevent="commitRename"
          @keydown.escape="renaming = false"
          @blur="commitRename"
        >
        <button
          v-else
          class="min-w-0 flex-1 rounded px-1 py-0.5 text-left text-base font-semibold text-default transition-colors lg:truncate"
          :class="[isCustomerView ? 'cursor-default' : 'hover:bg-elevated', /\s/.test(activeProject?.name ?? '') ? 'max-lg:line-clamp-2 max-lg:break-normal' : 'max-lg:truncate']"
          :title="activeProject?.name"
          @click="startRename"
        >
          {{ activeProject?.name ?? 'Board' }}
        </button>

        <UDropdownMenu
          v-if="activeProject?.shadows?.length"
          :items="shadowMenu"
          :content="{ align: 'start' }"
        >
          <UButton
            size="sm"
            color="neutral"
            variant="soft"
            icon="i-lucide-users-round"
            class="min-h-11 shrink-0"
            data-shadow-entry
          >
            Shadow boards ({{ activeProject.shadows.length }})
          </UButton>
        </UDropdownMenu>

        <span
          v-if="healthChip"
          class="tm-chip shrink-0"
          :class="healthChip.tone"
          data-health-chip
        >
          <span
            class="tm-dot"
            :class="healthChip.dot"
          />
          {{ healthChip.label }}
        </span>

        <UDropdownMenu
          v-if="canPickCustomer"
          :items="customerMenu"
          :content="{ align: 'start' }"
        >
          <UButton
            size="xs"
            color="neutral"
            variant="soft"
            :icon="activeProject?.customerId ? 'i-lucide-building-2' : 'i-lucide-lock'"
            class="shrink-0"
          >
            {{ activeProject?.customerName ?? 'Team only' }}
          </UButton>
        </UDropdownMenu>
        <UBadge
          v-else-if="activeProject?.customerName"
          size="sm"
          color="neutral"
          variant="soft"
          icon="i-lucide-building-2"
          class="shrink-0"
        >
          {{ activeProject.customerName }}
        </UBadge>

        <span
          class="shrink-0 text-xs text-dimmed max-sm:hidden"
          :title="taskCountTitle"
        >
          {{ taskCountText }} {{ taskCount === 1 ? 'task' : 'tasks' }}
        </span>

        <!-- Who is on the board: the first four as avatars, then a count. -->
        <span
          v-if="boardPeople.length"
          class="flex shrink-0 items-center pl-1"
          data-board-avatars
        >
          <UAvatar
            v-for="person in boardPeople.slice(0, 4)"
            :key="person.id"
            :src="person.image || undefined"
            :alt="person.name"
            :text="initialsOf(person.name, null)"
            size="xs"
            class="-ml-1.5 ring-2 ring-default"
            :title="person.name"
          />
          <span
            v-if="boardPeople.length > 4"
            class="tm-chip -ml-1.5"
            data-board-avatars-more
          >+{{ boardPeople.length - 4 }}</span>
        </span>
      </div>
    </Teleport>
    <Teleport
      defer
      to="#app-topbar-actions"
    >
      <div class="flex shrink-0 items-center gap-1">
        <!-- Settings lives here, not in the tab row: at 1280 px the last tab was cut off -->
        <UButton
          v-if="activeProject && !isCustomerView"
          icon="i-lucide-settings"
          size="xs"
          :color="view === 'settings' ? 'primary' : 'neutral'"
          :variant="view === 'settings' ? 'soft' : 'ghost'"
          aria-label="Project settings"
          class="max-sm:hidden"
          data-project-settings
          @click="setView('settings')"
        >
          <span class="hidden sm:inline">Settings</span>
        </UButton>

        <!-- Who may share decides what shows: a project admin or a manager guest gets the dialog,
             any other team member the public-link popover, and an outside reader nothing. -->
        <BoardShare
          v-if="activeProject && !isReadOnlyBoard"
          :project-id="activeProject.id"
          :project-name="activeProject.name"
          :outside-reader="isCustomerView"
          :is-public="activeProject.isPublic"
          :public-until="activeProject.publicUntil"
          :public-link="publicLink"
          :save-sharing="saveSharing"
        >
          <template #fallback>
            <SharePopover
              subject="board"
              :is-public="activeProject.isPublic"
              :public-until="activeProject.publicUntil"
              :link="publicLink"
              :save="saveSharing"
            />
          </template>
        </BoardShare>

        <UDropdownMenu
          v-if="!isCustomerView"
          :items="projectMenu"
        >
          <UButton
            icon="i-lucide-ellipsis"
            size="xs"
            color="neutral"
            variant="ghost"
            aria-label="Project options"
          />
        </UDropdownMenu>
      </div>
    </Teleport>

    <!-- Archived: out of the lists and its rules are paused; the board itself stays usable -->
    <div
      v-if="activeProject?.archivedAt"
      class="flex flex-wrap items-center gap-3 border-b border-warning/40 bg-warning/10 px-4 py-2 text-sm text-default lg:px-6"
      data-archived-banner
    >
      <span class="inline-flex items-center gap-1.5 font-medium">
        <UIcon
          name="i-lucide-archive"
          class="size-4 text-warning"
        />
        Archived
      </span>
      <span class="min-w-0 flex-1 text-muted">
        Hidden from the project lists and its rules are paused. Tasks can still be edited.
      </span>
      <UButton
        v-if="!isCustomerView"
        label="Unarchive"
        icon="i-lucide-archive-restore"
        color="neutral"
        variant="outline"
        size="sm"
        data-unarchive
        @click="unarchiveNow"
      />
    </div>

    <!-- The view row: the tabs scroll on a phone; Filter, search in this board and New task stay in view at the right. -->
    <div class="flex flex-wrap items-center gap-2 border-b border-default px-4 lg:px-6">
      <nav
        ref="tabsEl"
        class="flex min-w-0 flex-1 basis-full items-center gap-1 overflow-x-auto py-1 lg:basis-0"
        aria-label="Project views"
        :style="tabsMaskStyle"
        @scroll="updateTabCues"
      >
        <template
          v-for="v in primaryViews"
          :key="v.key"
        >
          <UDropdownMenu
            v-if="v.key === 'office' && linkedCrews.length > 1"
            :items="officeCrewItems"
          >
            <button
              class="relative flex shrink-0 items-center gap-1.5 px-2.5 py-2 text-sm text-muted transition-colors hover:text-default"
            >
              <UIcon
                :name="v.icon"
                class="size-4"
              />
              {{ v.label }}
              <span class="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-primary opacity-0" />
            </button>
          </UDropdownMenu>
          <button
            v-else
            class="relative flex shrink-0 items-center gap-1.5 px-2.5 py-2 text-sm transition-colors"
            :class="view === v.key ? 'font-medium text-default' : 'text-muted hover:text-default'"
            :aria-current="view === v.key ? 'page' : undefined"
            @click="v.key === 'office' ? openOffice() : setView(v.key)"
          >
            <UIcon
              :name="v.icon"
              class="size-4"
            />
            {{ v.label }}
            <span
              class="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-primary transition-opacity duration-200"
              :class="view === v.key ? 'opacity-100' : 'opacity-0'"
            />
          </button>
        </template>
        <!-- The other views: Overview, Messages, Time, Files and Office sit under More, so the row stays one line. -->
        <UDropdownMenu
          v-if="moreItems.length"
          :items="moreItems"
        >
          <button
            class="relative flex shrink-0 items-center gap-1.5 px-2.5 py-2 text-sm transition-colors"
            :class="moreViews.some(v => v.key === view) ? 'font-medium text-default' : 'text-muted hover:text-default'"
            aria-label="More project views"
            aria-haspopup="menu"
            data-view-more
          >
            More
            <UIcon
              name="i-lucide-chevron-down"
              class="size-4"
            />
            <span
              class="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-primary transition-opacity duration-200"
              :class="moreViews.some(v => v.key === view) ? 'opacity-100' : 'opacity-0'"
            />
          </button>
        </UDropdownMenu>
        <HelpHint
          v-if="moreViews.some(v => v.key === 'office')"
          page="agents/office-view"
          label="About the Office view"
        >
          The office shows the crew of this board at work: every task is a folder that moves between the desks as the board changes. On a board with more than one crew, the menu picks which crew to watch.
        </HelpHint>
      </nav>
      <div
        v-if="view === 'board'"
        class="flex min-w-0 flex-wrap items-center justify-end gap-2 py-1.5"
      >
        <!-- Filter: labels, and Show deleted (the trash, which the design puts here too). On the board view on every board, so a fresh one has it. -->
        <UPopover :content="{ align: 'end', sideOffset: 6 }">
          <UButton
            icon="i-lucide-filter"
            size="xs"
            :color="boardFiltering ? 'primary' : 'neutral'"
            :variant="boardFiltering ? 'soft' : 'ghost'"
            data-filter-button
          >
            <span class="hidden sm:inline">Filter</span>
            <!-- Active filters show as chips inside the button: the first two by name, then a count. -->
            <!-- The chip takes the label's own colour, as LabelChip draws it everywhere else. -->
            <span
              v-for="tag in activeTags.slice(0, 2)"
              :key="tag"
              class="max-w-28 truncate rounded-full px-2 py-0.5 text-[length:var(--tm-font-size-label)] font-medium ring-1 ring-inset"
              :class="tagChipAttrs(tag, boardLabelColor(tag)).class"
              :style="tagChipAttrs(tag, boardLabelColor(tag)).style"
              data-filter-chip
            >{{ tag }}</span>
            <span
              v-if="activeTags.length > 2"
              class="tm-chip"
              data-filter-more
            >+{{ activeTags.length - 2 }}</span>
            <span
              v-if="assigneeFilter !== null"
              class="max-w-28 truncate rounded-full bg-elevated px-2 py-0.5 text-[length:var(--tm-font-size-label)] font-medium text-default ring-1 ring-inset ring-default"
              data-filter-assignee-chip
            >{{ assigneeFilterLabel }}</span>
          </UButton>

          <template #content>
            <div class="w-56 p-1.5">
              <div class="flex items-center justify-between px-1.5 pb-1.5">
                <span class="text-xs font-semibold text-muted">Filter by label</span>
                <button
                  v-if="activeTags.length"
                  class="text-xs text-primary hover:underline"
                  @click="clearTagFilter"
                >
                  Clear
                </button>
              </div>
              <p
                v-if="!boardTagCounts.length"
                class="px-1.5 py-1.5 text-xs text-muted"
              >
                No labels on this board yet.
              </p>
              <button
                v-for="[tag, count] in boardTagCounts"
                :key="tag"
                class="flex w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left transition-colors hover:bg-elevated"
                @click="toggleTagFilter(tag)"
              >
                <UIcon
                  :name="activeTags.includes(tag) ? 'i-lucide-square-check' : 'i-lucide-square'"
                  class="size-3.5 shrink-0"
                  :class="activeTags.includes(tag) ? 'text-primary' : 'text-dimmed'"
                />
                <KanbanLabelChip
                  :tag="tag"
                  :editable="!isCustomerView"
                  chip-class="min-w-0 flex-1 text-xs"
                />
                <span class="shrink-0 text-xs tabular-nums text-dimmed">{{ count }}</span>
              </button>
              <div
                class="mt-1 border-t border-default pt-1.5"
              >
                <div class="flex items-center justify-between px-1.5 pb-1.5">
                  <span class="text-xs font-semibold text-muted">Assignee</span>
                  <button
                    v-if="assigneeFilter !== null"
                    class="text-xs text-primary hover:underline"
                    data-assignee-clear
                    @click="clearAssigneeFilter"
                  >
                    Clear
                  </button>
                </div>
                <button
                  v-for="person in assignablePeople"
                  :key="person.id"
                  class="flex w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left text-xs transition-colors hover:bg-elevated"
                  data-assignee-filter
                  @click="toggleAssigneeFilter(person.id)"
                >
                  <UIcon
                    :name="assigneeFilter === person.id ? 'i-lucide-square-check' : 'i-lucide-square'"
                    class="size-3.5 shrink-0"
                    :class="assigneeFilter === person.id ? 'text-primary' : 'text-dimmed'"
                  />
                  <span class="min-w-0 flex-1 truncate">{{ personLabel(person) }}</span>
                </button>
                <button
                  class="flex w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left text-xs transition-colors hover:bg-elevated"
                  data-assignee-unassigned
                  @click="toggleAssigneeFilter(UNASSIGNED)"
                >
                  <UIcon
                    :name="assigneeFilter === UNASSIGNED ? 'i-lucide-square-check' : 'i-lucide-square'"
                    class="size-3.5 shrink-0"
                    :class="assigneeFilter === UNASSIGNED ? 'text-primary' : 'text-dimmed'"
                  />
                  <span class="min-w-0 flex-1 truncate">Unassigned</span>
                </button>
              </div>
              <div
                class="mt-1 border-t border-default pt-1.5"
              >
                <button
                  class="flex w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left text-xs transition-colors hover:bg-elevated"
                  data-show-deleted
                  @click="toggleShowTrashed"
                >
                  <UIcon
                    :name="showTrashed ? 'i-lucide-square-check' : 'i-lucide-square'"
                    class="size-3.5 shrink-0"
                    :class="showTrashed ? 'text-primary' : 'text-dimmed'"
                  />
                  <span>Show deleted</span>
                  <span class="ml-auto shrink-0 tabular-nums text-dimmed">{{ trashedCount }}</span>
                </button>
              </div>
              <div class="mt-1 border-t border-default pt-1.5">
                <button
                  class="flex w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left text-xs transition-colors hover:bg-elevated"
                  data-compact-cards
                  @click="toggleCompactCards"
                >
                  <UIcon
                    :name="compactCards ? 'i-lucide-square-check' : 'i-lucide-square'"
                    class="size-3.5 shrink-0"
                    :class="compactCards ? 'text-primary' : 'text-dimmed'"
                  />
                  <span>Compact cards</span>
                </button>
              </div>
            </div>
          </template>
        </UPopover>
        <!-- Search in this board: the cards whose title matches, on the board view. -->
        <input
          :value="searchText"
          type="search"
          placeholder="Search this board"
          aria-label="Search this board"
          class="w-32 min-w-0 shrink rounded-md border border-default bg-default px-2 py-1 text-xs text-default outline-none placeholder:text-dimmed focus:border-primary sm:w-40"
          data-board-search
          @input="setSearchText(($event.target as HTMLInputElement).value)"
        >
        <!-- New task, at the right end of the view row, on the board view. It opens the composer in the first column. -->
        <UButton
          v-if="!isReadOnlyBoard && !isCustomerView"
          label="New task"
          icon="i-lucide-plus"
          size="xs"
          class="shrink-0"
          data-new-task
          @click="boardRef?.newTask()"
        />
      </div>
    </div>

    <!-- Trash summary. The board itself draws the deleted columns and cards in
         place; this says what is being looked at and how long it has left. -->
    <div
      v-if="showTrashed"
      class="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-default bg-elevated/40 px-4 py-2 lg:px-6"
    >
      <UIcon
        name="i-lucide-trash-2"
        class="size-3.5 shrink-0 text-dimmed"
      />
      <span class="text-xs text-muted">
        Showing {{ trashedCount }} deleted {{ trashedCount === 1 ? 'item' : 'items' }} in place.
      </span>
      <span class="text-xs text-dimmed">
        Anything deleted more than 7 days ago is removed automatically.
      </span>
      <button
        class="ml-auto text-xs text-primary hover:underline"
        @click="toggleShowTrashed"
      >
        Hide
      </button>
    </div>

    <!-- Active filter summary -->
    <div
      v-if="activeTags.length"
      class="flex shrink-0 items-center gap-1.5 border-b border-default px-4 py-2 lg:px-6"
    >
      <span class="text-xs text-dimmed">Showing tasks labelled</span>
      <button
        v-for="tag in activeTags"
        :key="tag"
        class="flex items-center gap-1"
        @click="toggleTagFilter(tag)"
      >
        <KanbanLabelChip
          :tag="tag"
          :editable="!isCustomerView"
          chip-class="cursor-pointer text-xs"
        />
        <UIcon
          name="i-lucide-x"
          class="size-3 opacity-50"
        />
      </button>
    </div>

    <!-- Board -->
    <div class="min-h-0 flex-1">
      <p
        v-if="unknownTask"
        role="status"
        class="px-4 pt-3 text-sm text-muted"
      >
        That task is not on this board, or you cannot open it here. The board is shown without it.
      </p>
      <div
        v-if="loadFailed"
        class="flex h-full flex-col items-center justify-center gap-3 px-6 text-center"
      >
        <UIcon
          name="i-lucide-unlink"
          class="size-6 text-dimmed"
        />
        <p class="text-sm text-muted">
          {{ teamHint ? `This board is in the team ${teamHint.teamName}.` : boardLoadMessage({ invalidId: loadInvalidId, status: loadFailStatus }) }}
        </p>
        <UButton
          v-if="teamHint"
          :label="`Switch to ${teamHint.teamName} and open it`"
          size="sm"
          color="primary"
          variant="soft"
          @click="switchToHintTeam"
        />
        <UButton
          v-if="!loadInvalidId"
          label="Try again"
          size="sm"
          color="neutral"
          variant="soft"
          @click="projectId && openBoard(projectId)"
        />
        <UButton
          label="Back to boards"
          size="sm"
          color="neutral"
          variant="soft"
          @click="navigateTo('/projects')"
        />
      </div>
      <template v-else-if="projectId">
        <!-- Every view but the board loads its code when it is opened. -->
        <LazyKanbanProjectOverviewView
          v-if="view === 'overview'"
          :project-id="projectId"
        />
        <KanbanBoard
          v-else-if="view === 'board'"
          ref="boardRef"
          :project-id="projectId"
          @open-task="openDrawerTask($event)"
        />
        <LazyKanbanProjectListView
          v-else-if="view === 'list'"
          @open-task="openDrawerTask($event)"
        />
        <LazyKanbanProjectTimelineView
          v-else-if="view === 'timeline'"
          @open-task="openDrawerTask($event)"
        />
        <LazyKanbanProjectCalendarView
          v-else-if="view === 'calendar'"
          @open-task="openDrawerTask($event)"
        />
        <LazyKanbanProjectDashboardView v-else-if="view === 'dashboard'" />
        <LazyKanbanProjectMessagesView
          v-else-if="view === 'messages'"
          :project-id="projectId"
          :thread-id="typeof route.query.message === 'string' ? route.query.message : null"
          @show-all="navigateTo({ query: { ...route.query, message: undefined } }, { replace: true })"
        />
        <LazyKanbanProjectTimeView
          v-else-if="view === 'time'"
          :project-id="projectId"
        />
        <LazyKanbanProjectSettingsView
          v-else-if="view === 'settings'"
          :project-id="projectId"
        />
        <LazyKanbanProjectFilesView
          v-else
          @open-task="openDrawerTask($event)"
        />
      </template>
    </div>

    <!-- Task panel -->
    <LazyKanbanTaskDrawer
      v-if="panelWanted"
      :task="drawerTask"
      @close="closeDrawer"
      @shown="endPreview"
    />
    <KanbanTaskPanelPreview
      v-if="previewTask"
      :task="previewTask"
    />
  </div>
</template>

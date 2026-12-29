import { computed, ref } from 'vue'
import type MiniSearch from 'minisearch'
import { realtimeHeaders } from '~/composables/useRealtime'
import { mergeCommentPages } from '~/utils/commentMerge'
import { applyLiveComment } from '~/utils/commentWindowLive'
import { BOARD_LOAD_TIMEOUT_MS, boardLoadStateAfter, withTimeout, type BoardLoadError } from '~/utils/boardLoad'
import { clearCustomFields, ingestBoardFields } from '~/composables/useCustomFields'
import type { FieldValues, ProjectField } from '~/composables/useCustomFields'
import { matchesTagRequirements, type TagRequirement } from '#shared/utils/tags'
import { isBoardFiltering, matchesBoardFilter } from '~/utils/boardFilter'
import { countOpenTasks } from '~/utils/projectKind'
import { createGeneration } from '~/utils/requestGeneration'
import { earlyJson } from '~/utils/earlyFetch'

// A permalink's window as the API returns it (server/utils/commentWindow.ts): the comments and what is left either side.
interface CommentWindowPage {
  comments: TaskComment[]
  hasEarlier: boolean
  earlierCount: number
  hasLater: boolean
  laterCount: number
}

function windowCounts(page: CommentWindowPage) {
  return { hasEarlier: page.hasEarlier, earlierCount: page.earlierCount, hasLater: page.hasLater, laterCount: page.laterCount }
}

// Mirrors VISIBILITIES in server/db/schema.ts: `internal` is for the
// organisation only, `customer` is also shown to the project's customer.
export type Visibility = 'internal' | 'customer'

// How the signed-in user sees a project: as its organisation (`staff`), or as
// a contact of its customer, who sees customer-visible work and edits little.
export type Audience = 'staff' | 'customer'

export interface Project {
  id: string
  name: string
  description?: string
  status?: 'on_track' | 'at_risk' | 'off_track' | null
  // Who the project is recorded under (a team member) and when it was archived (NULL = active).
  userId?: string
  archivedAt?: number | null
  // The dashboard widgets this project shows, in order; null is the default set.
  dashboardWidgets?: string[] | null
  // The workspace the board lives in: a real board the list shows beside a crew's shadow opens after a switch to it.
  teamId?: string | null
  customerId?: string | null
  customerName?: string | null
  audience?: Audience
  // Set by the server on a crew's shadow board opened by the staff of the real board.
  readOnly?: boolean
  // On a crew's shadow board: whether this person may delete it (the server's rule, crew-board.delete.ts).
  crewDeletable?: boolean
  // The crew tree (server/utils/boardTree.ts): what the board is, and which boards it nests with. Only the list
  // answers with these; a board opened on its own has none, and the board header reads them from the list.
  role?: 'board' | 'real' | 'shadow' | 'crew_home'
  // On a shadow board: the real board it works for. `openable`: this person belongs to that board's workspace, so the
  // breadcrumb links to it (after a workspace switch).
  realBoard?: { id: string, name: string, teamId: string | null, openable: boolean } | null
  // On a real board: its crews' shadow boards that the list shows, each with its crew.
  shadows?: { id: string, name: string, crewId: string, crewName: string, crewSlug: string }[]
  // On a shadow board: its crew. On a crew's home board: the crew it is the home of.
  crew?: { id: string, name: string, slug: string } | null
  // Colours pinned to this board's task labels, keyed by the label. A label
  // with no entry falls back to the colour derived from its own text.
  labelColors?: Record<string, string>
  isPublic: boolean
  publicUntil: number | null
  createdAt: number
  updatedAt: number
  // Which of the board's columns read as finished, so the sidebar can say how
  // much of it is still open without loading it. Empty when the board has no
  // ending to measure against. Only the list and create endpoints answer with
  // this; a rename or a share toggle sends the row back on its own.
  terminalColumnIds?: string[]
}

export interface ProjectColumn {
  id: string
  projectId: string
  name: string
  // A colour the user picked; null means the dot follows the column's name.
  color?: string | null
  position: number
  createdAt: number
  // Set only on trashed rows, and only present when the board was asked for
  // with `?trashed=1`. Everywhere else the server has already filtered them out.
  deletedAt?: number | null
  deletedVia?: DeletionSource | null
}

/** Where a delete came from, so the trash can name it. */
export type DeletionSource = 'ui' | 'mcp' | 'ai'
// A task update's writer: the same, and 'github' for the card syncer's copies.
export type CommentSource = DeletionSource | 'github'
// Where an activity line came from; GitHub for the card syncer.
export type ActivitySource = 'ui' | 'mcp' | 'ai' | 'github'

export interface ProjectTask {
  id: string
  projectId: string
  columnId: string
  title: string
  description: string
  tags: string[]
  visibility?: Visibility
  assigneeId?: string | null
  // A calendar day, `YYYY-MM-DD`.
  dueOn?: string | null
  startOn?: string | null
  completedAt?: number | null
  // Set on a subtask; those live in the parent's panel, not on the board.
  parentTaskId?: string | null
  position: number
  createdAt: number
  updatedAt: number
  deletedAt?: number | null
  deletedVia?: DeletionSource | null
  // The blocked mark the board sends with each card (GH #36): derived, never stored.
  blocked?: boolean
  blockedBy?: string[]
}

/** Someone a task on the open board can be assigned to. */
export interface ProjectPerson {
  id: string
  name: string
  email: string | null
  image: string | null
  kind: 'staff' | 'customer'
}

export interface TaskComment {
  id: string
  taskId: string
  userId: string
  body: string
  visibility?: Visibility
  createdAt: number
  editedAt?: number | null
  userName: string | null
  // How the update was posted, and — when that was an agent over MCP — the name
  // of the key it used, which is what the thread signs it with.
  createdVia?: CommentSource | null
  keyName?: string | null
  // The comment this one answers, previewed for this viewer; null when it answers none or the parent is hidden from them.
  replyTo?: CommentReplyPreview | null
}

// What a reply points back at, as the server previews it for the viewer.
export interface CommentReplyPreview {
  id: string | null
  authorName: string | null
  excerpt: string
  deleted: boolean
}

// One line of a task's log: made, finished, moved, rescheduled, given to someone.
export interface TaskActivityItem {
  id: string
  kind: 'created' | 'completed' | 'reopened' | 'moved' | 'assigned' | 'unassigned' | 'due' | 'start' | 'renamed' | 'visibility' | 'label' | 'blocker_added' | 'blocker_removed'
  detail: Record<string, string | null>
  via: ActivitySource
  actorId: string | null
  actorName: string | null
  createdAt: number
}

// Lightweight row used by global search; not the full task.
export interface TaskSearchRow {
  id: string
  projectId: string
  projectName: string
  columnId: string
  title: string
  description: string
  tags: string[]
  assigneeId?: string | null
  dueOn?: string | null
  completedAt?: number | null
  updatedAt: number
}

interface BoardPayload {
  columns: ProjectColumn[]
  tasks: ProjectTask[]
  subtasks?: ProjectTask[]
  commentCounts: Record<string, number>
  // GitHub summaries per task, for the cards' badges. Only links the viewer may see.
  githubBadges?: Record<string, GithubBadge[]>
  // Whether a crew works on this board, so the Office view is offered. Never sent to a customer.
  crewBoard?: boolean
  shareAdmin?: boolean
  // The crews on this board when it is a real board (its Office view picks one). Staff only; never for a customer.
  linkedCrews?: { id: string, name: string }[]
  // The people the top bar shows (staff only, masked as /members masks them), and whether the person is notified of new tasks.
  members?: { id: string, name: string, image?: string | null }[]
  watching?: boolean
  // The project's custom fields and each task's values. Staff only; a
  // contact's board carries empty ones.
  fields?: ProjectField[]
  fieldValues?: Record<string, FieldValues>
  // How much is in this board's trash. Sent whether or not the trashed rows
  // themselves were asked for — the header has to be able to say there is
  // something to look at before the user has gone looking.
  trashedCount: number
}

// One GitHub item on a task, as the card shows it. Built by the board endpoint.
export interface GithubBadge {
  kind: 'issue' | 'pull' | 'branch' | 'workflow_run'
  ref: string
  state: string | null
  title: string | null
  checks: string | null
}

// Module-level singleton state.
const _projects = ref<Project[]>([])
const _allTasks = ref<TaskSearchRow[]>([])
const _activeProjectId = ref<string | null>(null)
// The open project when the list no longer holds it (archived): its page still needs it.
const _archivedActive = ref<Project | null>(null)
const _board = ref<{ columns: ProjectColumn[], tasks: ProjectTask[] } | null>(null)
// Why the open board did not load (boardLoad.ts); null while it loads or once it has.
const _boardLoadError = ref<BoardLoadError | null>(null)
// Update counts live beside the board: task PUT responses do not carry them, so
// folding them into the task would wipe the badge on every edit.
const _commentCounts = ref<Record<string, number>>({})
// Whether the board is a crew's, so its Office view is offered. Set with the board it came with.
const _crewBoard = ref(false)
// Whether the viewer may share the open board as its admin (the board answer's shareAdmin): the Share button's waiting count
// loads on board open only then (Speed, Nina's SHOULD 2).
const _shareAdmin = ref(false)
// The crews linked to the open board when it is a real board. Set with the board it came with.
const _linkedCrews = ref<{ id: string, name: string }[]>([])
// The open board's people for the top bar, and whether the person is notified of new tasks: both come with the board.
const _boardMembers = ref<{ id: string, name: string, image?: string | null }[]>([])
const _boardWatching = ref(false)
// The open board's GitHub badges, from the board endpoint. Read by each card.
const _githubBadges = ref<Record<string, GithubBadge[]>>({})
// The open board's subtasks. Kept beside the cards rather than among them, so
// nothing that walks the board's tasks has to know they exist.
const _subtasks = ref<ProjectTask[]>([])
// Who the open board's tasks can be assigned to.
const _people = ref<ProjectPerson[]>([])
const _boardLoading = ref(false)
const _ready = ref(false)
// The flat task index is fetched on first use (ensureTasks), not at start.
const _tasksLoaded = ref(false)
// The last load of the task list failed: the pages say so, rather than showing an empty account (Speed, Nina's SHOULD 1).
const _tasksFailed = ref(false)
let _tasksRequest: Promise<void> | null = null
// The sidebar's open counts (Speed, card mwibpggp): the slim rows (id, board, column) from /api/tasks?fields=counts. Used
// until the full list is loaded; a change to one task keeps them in step while they are the source.
interface TaskCountRow { id: string, projectId: string, columnId: string }
const _countRows = ref<TaskCountRow[]>([])
const _countsLoaded = ref(false)
let _countsRequest: Promise<void> | null = null
// A team switch moves this on; a task request started before it drops its answer (Speed, Nina's SHOULD 3).
const _generation = createGeneration()
const taskCounts = computed(() => countOpenTasks(
  _tasksLoaded.value ? _allTasks.value : _countRows.value,
  new Map(_projects.value.map(p => [p.id, new Set(p.terminalColumnIds ?? [])]))
))
const _comments = ref<TaskComment[]>([])
const _commentsTaskId = ref<string | null>(null)
// What is left on each side of the comments shown, when a permalink opened a window (null: the whole thread).
// The task whose permalink window is shown (null: none). While it is set, a whole-thread load leaves the window alone.
let windowTaskId: string | null = null
const _commentWindow = ref<{ hasEarlier: boolean, earlierCount: number, hasLater: boolean, laterCount: number } | null>(null)
const _activity = ref<TaskActivityItem[]>([])
// Label filter for the open board. Kanban labels annotate tasks (priority,
// workstream, …) rather than group boards, so they act as a board-level filter
// and reset whenever another board is opened.
const _activeTags = ref<string[]>([])
// The board's search: the cards whose title has this text (any case). Empty shows every card.
const _searchText = ref('')
// The Filter's assignee: null for none, UNASSIGNED ('') for cards with nobody on them, else one person's id.
// Like the labels, it is per board and resets when another board opens.
const _assigneeFilter = ref<string | null>(null)
// Compact cards: no snippet and no cover on a card. A browser preference, kept in localStorage, not per board.
const _compactCards = ref(false)
const boardFiltering = computed(() => isBoardFiltering({ labels: _activeTags.value, assigneeId: _assigneeFilter.value, search: _searchText.value }))

// Whether the open board is drawing its trash. Off by default and per board:
// opening another one starts clean, the same way the label filter does.
const _showTrashed = ref(false)
const _trashedCount = ref(0)

// Every column's cards, sorted, in one pass over the board. Asking each column
// to filter the whole task list for itself costs columns × tasks on every
// change, and the board asks several times per column per render.
const _tasksByColumn = computed(() => {
  const groups = new Map<string, ProjectTask[]>()
  for (const task of _board.value?.tasks ?? []) {
    const group = groups.get(task.columnId)
    if (group) group.push(task)
    else groups.set(task.columnId, [task])
  }
  for (const group of groups.values()) group.sort((a, b) => a.position - b.position)
  return groups
})

// Each parent's subtasks in order, grouped once rather than per card.
const _subtasksByParent = computed(() => {
  const groups = new Map<string, ProjectTask[]>()
  for (const task of _subtasks.value) {
    if (!task.parentTaskId) continue
    const group = groups.get(task.parentTaskId)
    if (group) group.push(task)
    else groups.set(task.parentTaskId, [task])
  }
  for (const group of groups.values()) group.sort((a, b) => a.position - b.position)
  return groups
})

const _peopleById = computed(() => new Map(_people.value.map(p => [p.id, p])))

// Read by every card for its assignee and subtask count. Asked for through
// useProjects, each card would build the composable's computeds again.
export function boardSubtasksOf(taskId: string): ProjectTask[] {
  return _subtasksByParent.value.get(taskId) ?? []
}

/** The GitHub badges of a task on the open board: none when it has no visible link. */
export function boardGithubBadgesOf(taskId: string): GithubBadge[] {
  return _githubBadges.value[taskId] ?? []
}

export function boardPerson(id: string | null | undefined): ProjectPerson | null {
  return id ? _peopleById.value.get(id) ?? null : null
}

/** Everyone the open board's tasks can be assigned to, for a card's quick-assign menu. */
export function boardPeople(): ProjectPerson[] {
  return _people.value
}

// Search over projects and tasks; owned by the init plugin.
type ProjectSearchDoc = { id: string, type: 'project' | 'task', name: string, title: string, descriptionText: string }
let _search: MiniSearch<ProjectSearchDoc> | null = null
// What the index was last built from. A realtime burst re-reads the whole task
// list, usually to find it unchanged, and rebuilding the index over every task
// description each time is the expensive part of that.
let _searchSignature = ''

// The last state of boards opened this session, so going back to one draws it
// at once and the fetch only has to correct it. Kept small: a board is cheap to
// fetch, it is the wait before anything is on screen that is being saved.
const BOARD_CACHE_SIZE = 8
const _boardCache = new Map<string, {
  columns: ProjectColumn[]
  tasks: ProjectTask[]
  subtasks: ProjectTask[]
  people: ProjectPerson[]
  commentCounts: Record<string, number>
  githubBadges: Record<string, GithubBadge[]>
  crewBoard: boolean
  shareAdmin: boolean
  linkedCrews: { id: string, name: string }[]
  members: { id: string, name: string, image?: string | null }[]
  watching: boolean
}>()

function cacheBoard(projectId: string) {
  // A board read with its trash showing is not the board as it normally opens.
  if (!_board.value || _showTrashed.value) return
  _boardCache.delete(projectId)
  _boardCache.set(projectId, {
    ..._board.value,
    subtasks: _subtasks.value,
    people: _people.value,
    commentCounts: _commentCounts.value,
    githubBadges: _githubBadges.value,
    crewBoard: _crewBoard.value,
    shareAdmin: _shareAdmin.value,
    linkedCrews: _linkedCrews.value,
    members: _boardMembers.value,
    watching: _boardWatching.value
  })
  while (_boardCache.size > BOARD_CACHE_SIZE) _boardCache.delete(_boardCache.keys().next().value!)
}

// A re-read hands back every task as a new object, and a new object is a new
// prop on every card, so each one would render again to show what it already
// shows. Rows that have not changed keep the object the board already had.
export function reconcileTasks(previous: ProjectTask[] | undefined, next: ProjectTask[]): ProjectTask[] {
  if (!previous?.length) return next
  const known = new Map(previous.map(task => [task.id, task]))
  return next.map((task) => {
    const old = known.get(task.id)
    return old
      && old.updatedAt === task.updatedAt
      && old.columnId === task.columnId
      && old.position === task.position
      && old.deletedAt === task.deletedAt
      && old.blocked === task.blocked
      && (old.blockedBy ?? []).join(',') === (task.blockedBy ?? []).join(',')
      ? old
      : task
  })
}

function toSearchDoc(row: TaskSearchRow): ProjectSearchDoc {
  return {
    id: `task:${row.id}`,
    type: 'task',
    name: row.projectName,
    title: row.title,
    descriptionText: row.description.replace(/<[^>]+>/g, ' ')
  }
}

function reindexSearch() {
  if (!_search) return
  const signature = _projects.value.map(p => `${p.id}:${p.name}`).join(',')
    + '|' + _allTasks.value.map(t => `${t.id}:${t.updatedAt}:${t.projectName}`).join(',')
  if (signature === _searchSignature) return
  _searchSignature = signature
  _search.removeAll()
  _search.addAll(_projects.value.map(p => ({
    id: `project:${p.id}`,
    type: 'project' as const,
    name: p.name,
    title: p.name,
    descriptionText: ''
  })))
  _search.addAll(_allTasks.value.map(toSearchDoc))
}

// ─── helpers ────────────────────────────────────────────────

// Keeps the open project on its page once it has left the list (archived).
async function refreshArchivedActive(id: string) {
  if (_projects.value.some(p => p.id === id)) {
    _archivedActive.value = null
    return
  }
  try {
    _archivedActive.value = await $fetch<Project>(`/api/projects/${id}`)
  } catch {
    _archivedActive.value = null
  }
}

function upsertProject(project: Project) {
  const idx = _projects.value.findIndex(p => p.id === project.id)
  if (idx < 0) {
    _projects.value = [project, ..._projects.value]
  } else {
    // Merged rather than replaced: an endpoint that answers with the row alone
    // should not blank the board shape that came with the list.
    const merged = { ..._projects.value[idx]!, ...project }
    _projects.value = [..._projects.value.slice(0, idx), merged, ..._projects.value.slice(idx + 1)]
  }
  reindexSearch()
}

function upsertBoardTask(task: ProjectTask) {
  if (!_board.value || task.projectId !== _activeProjectId.value) return
  if (task.parentTaskId) {
    const list = [..._subtasks.value]
    const idx = list.findIndex(t => t.id === task.id)
    if (idx < 0) list.push(task)
    else list[idx] = task
    _subtasks.value = list
    return
  }
  const tasks = [..._board.value.tasks]
  const idx = tasks.findIndex(t => t.id === task.id)
  if (idx < 0) tasks.push(task)
  else tasks[idx] = task
  _board.value = { ..._board.value, tasks }
}

function removeBoardTask(id: string) {
  // The server cascades the delete through every depth of subtask beneath a
  // removed card, so the local mirror has to drop the whole chain too.
  const removedIds = new Set([id])
  let grew = true
  while (grew) {
    grew = false
    for (const t of _subtasks.value) {
      if (t.parentTaskId && removedIds.has(t.parentTaskId) && !removedIds.has(t.id)) {
        removedIds.add(t.id)
        grew = true
      }
    }
  }
  _subtasks.value = _subtasks.value.filter(t => !removedIds.has(t.id))
  if (!_board.value) return
  _board.value = { ..._board.value, tasks: _board.value.tasks.filter(t => t.id !== id) }
}

function upsertSearchRow(task: ProjectTask) {
  // Search finds cards; a subtask is reached through its parent.
  if (task.parentTaskId) return
  const project = _projects.value.find(p => p.id === task.projectId)
  const row: TaskSearchRow = {
    id: task.id,
    projectId: task.projectId,
    projectName: project?.name ?? '',
    columnId: task.columnId,
    title: task.title,
    description: task.description,
    tags: task.tags ?? [],
    assigneeId: task.assigneeId ?? null,
    dueOn: task.dueOn ?? null,
    completedAt: task.completedAt ?? null,
    updatedAt: task.updatedAt
  }
  const idx = _allTasks.value.findIndex(t => t.id === row.id)
  if (idx < 0) _allTasks.value = [row, ..._allTasks.value]
  else _allTasks.value = [..._allTasks.value.slice(0, idx), row, ..._allTasks.value.slice(idx + 1)]
  if (_countsLoaded.value) _countRows.value = [..._countRows.value.filter(t => t.id !== row.id), { id: row.id, projectId: row.projectId, columnId: row.columnId }]
  reindexSearch()
}

function removeSearchRow(id: string) {
  _allTasks.value = _allTasks.value.filter(t => t.id !== id)
  _countRows.value = _countRows.value.filter(t => t.id !== id)
  reindexSearch()
}

function touchProject(projectId: string) {
  const project = _projects.value.find(p => p.id === projectId)
  if (project) {
    project.updatedAt = Date.now()
    _projects.value = [..._projects.value].sort((a, b) => b.updatedAt - a.updatedAt)
  }
}

// Read by every label chip on the board. Asked for through useProjects, each
// chip would build the composable's computeds again just to look one colour up.
const _labelColors = computed(() =>
  _projects.value.find(p => p.id === _activeProjectId.value)?.labelColors ?? {}
)

export function boardLabelColor(tag: string): string | null {
  return _labelColors.value[tag] ?? null
}

// ─── init (called from plugin) ──────────────────────────────

// The first load of the project list, which the plugin starts and does not wait for. It never rejects.
let _initialProjects: Promise<unknown> = Promise.resolve()
export function trackInitialProjects(load: Promise<unknown>) {
  _initialProjects = load
}

// The flat task list is not part of the start: ensureTasks() fetches it the first time a screen or the search reads it.
export function initProjectsStore(
  projects: Project[],
  search: MiniSearch<ProjectSearchDoc>
) {
  _search = search
  _projects.value = projects
  reindexSearch()
  _ready.value = true
}

// ─── composable ─────────────────────────────────────────────

export function useProjects() {
  const activeProject = computed(() =>
    _projects.value.find(p => p.id === _activeProjectId.value) ?? (_archivedActive.value?.id === _activeProjectId.value ? _archivedActive.value : null)
  )
  // The server enforces this; the board only uses it to stop offering what a
  // customer contact would be refused.
  const isCustomerView = computed(() => activeProject.value?.audience === 'customer')
  // A crew's board, read by the staff of the board it works on: the server refuses every change.
  const isReadOnlyBoard = computed(() => activeProject.value?.readOnly === true)

  async function load() {
    _projects.value = await $fetch<Project[]>('/api/projects')
    reindexSearch()
    _ready.value = true
  }

  // Fetches the flat task index once, when a screen or the search first needs it. Concurrent callers share one request.
  async function ensureTasks() {
    if (_tasksLoaded.value) return
    if (!_tasksRequest) {
      const token = _generation.begin()
      _tasksFailed.value = false
      const request: Promise<void> = $fetch<TaskSearchRow[]>('/api/tasks')
        .then((tasks) => {
          // A team switch started while this was in flight: these rows are the old team's, so they are not applied.
          if (!token.isCurrent()) return
          _allTasks.value = tasks
          _tasksLoaded.value = true
          _tasksFailed.value = false
          reindexSearch()
        })
        .catch((error: unknown) => {
          // Recorded, so the pages say the list could not load rather than showing an empty account.
          if (token.isCurrent()) _tasksFailed.value = true
          throw error
        })
        .finally(() => { if (_tasksRequest === request) _tasksRequest = null })
      _tasksRequest = request
    }
    await _tasksRequest
  }

  // The sidebar's open counts, fetched once from the slim mode of the flat list. A loaded full list already has them, so it
  // is not asked again. Concurrent callers share one request.
  async function ensureTaskCounts() {
    if (_tasksLoaded.value) return
    if (_countsLoaded.value) return
    if (!_countsRequest) {
      const token = _generation.begin()
      const request: Promise<void> = $fetch<TaskCountRow[]>('/api/tasks?fields=counts')
        .then((rows) => {
          if (!token.isCurrent()) return
          _countRows.value = rows
          _countsLoaded.value = true
        })
        .finally(() => { if (_countsRequest === request) _countsRequest = null })
      _countsRequest = request
    }
    await _countsRequest
  }

  // Refreshes the board list and the flat task index without dropping the
  // open board or its label filter. The task index is refreshed only once it has been loaded.
  async function syncProjects() {
    const token = _generation.begin()
    const [projects, tasks] = await Promise.all([
      $fetch<Project[]>('/api/projects'),
      _tasksLoaded.value ? $fetch<TaskSearchRow[]>('/api/tasks') : Promise.resolve(null)
    ])
    _projects.value = projects
    if (_activeProjectId.value) await refreshArchivedActive(_activeProjectId.value)
    // A team switch during this sync: its task rows are the old team's, so they are dropped.
    if (!token.isCurrent()) return
    if (tasks) {
      _allTasks.value = tasks
      reindexSearch()
    } else if (_countsLoaded.value) {
      const rows = await $fetch<TaskCountRow[]>('/api/tasks?fields=counts')
      if (token.isCurrent()) _countRows.value = rows
    }
  }

  async function refresh() {
    // Team switch: every request started for the old team is stale now, and a new one may start at once.
    _generation.bump()
    _tasksRequest = null
    _countsRequest = null
    _tasksFailed.value = false
    // Team switch: drop per-project board state, filters do not carry over.
    _board.value = null
    _boardCache.clear()
    clearCustomFields()
    _subtasks.value = []
    _people.value = []
    _commentCounts.value = {}
    _githubBadges.value = {}
    _activeTags.value = []
    _searchText.value = ''
    _assigneeFilter.value = null
    _showTrashed.value = false
    _trashedCount.value = 0
    _activeProjectId.value = null
    // Another team's tasks must not show: a loaded index is fetched again for the new team.
    const hadTasks = _tasksLoaded.value
    const hadCounts = _countsLoaded.value
    _tasksLoaded.value = false
    _allTasks.value = []
    _countRows.value = []
    _countsLoaded.value = false
    await load()
    if (hadTasks) await ensureTasks()
    else if (hadCounts) await ensureTaskCounts()
  }

  async function createProject(name: string, customerId: string | null = null) {
    const project = await $fetch<Project>('/api/projects', {
      method: 'POST', headers: realtimeHeaders(),
      body: { name, customerId }
    })
    upsertProject(project)
    return project
  }

  // Files the board under a customer, or back to internal with null. The row
  // that comes back has no name for the customer, so the caller supplies it.
  async function setProjectCustomer(id: string, customerId: string | null, customerName: string | null) {
    const updated = await $fetch<Project>(`/api/projects/${id}`, {
      method: 'PUT', headers: realtimeHeaders(),
      body: { customerId }
    })
    upsertProject({ ...updated, customerName: customerId ? customerName : null })
    return updated
  }

  async function renameProject(id: string, name: string) {
    const updated = await $fetch<Project>(`/api/projects/${id}`, {
      method: 'PUT', headers: realtimeHeaders(),
      body: { name }
    })
    upsertProject(updated)
    return updated
  }

  async function updateProjectDetails(id: string, patch: { description?: string, status?: Project['status'], dashboardWidgets?: string[] | null }) {
    const updated = await $fetch<Project>(`/api/projects/${id}`, {
      method: 'PUT', headers: realtimeHeaders(),
      body: patch
    })
    upsertProject(updated)
    return updated
  }

  // Sharing a board hands out a read-only link, optionally until a date.
  async function updateProjectSharing(id: string, isPublic: boolean, publicUntil: number | null) {
    const updated = await $fetch<Project>(`/api/projects/${id}`, {
      method: 'PUT', headers: realtimeHeaders(),
      body: { isPublic, publicUntil }
    })
    upsertProject(updated)
    return updated
  }

  // Archiving leaves the lists and the search index; the open board keeps its row so its page still works.
  async function archiveProject(id: string) {
    const previous = _projects.value.find(p => p.id === id)
    const updated = await $fetch<Project>(`/api/projects/${id}/archive`, { method: 'POST', headers: realtimeHeaders() })
    _projects.value = _projects.value.filter(p => p.id !== id)
    _allTasks.value = _allTasks.value.filter(t => t.projectId !== id)
    reindexSearch()
    if (_activeProjectId.value === id) _archivedActive.value = { ...previous, ...updated }
    return updated
  }

  async function unarchiveProject(id: string) {
    const updated = await $fetch<Project>(`/api/projects/${id}/unarchive`, { method: 'POST', headers: realtimeHeaders() })
    await syncProjects()
    return updated
  }

  // The owner is a team member; visibility comes from the team, so the list is only updated.
  async function setProjectOwner(id: string, ownerId: string) {
    const updated = await $fetch<Project>(`/api/projects/${id}`, { method: 'PUT', headers: realtimeHeaders(), body: { ownerId } })
    upsertProject(updated)
    return updated
  }

  // A crew's shadow board goes through the crew route, which applies the crew rule (crew-board.delete.ts).
  async function deleteProject(id: string, crewBoard = false) {
    await $fetch(crewBoard ? `/api/projects/${id}/crew-board` : `/api/projects/${id}`, { method: 'DELETE', headers: realtimeHeaders() })
    _projects.value = _projects.value.filter(p => p.id !== id)
    _allTasks.value = _allTasks.value.filter(t => t.projectId !== id)
    reindexSearch()
    _boardCache.delete(id)
    if (_activeProjectId.value === id) {
      _activeProjectId.value = null
      _board.value = null
      _subtasks.value = []
      _people.value = []
      _commentCounts.value = {}
      _githubBadges.value = {}
    }
  }

  // The board endpoint only sends trashed rows when asked, so the store needs no
  // partitioning of its own: when the trash is hidden there is nothing trashed
  // in state to begin with, and when it is shown the rows arrive holding the
  // column and position they had, which is exactly where they should be drawn.
  function boardUrl(id: string) {
    return _showTrashed.value ? `/api/projects/${id}/board?trashed=1` : `/api/projects/${id}/board`
  }

  // ─── Label colours ────────────────────────────────────────

  const labelColors = _labelColors
  const labelColor = boardLabelColor

  // One label at a time: the server merges rather than taking the whole map, so
  // two boards open side by side cannot undo each other's colours.
  async function setLabelColor(tag: string, color: string | null) {
    const projectId = _activeProjectId.value
    if (!projectId) return
    const updated = await $fetch<Project>(`/api/projects/${projectId}`, {
      method: 'PUT', headers: realtimeHeaders(),
      body: { labelColor: { label: tag, color } }
    })
    upsertProject(updated)
    return updated
  }

  async function loadBoard(id: string) {
    _boardLoading.value = true
    // A retry clears the error while the board loads again.
    _boardLoadError.value = boardLoadStateAfter(_boardLoadError.value, { type: 'retry' })
    try {
      if (_activeProjectId.value !== id) {
        if (_activeProjectId.value) cacheBoard(_activeProjectId.value)
        _activeTags.value = []
        _searchText.value = ''
        _assigneeFilter.value = null
        // A board is opened with its trash closed, however the last one was left.
        _showTrashed.value = false
        // The board being left must not stay on screen while the next one loads:
        // drawing it again under the new page is work thrown away the moment the
        // fetch lands, and it is what held the click up. A board seen before
        // comes back as it was left; one never opened waits on the fetch.
        const cached = _boardCache.get(id)
        _board.value = cached ? { columns: cached.columns, tasks: cached.tasks } : null
        _subtasks.value = cached?.subtasks ?? []
        _people.value = cached?.people ?? []
        _commentCounts.value = cached?.commentCounts ?? {}
        _githubBadges.value = cached?.githubBadges ?? {}
        _crewBoard.value = cached?.crewBoard ?? false
        _shareAdmin.value = cached?.shareAdmin ?? false
        _linkedCrews.value = cached?.linkedCrews ?? []
        _boardMembers.value = cached?.members ?? []
        _boardWatching.value = cached?.watching ?? false
        _trashedCount.value = 0
      }
      _activeProjectId.value = id
      const url = boardUrl(id)
      const peopleUrl = `/api/projects/${id}/people`
      const [board, people] = await Promise.all([
        // A request that never completes is a failure after the timeout, not a spinner (boardLoad.ts).
        withTimeout(earlyJson(url, () => $fetch<BoardPayload>(url)), BOARD_LOAD_TIMEOUT_MS),
        // The picker is not worth failing the board over.
        earlyJson(peopleUrl, () => $fetch<ProjectPerson[]>(peopleUrl)).catch(() => _people.value),
        // The board is drawn only once its project row is known: the row says whether this person is a customer.
        _initialProjects.then(() => refreshArchivedActive(id))
      ])
      // A board opened for a project that was deleted mid-flight should not stick.
      if (_activeProjectId.value === id) {
        _board.value = { columns: board.columns, tasks: reconcileTasks(_board.value?.tasks, board.tasks) }
        _subtasks.value = board.subtasks ?? []
        _people.value = people
        _commentCounts.value = board.commentCounts ?? {}
        _githubBadges.value = board.githubBadges ?? {}
        _crewBoard.value = board.crewBoard ?? false
        _shareAdmin.value = board.shareAdmin ?? false
        _linkedCrews.value = board.linkedCrews ?? []
        _boardMembers.value = board.members ?? []
        _boardWatching.value = board.watching ?? false
        _trashedCount.value = board.trashedCount ?? 0
        ingestBoardFields(id, board.fields ?? [], board.fieldValues ?? {})
      }
      _boardLoadError.value = boardLoadStateAfter(_boardLoadError.value, { type: 'loaded' })
      return board
    } catch (error) {
      // A failure keeps the reason for the page's sentence, and the error still goes to the caller.
      const failure = error as { statusCode?: number, status?: number } | null
      _boardLoadError.value = boardLoadStateAfter(_boardLoadError.value, { type: 'fail', status: failure?.statusCode ?? failure?.status ?? null })
      throw error
    } finally {
      _boardLoading.value = false
    }
  }

  // Turning the trash on or off is a different read of the same board.
  async function toggleShowTrashed() {
    _showTrashed.value = !_showTrashed.value
    if (_activeProjectId.value) await reloadBoardQuiet(_activeProjectId.value)
  }

  // Columns keep a sparse 1000-gap ordering; local sort mirrors the server's.
  const boardColumns = computed(() =>
    _board.value ? [..._board.value.columns].sort((a, b) => a.position - b.position) : []
  )

  function columnTasks(columnId: string) {
    return _tasksByColumn.value.get(columnId) ?? []
  }

  function commentCount(taskId: string) {
    return _commentCounts.value[taskId] ?? 0
  }

  function subtasksOf(taskId: string) {
    return _subtasksByParent.value.get(taskId) ?? []
  }

  function personById(id: string | null | undefined) {
    return id ? _peopleById.value.get(id) ?? null : null
  }

  // ─── Label filter ─────────────────────────────────────────

  const boardTagCounts = computed(() => {
    const counts = new Map<string, number>()
    for (const task of _board.value?.tasks ?? []) {
      for (const tag of task.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1)
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  })

  // A task must carry every selected label, so stacking labels narrows down. The assignee and the search narrow it further.
  function visibleColumnTasks(columnId: string) {
    const selected = _activeTags.value
    return columnTasks(columnId).filter(t => matchesBoardFilter(t, { labels: selected, assigneeId: _assigneeFilter.value, search: _searchText.value }))
  }

  function setSearchText(text: string) {
    _searchText.value = text
  }

  function toggleTagFilter(tag: string) {
    _activeTags.value = _activeTags.value.includes(tag)
      ? _activeTags.value.filter(t => t !== tag)
      : [..._activeTags.value, tag]
  }

  function clearTagFilter() {
    _activeTags.value = []
  }

  // One assignee at a time: picking the person who is already picked clears the filter.
  function toggleAssigneeFilter(assigneeId: string | null) {
    _assigneeFilter.value = _assigneeFilter.value === assigneeId ? null : assigneeId
  }

  function clearAssigneeFilter() {
    _assigneeFilter.value = null
  }

  function toggleCompactCards() {
    _compactCards.value = !_compactCards.value
    try {
      localStorage.setItem('tm-compact-cards', _compactCards.value ? '1' : '0')
    } catch {
      // A browser that refuses storage keeps the switch for this visit only.
    }
  }

  // Read once on the client, when the board page opens. A browser that refuses storage starts with cards at full size.
  function restoreCompactCards() {
    try {
      _compactCards.value = localStorage.getItem('tm-compact-cards') === '1'
    } catch {
      _compactCards.value = false
    }
  }

  async function addColumn(projectId: string, name: string) {
    const column = await $fetch<ProjectColumn>(`/api/projects/${projectId}/columns`, {
      method: 'POST', headers: realtimeHeaders(),
      body: { name }
    })
    if (_board.value && _activeProjectId.value === projectId) {
      _board.value = { ..._board.value, columns: [..._board.value.columns, column] }
    }
    touchProject(projectId)
    // Which columns read as finished is a fact about the column names, so any
    // change to them re-asks for the board shapes the sidebar counts against.
    await syncProjects()
    return column
  }

  // Colours the column's dot, or clears it back to the one its name implies.
  async function setColumnColor(id: string, color: string | null) {
    const updated = await $fetch<ProjectColumn>(`/api/columns/${id}`, {
      method: 'PUT', headers: realtimeHeaders(),
      body: { color }
    })
    patchBoardColumn(updated)
    return updated
  }

  async function renameColumn(id: string, name: string) {
    const updated = await $fetch<ProjectColumn>(`/api/columns/${id}`, {
      method: 'PUT', headers: realtimeHeaders(),
      body: { name }
    })
    patchBoardColumn(updated)
    await syncProjects()
    return updated
  }

  async function moveColumn(id: string, beforeId: string | null, afterId: string | null) {
    const updated = await $fetch<ProjectColumn>(`/api/columns/${id}`, {
      method: 'PUT', headers: realtimeHeaders(),
      body: { beforeId, afterId }
    })
    patchBoardColumn(updated)
    // Positions were possibly renumbered server-side; cheap reload keeps truth.
    if (updated.projectId) await reloadBoardQuiet(updated.projectId)
    await syncProjects()
    return updated
  }

  // Moves a column to the board's trash; calling it again on a column already
  // in the trash is what removes it for good. The server relocates its tasks to
  // a neighbour on the way out, so the board is re-read rather than patched —
  // guessing at which cards moved where is how the two fall out of step.
  async function deleteColumn(id: string) {
    const res = await $fetch<{ ok: boolean, permanent: boolean, movedToColumnId: string | null }>(`/api/columns/${id}`, {
      method: 'DELETE', headers: realtimeHeaders()
    })
    if (_activeProjectId.value) await reloadBoardQuiet(_activeProjectId.value)
    await syncProjects()
    return res
  }

  async function restoreColumn(id: string) {
    const res = await $fetch<{ ok: boolean, restoredTasks: number }>(`/api/columns/${id}/restore`, {
      method: 'POST', headers: realtimeHeaders()
    })
    if (_activeProjectId.value) await reloadBoardQuiet(_activeProjectId.value)
    await syncProjects()
    return res
  }

  function patchBoardColumn(column: ProjectColumn) {
    if (!_board.value) return
    const columns = [..._board.value.columns]
    const idx = columns.findIndex(c => c.id === column.id)
    if (idx >= 0) columns[idx] = column
    _board.value = { ..._board.value, columns }
  }

  // Reads a board without making it the open one. The AI chat inspects boards
  // the user is not looking at, and loadBoard would swap the board under them
  // while the route still points at the old one.
  function fetchBoard(projectId: string) {
    return $fetch<BoardPayload>(`/api/projects/${projectId}/board`)
  }

  function isTrashed(row: { deletedAt?: number | null }) {
    return row.deletedAt != null
  }

  async function reloadBoardQuiet(projectId: string) {
    try {
      const board = await $fetch<BoardPayload>(boardUrl(projectId))
      if (_activeProjectId.value === projectId) {
        _board.value = { columns: board.columns, tasks: reconcileTasks(_board.value?.tasks, board.tasks) }
        _subtasks.value = board.subtasks ?? []
        _commentCounts.value = board.commentCounts ?? {}
        _githubBadges.value = board.githubBadges ?? {}
        _crewBoard.value = board.crewBoard ?? false
        _shareAdmin.value = board.shareAdmin ?? false
        _linkedCrews.value = board.linkedCrews ?? []
        _boardMembers.value = board.members ?? []
        _boardWatching.value = board.watching ?? false
        _trashedCount.value = board.trashedCount ?? 0
        ingestBoardFields(projectId, board.fields ?? [], board.fieldValues ?? {})
      }
    } catch { /* board may be gone; leave state as-is */ }
  }

  async function createTask(projectId: string, columnId: string, title: string, description = '', tags: string[] = []) {
    const task = await $fetch<ProjectTask>(`/api/projects/${projectId}/tasks`, {
      method: 'POST', headers: realtimeHeaders(),
      body: { columnId, title, description, tags }
    })
    upsertBoardTask(task)
    upsertSearchRow(task)
    touchProject(projectId)
    return task
  }

  async function createSubtask(projectId: string, parentTaskId: string, title: string) {
    const task = await $fetch<ProjectTask>(`/api/projects/${projectId}/tasks`, {
      method: 'POST', headers: realtimeHeaders(),
      body: { parentTaskId, title }
    })
    upsertBoardTask(task)
    touchProject(projectId)
    return task
  }

  async function updateTask(id: string, patch: {
    title?: string
    description?: string
    tags?: string[]
    visibility?: Visibility
    assigneeId?: string | null
    dueOn?: string | null
    startOn?: string | null
    completed?: boolean
  }) {
    const task = await $fetch<ProjectTask>(`/api/tasks/${id}`, { method: 'PUT', headers: realtimeHeaders(), body: patch })
    upsertBoardTask(task)
    upsertSearchRow(task)
    if (_commentsTaskId.value === id) loadActivity(id).catch(() => {})
    touchProject(task.projectId)
    return task
  }

  async function moveTask(id: string, columnId: string, beforeId: string | null, afterId: string | null) {
    const task = await $fetch<ProjectTask>(`/api/tasks/${id}`, {
      method: 'PUT', headers: realtimeHeaders(),
      body: { columnId, beforeId, afterId }
    })
    upsertBoardTask(task)
    upsertSearchRow(task)
    if (_commentsTaskId.value === id) loadActivity(id).catch(() => {})
    touchProject(task.projectId)
    // The server may have spread the column's positions to make room, which
    // moves siblings this response says nothing about.
    await reloadBoardQuiet(task.projectId)
    return task
  }

  // Same idea as moveTask, but for a subtask: it never changes column, and it
  // can be re-nested under a different parent (indent/outdent) instead of only
  // reordering among its current siblings.
  async function moveSubtask(id: string, parentTaskId: string, beforeId: string | null, afterId: string | null) {
    const task = await $fetch<ProjectTask>(`/api/tasks/${id}`, {
      method: 'PUT', headers: realtimeHeaders(),
      body: { parentTaskId, beforeId, afterId }
    })
    upsertBoardTask(task)
    upsertSearchRow(task)
    touchProject(task.projectId)
    await reloadBoardQuiet(task.projectId)
    return task
  }

  // First call trashes the card, second removes it for good. The card leaves
  // the search index either way: a trashed task is not something a global
  // search should be able to open.
  async function deleteTask(id: string) {
    const res = await $fetch<{ ok: boolean, permanent: boolean }>(`/api/tasks/${id}`, {
      method: 'DELETE', headers: realtimeHeaders()
    })
    removeSearchRow(id)

    // A subtask goes for good and never counted towards the trash. The server
    // cascades the delete to its own subtasks too, so the local mirror has to
    // drop the whole chain beneath it, not just the row itself.
    if (_subtasks.value.some(t => t.id === id)) {
      const removedIds = new Set([id])
      let grew = true
      while (grew) {
        grew = false
        for (const t of _subtasks.value) {
          if (t.parentTaskId && removedIds.has(t.parentTaskId) && !removedIds.has(t.id)) {
            removedIds.add(t.id)
            grew = true
          }
        }
      }
      _subtasks.value = _subtasks.value.filter(t => !removedIds.has(t.id))
      return res
    }

    if (_showTrashed.value && !res.permanent) {
      // The trash is on screen, so the card stays put and goes grey instead of
      // vanishing — a re-read is the cheapest way to get its deletedAt stamp.
      if (_activeProjectId.value) await reloadBoardQuiet(_activeProjectId.value)
      return res
    }

    removeBoardTask(id)
    if (!res.permanent) _trashedCount.value += 1
    else _trashedCount.value = Math.max(0, _trashedCount.value - 1)
    const { [id]: _dropped, ...rest } = _commentCounts.value
    _commentCounts.value = rest
    return res
  }

  async function restoreTask(id: string) {
    const res = await $fetch<{ ok: boolean, task: ProjectTask, restoredColumn: string | null }>(
      `/api/tasks/${id}/restore`,
      { method: 'POST', headers: realtimeHeaders() }
    )
    if (res.task) upsertSearchRow(res.task)
    if (_activeProjectId.value) await reloadBoardQuiet(_activeProjectId.value)
    return res
  }

  async function loadActivity(taskId: string) {
    const rows = await $fetch<TaskActivityItem[]>(`/api/tasks/${taskId}/activity`)
    if (_commentsTaskId.value === taskId) _activity.value = rows
  }

  // A permalink's window: the comment with 5 either side (the API counts what is left on each side).
  async function loadCommentWindow(taskId: string, around: string) {
    _commentsTaskId.value = taskId
    windowTaskId = taskId
    const page = await $fetch<CommentWindowPage>(`/api/tasks/${taskId}/comments`, { query: { around } })
    if (_commentsTaskId.value === taskId) {
      _comments.value = page.comments
      _commentWindow.value = windowCounts(page)
    }
    return page.comments
  }

  // "Load earlier comments": every comment before the oldest one shown, joined in front of the window.
  async function loadEarlierComments(taskId: string) {
    const current = _comments.value
    if (!current.length || _commentsTaskId.value !== taskId) return
    const page = await $fetch<CommentWindowPage>(`/api/tasks/${taskId}/comments`, { query: { before: current[0]!.id } })
    if (_commentsTaskId.value !== taskId) return
    _comments.value = mergeCommentPages(page.comments, _comments.value)
    _commentWindow.value = { ...(_commentWindow.value ?? windowCounts(page)), hasEarlier: false, earlierCount: 0 }
  }

  // "Show later comments": every comment after the newest one shown, joined after the window.
  async function loadLaterComments(taskId: string) {
    const current = _comments.value
    if (!current.length || _commentsTaskId.value !== taskId) return
    const page = await $fetch<CommentWindowPage>(`/api/tasks/${taskId}/comments`, { query: { after: current.at(-1)!.id } })
    if (_commentsTaskId.value !== taskId) return
    _comments.value = mergeCommentPages(_comments.value, page.comments)
    _commentWindow.value = { ...(_commentWindow.value ?? windowCounts(page)), hasLater: false, laterCount: 0 }
  }

  async function loadComments(taskId: string) {
    // A permalink's window stays for its task: the whole-thread load must not replace it.
    if (windowTaskId !== taskId) {
      windowTaskId = null
      _commentWindow.value = null
    }
    _commentsTaskId.value = taskId
    const [comments] = await Promise.all([
      $fetch<TaskComment[]>(`/api/tasks/${taskId}/comments`),
      loadActivity(taskId).catch(() => {})
    ])
    if (_commentsTaskId.value === taskId) {
      if (windowTaskId === taskId) {
        // A window stays as it is. A comment newer than the window joins it only when the later side is loaded;
        // otherwise the Show later count goes up (commentWindowLive.ts).
        const newest = _comments.value.at(-1)?.createdAt ?? Number.NEGATIVE_INFINITY
        let shown = _comments.value
        let state = _commentWindow.value
        if (state) {
          let current = state
          for (const live of comments.filter(c => c.createdAt > newest).sort((a, b) => a.createdAt - b.createdAt)) {
            const applied = applyLiveComment(shown, current, live)
            shown = applied.comments
            current = applied.state
          }
          state = current
        }
        _comments.value = shown
        _commentWindow.value = state
        return comments
      }
      _comments.value = comments
      _commentCounts.value = { ..._commentCounts.value, [taskId]: comments.length }
    }
    return comments
  }

  // Staff updates start internal unless asked otherwise; the server ignores the
  // choice for a customer contact, whose updates are always customer-visible.
  // replyTo is the id of the comment this one answers; the server checks the author may see it.
  async function addComment(taskId: string, body: string, visibility?: Visibility, replyTo?: string) {
    const comment = await $fetch<TaskComment>(`/api/tasks/${taskId}/comments`, {
      method: 'POST', headers: realtimeHeaders(),
      body: { body, visibility, ...(replyTo ? { replyTo } : {}) }
    })
    _comments.value = [..._comments.value, comment]
    _commentCounts.value = { ..._commentCounts.value, [taskId]: (_commentCounts.value[taskId] ?? 0) + 1 }
    return comment
  }

  async function editComment(taskId: string, commentId: string, body: string) {
    const updated = await $fetch<Pick<TaskComment, 'id' | 'body' | 'editedAt'>>(`/api/tasks/${taskId}/comments/${commentId}`, {
      method: 'PUT', headers: realtimeHeaders(),
      body: { body }
    })
    _comments.value = _comments.value.map(c => c.id === commentId ? { ...c, ...updated } : c)
    return updated
  }

  async function setCommentVisibility(taskId: string, commentId: string, visibility: Visibility) {
    const updated = await $fetch<Pick<TaskComment, 'id' | 'visibility'>>(`/api/tasks/${taskId}/comments/${commentId}`, {
      method: 'PUT', headers: realtimeHeaders(),
      body: { visibility }
    })
    _comments.value = _comments.value.map(c => c.id === commentId ? { ...c, visibility: updated.visibility ?? visibility } : c)
    return updated
  }

  async function deleteComment(taskId: string, commentId: string) {
    await $fetch(`/api/tasks/${taskId}/comments/${commentId}`, { method: 'DELETE', headers: realtimeHeaders() })
    const before = _comments.value.length
    _comments.value = _comments.value.filter(c => c.id !== commentId)
    if (_comments.value.length < before) {
      _commentCounts.value = { ..._commentCounts.value, [taskId]: Math.max(0, (_commentCounts.value[taskId] ?? 1) - 1) }
    }
  }

  function clearComments() {
    _comments.value = []
    _activity.value = []
    _commentsTaskId.value = null
    windowTaskId = null
    _commentWindow.value = null
  }

  // Merged hits for the global search modal: tasks first (title boost), then
  // projects. Resolved back to rows by prefixed id (`task:` / `project:`).
  // What a `#tag` in the search box can match on a board: a task answers with
  // its labels plus the words of its board's name — which is how
  // `#sanitairkamer` finds the Sanitairkamer board's work.
  function taskTagPool(row: TaskSearchRow): string[] {
    return [...row.tags, ...row.projectName.toLowerCase().split(/[^\w]+/).filter(Boolean)]
  }

  function projectTagPool(project: Project): string[] {
    return project.name.toLowerCase().split(/[^\w]+/).filter(Boolean)
  }

  function searchBoards(
    query: string,
    filterTags: TagRequirement[] = []
  ): { tasks: TaskSearchRow[], projects: Project[] } {
    // Tags on their own are a filter, not a search: with no words to match,
    // every task the tags allow is a hit, newest first.
    if (!query.trim()) {
      if (filterTags.length === 0) return { tasks: [], projects: [] }
      return {
        tasks: _allTasks.value.filter(row => matchesTagRequirements(taskTagPool(row), filterTags)).slice(0, 5),
        projects: _projects.value.filter(p => matchesTagRequirements(projectTagPool(p), filterTags)).slice(0, 3)
      }
    }
    if (!_search) return { tasks: [], projects: [] }

    const hits = _search.search(query, { prefix: true, fuzzy: 0.2 })
    const tasks: TaskSearchRow[] = []
    const projectIds: string[] = []
    for (const hit of hits) {
      if (hit.id.startsWith('task:')) {
        const row = _allTasks.value.find(t => `task:${t.id}` === hit.id)
        if (row && matchesTagRequirements(taskTagPool(row), filterTags)) tasks.push(row)
      } else {
        const id = hit.id.slice('project:'.length)
        const project = _projects.value.find(p => p.id === id)
        if (project && matchesTagRequirements(projectTagPool(project), filterTags)) projectIds.push(id)
      }
    }
    return {
      tasks: tasks.slice(0, 5),
      projects: projectIds.map(id => _projects.value.find(p => p.id === id)!).filter(Boolean).slice(0, 3)
    }
  }

  return {
    ready: _ready,
    projects: _projects,
    allTasks: _allTasks,
    tasksLoaded: computed(() => _tasksLoaded.value),
    tasksFailed: computed(() => _tasksFailed.value),
    taskCounts,
    ensureTaskCounts,
    activeProject,
    isCustomerView,
    isReadOnlyBoard,
    activeProjectId: _activeProjectId,
    board: _board,
    boardLoadError: _boardLoadError,
    subtasks: _subtasks,
    people: _people,
    subtasksOf,
    personById,
    boardColumns,
    boardLoading: _boardLoading,
    comments: _comments,
    activity: _activity,
    commentsTaskId: _commentsTaskId,
    load,
    ensureTasks,
    refresh,
    syncProjects,
    reloadBoardQuiet,
    createProject,
    setProjectCustomer,
    renameProject,
    updateProjectDetails,
    updateProjectSharing,
    archiveProject,
    unarchiveProject,
    setProjectOwner,
    deleteProject,
    loadBoard,
    fetchBoard,
    columnTasks,
    visibleColumnTasks,
    commentCount,
    activeTags: _activeTags,
    searchText: _searchText,
    setSearchText,
    boardTagCounts,
    toggleTagFilter,
    clearTagFilter,
    assigneeFilter: _assigneeFilter,
    boardFiltering,
    toggleAssigneeFilter,
    clearAssigneeFilter,
    compactCards: _compactCards,
    toggleCompactCards,
    restoreCompactCards,
    labelColors,
    labelColor,
    setLabelColor,
    linkedCrews: _linkedCrews,
    boardMembers: _boardMembers,
    boardWatching: _boardWatching,
    showTrashed: _showTrashed,
    trashedCount: _trashedCount,
    crewBoard: _crewBoard,
    shareAdmin: _shareAdmin,
    toggleShowTrashed,
    isTrashed,
    addColumn,
    renameColumn,
    setColumnColor,
    moveColumn,
    deleteColumn,
    restoreColumn,
    createTask,
    createSubtask,
    updateTask,
    moveTask,
    moveSubtask,
    deleteTask,
    restoreTask,
    loadComments,
    loadCommentWindow,
    loadEarlierComments,
    loadLaterComments,
    commentWindow: _commentWindow,
    addComment,
    editComment,
    setCommentVisibility,
    deleteComment,
    clearComments,
    searchBoards
  }
}

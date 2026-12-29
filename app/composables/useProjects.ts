import { computed, ref } from 'vue'
import type MiniSearch from 'minisearch'
import { realtimeHeaders } from '~/composables/useRealtime'
import { mergeCommentPages } from '~/utils/commentMerge'
import { applyLiveComment } from '~/utils/commentWindowLive'
import { BOARD_LOAD_TIMEOUT_MS, boardLoadStateAfter, withTimeout, type BoardLoadError } from '~/utils/boardLoad'
import { boardFieldsOf, clearCustomFields, ingestBoardFields, mergeBoardFieldValues } from '~/composables/useCustomFields'
import type { FieldValues, ProjectField } from '~/composables/useCustomFields'
import { matchesTagRequirements, type TagRequirement } from '#shared/utils/tags'
import { isBoardFiltering, matchesBoardFilter } from '~/utils/boardFilter'
import { countOpenTasks } from '~/utils/projectKind'
import { createGeneration } from '~/utils/requestGeneration'
import { earlyJson, keptJson } from '~/utils/earlyFetch'
import { dropKept, dropPicture, keep } from '~/utils/kept'
import {
  addTask, applyChanges, chainIds, createWriteQueue, dropTask, moveCard, moveUnder, newRowId, patchColumn, patchTask, placeColumn, putTask, slotBetween,
  type BoardRows, type RowsChange
} from '~/utils/boardWrites'
import { applyBoardDelta, type BoardDelta } from '~/utils/boardDelta'
import { forgetTaskTexts, isTextCurrent, keepTaskText, taskText } from '~/utils/taskTexts'
import { taskCardOf, type TaskCard } from '#shared/utils/taskCard'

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
  // The workspace the board lives in (null is the personal one), and its name, for the team's own people.
  teamId?: string | null
  teamName?: string | null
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
  // breadcrumb links to it.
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
  // What the board shows of the description. The text itself is kept apart (utils/taskTexts.ts) and read when the task is opened.
  card?: TaskCard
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

/** A task as a write answers it: with its description. */
export type SavedTask = ProjectTask & { description: string }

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

// A few changed tasks, for the board that is on screen (server/utils/boardChanges.ts).
type DeltaPayload = BoardDelta<ProjectTask> & Pick<Required<BoardPayload>, 'commentCounts' | 'githubBadges' | 'fieldValues' | 'trashedCount'>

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
// What each entry of the index was made from. A realtime burst re-reads the
// whole task list, usually to find it unchanged, and one edit changes one row,
// so only the entries that differ are indexed again.
const _indexed = new Map<string, string>()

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
  if (!_serverRows || _showTrashed.value) return
  _boardCache.delete(projectId)
  _boardCache.set(projectId, {
    ..._serverRows,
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
    descriptionText: (taskText(row.id)?.html ?? '').replace(/<[^>]+>/g, ' ')
  }
}

function reindexSearch() {
  if (!_search) return
  const search = _search
  const seen = new Set<string>()
  const index = (id: string, signature: string, doc: () => ProjectSearchDoc) => {
    if (seen.has(id)) return
    seen.add(id)
    const known = _indexed.get(id)
    if (known === signature) return
    if (known !== undefined) search.discard(id)
    search.add(doc())
    _indexed.set(id, signature)
  }
  for (const p of _projects.value) {
    index(`project:${p.id}`, p.name, () => ({ id: `project:${p.id}`, type: 'project', name: p.name, title: p.name, descriptionText: '' }))
  }
  for (const t of _allTasks.value) index(`task:${t.id}`, `${taskText(t.id)?.updatedAt}:${t.title}:${t.projectName}`, () => toSearchDoc(t))
  for (const id of [..._indexed.keys()]) {
    if (seen.has(id)) continue
    search.discard(id)
    _indexed.delete(id)
  }
}

// ─── The person's own changes ───────────────────────────────

// The open board as the server last gave it. `_board` and `_subtasks` are these rows with the waiting changes on top
// (boardWrites.ts), so a click shows at once and a refused one goes back.
type Rows = BoardRows<ProjectTask, ProjectColumn>
type Change = RowsChange<ProjectTask, ProjectColumn>
const taskPatch = (id: string, patch: Partial<ProjectTask>): Change => patchTask<ProjectTask, ProjectColumn>(id, patch)
const columnPatch = (id: string, patch: Partial<ProjectColumn>): Change => patchColumn<ProjectTask, ProjectColumn>(id, patch)
let _serverRows: Rows | null = null
let _serverTrashed = 0
// Moves on with each board the server sends, for what is read beside it; this person's own changes leave it alone.
const _boardReads = ref(0)
// The flat task list as the server last gave it; `_allTasks` is what is drawn.
let _serverTaskRows: TaskSearchRow[] = []

interface WaitingWrite {
  // Null when the open screen does not know the row's board.
  projectId: string | null
  change?: Change
  // The same change on the flat list; null takes the row out.
  row?: (row: TaskSearchRow) => TaskSearchRow | null
  // What it does to the count in the board's trash.
  trash?: number
}
const _waiting: WaitingWrite[] = []
// Counts answered changes, so a read that was on its way while one was saved is known to be out of date.
let _answered = 0

// A page that closes takes unsent changes with it, so the browser asks first while any are waiting.
function askBeforeLeaving(event: BeforeUnloadEvent) {
  event.preventDefault()
}
const _queue = createWriteQueue((waiting) => {
  if (typeof window === 'undefined') return
  if (waiting === 1) window.addEventListener('beforeunload', askBeforeLeaving)
  else if (!waiting) window.removeEventListener('beforeunload', askBeforeLeaving)
})
const WRITE_TIMEOUT_MS = 30_000
// Tasks made here that the server does not have yet, for the reads that need it to.
const _creating = new Map<string, Promise<unknown>>()
const _textRequests = new Map<string, Promise<void>>()
// The newest description the search has.
let _textsSince = 0

/** A per-task record with the named tasks as the answer has them: one it does not name has nothing any more. */
function withChanges<V>(current: Record<string, V>, ids: string[], fresh: Record<string, V>): Record<string, V> {
  const changed = new Set(ids)
  return { ...Object.fromEntries(Object.entries(current).filter(([id]) => !changed.has(id))), ...fresh }
}
// Comments the server does not have yet, so a thread read in the meantime keeps them.
const _unsentComments = new Map<string, TaskComment>()
let _reloadTimer: ReturnType<typeof setTimeout> | null = null
// Cards just put in the trash, so an Undo has them back at once.
const _justTrashed = new Map<string, { task: ProjectTask, subtasks: ProjectTask[] }>()

const boardKey = (projectId: string | null) => `board:${projectId}`
const taskKey = (id: string) => `task:${id}`

function drawBoard() {
  if (!_serverRows) {
    _board.value = null
    _subtasks.value = []
    _trashedCount.value = 0
    return
  }
  const mine = _waiting.filter(write => write.projectId === null || write.projectId === _activeProjectId.value)
  const rows = applyChanges(_serverRows, mine.flatMap(write => write.change ?? []))
  if (_board.value?.columns !== rows.columns || _board.value.tasks !== rows.tasks) _board.value = { columns: rows.columns, tasks: rows.tasks }
  if (_subtasks.value !== rows.subtasks) _subtasks.value = rows.subtasks
  _trashedCount.value = Math.max(0, _serverTrashed + mine.reduce((sum, write) => sum + (write.trash ?? 0), 0))
}

function setServerBoard(rows: Rows | null, trashed = 0) {
  _serverRows = rows
  _serverTrashed = trashed
  drawBoard()
  if (rows) keepBoardSoon()
  else _shownFromDevice.value = null
}

// ─── Kept on this device ────────────────────────────────────

// What the next visit draws first (utils/kept.ts): the board under the address the page asks it at.
interface KeptBoard {
  board: BoardPayload
  people: ProjectPerson[]
  project: Project | null
}
interface TextAnswer { id: string, description: string, updatedAt: number }
const PROJECTS_PATH = '/api/projects'
const KEEP_AFTER_MS = 1500
let _keepTimer: ReturnType<typeof setTimeout> | null = null
// The board on screen that came from the device and has not been confirmed by the server yet.
const _shownFromDevice = ref<string | null>(null)

function keepBoardSoon() {
  if (_keepTimer) clearTimeout(_keepTimer)
  _keepTimer = setTimeout(keepBoard, KEEP_AFTER_MS)
}

function keepBoard() {
  _keepTimer = null
  const id = _activeProjectId.value
  // Only what the server has confirmed: not a board from the device, not one with its trash showing, not a change still waiting.
  if (!id || !_serverRows || _shownFromDevice.value === id || _showTrashed.value) return
  const kept: KeptBoard = {
    board: {
      ..._serverRows,
      commentCounts: _commentCounts.value,
      githubBadges: _githubBadges.value,
      crewBoard: _crewBoard.value,
      shareAdmin: _shareAdmin.value,
      linkedCrews: _linkedCrews.value,
      members: _boardMembers.value,
      watching: _boardWatching.value,
      ...boardFieldsOf(id),
      trashedCount: _serverTrashed
    },
    people: _people.value,
    project: _projects.value.find(project => project.id === id) ?? _archivedActive.value
  }
  void keep(boardAddress(id), kept)
}

// The page asks for the same address before the app is there (spa-loading-template.html).
const boardAddress = (id: string) => `/api/projects/${id}/board?small=1`

function drawTaskRows() {
  const changes = _waiting.flatMap(write => write.row ?? [])
  _allTasks.value = changes.length
    ? _serverTaskRows.flatMap(row => changes.reduce<TaskSearchRow | null>((current, change) => current && change(current), row) ?? [])
    : _serverTaskRows
}

function setTaskRows(rows: TaskSearchRow[]) {
  _serverTaskRows = rows
  drawTaskRows()
}

// The board leaves empty values out of its rows.
function readRow(row: ProjectTask): ProjectTask {
  return row.tags ? row : { ...row, tags: [] }
}

/** A write's answer as a row: its description goes to the texts, and the row keeps what a card shows of it. */
function keepSaved(saved: SavedTask): ProjectTask {
  const { description, ...row } = saved
  keepTaskText(saved.id, description ?? '', saved.updatedAt)
  return { ...row, card: taskCardOf(description) }
}

function ingestBoard(projectId: string, board: BoardPayload) {
  _shownFromDevice.value = null
  _boardReads.value++
  setServerBoard({
    columns: board.columns,
    tasks: reconcileTasks(_serverRows?.tasks, board.tasks.map(readRow)),
    subtasks: reconcileTasks(_serverRows?.subtasks, (board.subtasks ?? []).map(readRow))
  }, board.trashedCount ?? 0)
  _commentCounts.value = board.commentCounts ?? {}
  _githubBadges.value = board.githubBadges ?? {}
  _crewBoard.value = board.crewBoard ?? false
  _shareAdmin.value = board.shareAdmin ?? false
  _linkedCrews.value = board.linkedCrews ?? []
  _boardMembers.value = board.members ?? []
  _boardWatching.value = board.watching ?? false
  ingestBoardFields(projectId, board.fields ?? [], board.fieldValues ?? {})
}

// Puts a saved change in the server's rows: the open board's, or those of a board left in the meantime.
function commit(projectId: string, change: Change) {
  if (projectId === _activeProjectId.value) {
    if (_serverRows) {
      _serverRows = change(_serverRows)
      keepBoardSoon()
    }
    return
  }
  const cached = _boardCache.get(projectId)
  if (cached) Object.assign(cached, change(cached))
}

/** Shows a change at once and sends it. The answer is committed by `saved`; a refusal puts the screen back and rejects. */
async function write<R>(waiting: WaitingWrite, keys: string[], send: () => Promise<R>, saved: (answer: R) => void): Promise<R> {
  _waiting.push(waiting)
  drawBoard()
  if (waiting.row) drawTaskRows()
  const done = () => {
    _waiting.splice(_waiting.indexOf(waiting), 1)
    _answered++
  }
  try {
    const answer = await _queue.run(keys, send)
    done()
    saved(answer)
    return answer
  } catch (error) {
    done()
    // The server may have saved it and lost the answer, so the board is read again.
    if (waiting.projectId && waiting.projectId === _activeProjectId.value) void useProjects().reloadBoardQuiet(waiting.projectId)
    throw error
  } finally {
    drawBoard()
    if (waiting.row) drawTaskRows()
  }
}

// The board a task is on, as far as this screen knows.
function projectOfTask(id: string): string | null {
  return findTask(id)?.projectId ?? _allTasks.value.find(row => row.id === id)?.projectId ?? null
}

function findTask(id: string): ProjectTask | undefined {
  return _board.value?.tasks.find(task => task.id === id) ?? _subtasks.value.find(task => task.id === id)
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
    tags: task.tags ?? [],
    assigneeId: task.assigneeId ?? null,
    dueOn: task.dueOn ?? null,
    completedAt: task.completedAt ?? null,
    updatedAt: task.updatedAt
  }
  const idx = _serverTaskRows.findIndex(t => t.id === row.id)
  if (idx < 0) setTaskRows([row, ..._serverTaskRows])
  else setTaskRows([..._serverTaskRows.slice(0, idx), row, ..._serverTaskRows.slice(idx + 1)])
  if (_countsLoaded.value) _countRows.value = [..._countRows.value.filter(t => t.id !== row.id), { id: row.id, projectId: row.projectId, columnId: row.columnId }]
  reindexSearch()
}

function removeSearchRow(id: string) {
  setTaskRows(_serverTaskRows.filter(t => t.id !== id))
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

/** Resolves once a task made here is saved; at once for any other. What hangs off a task cannot be read before that. */
export function taskSaved(id: string): Promise<unknown> {
  return _creating.get(id) ?? Promise.resolve()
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

/** The project list as the server just gave it, for the screen and for the next visit. */
export function takeProjects(projects: Project[]) {
  _projects.value = projects
  reindexSearch()
  void keep(PROJECTS_PATH, projects)
}

// The flat task list is not part of the start: ensureTasks() fetches it the first time a screen or the search reads it.
export function initProjectsStore(
  projects: Project[],
  search: MiniSearch<ProjectSearchDoc>
) {
  _search = search
  _indexed.clear()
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
    takeProjects(await $fetch<Project[]>('/api/projects'))
    reindexSearch()
    _ready.value = true
  }

  // Fetches the flat task index once, when a screen or the search first needs it. Concurrent callers share one request.
  async function ensureTasks() {
    if (_tasksLoaded.value) return
    if (!_tasksRequest) {
      const token = _generation.begin()
      _tasksFailed.value = false
      const request: Promise<void> = $fetch<TaskSearchRow[]>('/api/tasks?fields=list')
        .then((tasks) => {
          // A team switch started while this was in flight: these rows are the old team's, so they are not applied.
          if (!token.isCurrent()) return
          setTaskRows(tasks)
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

  // The descriptions of every task, for the search: all of them the first time, and after that only what changed since.
  async function ensureTaskTexts() {
    const token = _generation.begin()
    const rows = await $fetch<{ id: string, description: string, updatedAt: number }[]>('/api/tasks', { query: { fields: 'text', since: _textsSince } })
    if (!token.isCurrent()) return
    for (const row of rows) {
      keepTaskText(row.id, row.description, row.updatedAt)
      _textsSince = Math.max(_textsSince, row.updatedAt)
    }
    reindexSearch()
  }

  // The description of one task, for its panel. Asked for when it is opened, or a moment before, when the pointer is on its
  // card. Concurrent callers share one request; what is kept already and still current is not asked for again.
  async function loadTaskText(id: string): Promise<void> {
    const row = findTask(id)
    // A row from the device is as old as its text: that they agree says nothing, so the server is asked.
    if (row && _shownFromDevice.value === null && isTextCurrent(id, row.updatedAt)) return
    const asked = _textRequests.get(id)
    if (asked) return asked
    const token = _generation.begin()
    const path = `/api/tasks/${id}`
    if (!taskText(id)) {
      // The text of the last visit shows in the meantime. The editor waits for the server's (TaskDrawer.vue).
      void keptJson<TextAnswer>(path).then((kept) => {
        if (kept && token.isCurrent() && !taskText(id)) keepTaskText(id, kept.description, kept.updatedAt)
      })
    }
    const request = taskSaved(id)
      .then(() => earlyJson(path, () => $fetch<TextAnswer>(path)))
      .then((answer) => {
        if (!token.isCurrent()) return
        keepTaskText(id, answer.description, answer.updatedAt)
        void keep(path, answer)
      })
      .finally(() => _textRequests.delete(id))
    _textRequests.set(id, request)
    return request
  }

  // A few tasks changed elsewhere: only they are read, on the open board and in the flat list.
  async function syncTasks(projectId: string, ids: string[]) {
    const work: Promise<unknown>[] = []
    if (projectId === _activeProjectId.value) work.push(syncBoardTasks(projectId, ids))
    else {
      // The board is read again when it is opened, so what is kept of it only has to be good enough for a moment.
      work.push(syncListRows(ids))
    }
    touchProject(projectId)
    await Promise.all(work)
  }

  async function syncBoardTasks(projectId: string, ids: string[]) {
    // With the trash on screen the whole board is read: a trashed card stays where it was.
    // A board from the device may have missed more than this, and its own read is on its way.
    if (!_serverRows || _showTrashed.value || _shownFromDevice.value === projectId) return reloadBoardQuiet(projectId)
    const answered = _answered
    const token = _generation.begin()
    let delta: DeltaPayload
    try {
      delta = await $fetch<DeltaPayload>(`/api/projects/${projectId}/board`, { query: { tasks: ids.join(',') } })
    } catch {
      return reloadBoardQuiet(projectId)
    }
    if (!token.isCurrent() || _activeProjectId.value !== projectId || !_serverRows) return
    if (answered !== _answered || _showTrashed.value) return reloadSoon(projectId)
    const { rows, gone, complete } = applyBoardDelta(_serverRows, ids, { ...delta, tasks: delta.tasks.map(readRow), subtasks: delta.subtasks.map(readRow) })
    const changed = [...delta.tasks, ...delta.subtasks].map(row => row.id)
    _boardReads.value++
    setServerBoard(rows, delta.trashedCount)
    _commentCounts.value = withChanges(_commentCounts.value, [...changed, ...gone], delta.commentCounts)
    _githubBadges.value = withChanges(_githubBadges.value, [...changed, ...gone], delta.githubBadges)
    mergeBoardFieldValues(projectId, [...changed, ...gone], delta.fieldValues)
    for (const row of delta.tasks) upsertSearchRow(readRow(row))
    for (const id of gone) removeSearchRow(id)
    if (!complete) void reloadBoardQuiet(projectId)
  }

  // The flat list or the sidebar's counts, whichever is in use.
  async function syncListRows(ids: string[]) {
    const fields = _tasksLoaded.value ? 'list' : _countsLoaded.value ? 'counts' : null
    if (!fields) return
    const token = _generation.begin()
    const rows = await $fetch<(TaskSearchRow | TaskCountRow)[]>('/api/tasks', { query: { fields, ids: ids.join(',') } })
    if (!token.isCurrent()) return
    const asked = new Set(ids)
    if (fields === 'list') {
      setTaskRows([...rows as TaskSearchRow[], ..._serverTaskRows.filter(row => !asked.has(row.id))].sort((a, b) => b.updatedAt - a.updatedAt))
      reindexSearch()
    } else _countRows.value = [..._countRows.value.filter(row => !asked.has(row.id)), ...rows as TaskCountRow[]]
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
    const answered = _answered
    const [projects, tasks] = await Promise.all([
      $fetch<Project[]>('/api/projects'),
      _tasksLoaded.value ? $fetch<TaskSearchRow[]>('/api/tasks?fields=list') : Promise.resolve(null)
    ])
    takeProjects(projects)
    if (_activeProjectId.value) await refreshArchivedActive(_activeProjectId.value)
    // A team switch during this sync: its task rows are the old team's, so they are dropped.
    if (!token.isCurrent()) return
    if (tasks) {
      // One of this person's changes was saved while the list was on its way: the list may be from before it.
      if (answered !== _answered) {
        const latest = _answered
        const again = await $fetch<TaskSearchRow[]>('/api/tasks?fields=list')
        if (!token.isCurrent()) return
        // Still saving: the rows on screen are newer than any list. The next news brings the rest.
        if (latest === _answered) setTaskRows(again)
      } else setTaskRows(tasks)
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
    setServerBoard(null)
    _boardCache.clear()
    forgetTaskTexts()
    _textsSince = 0
    clearCustomFields()
    _people.value = []
    _commentCounts.value = {}
    _githubBadges.value = {}
    _activeTags.value = []
    _searchText.value = ''
    _assigneeFilter.value = null
    _showTrashed.value = false
    _activeProjectId.value = null
    // Another team's tasks must not show: a loaded index is fetched again for the new team.
    const hadTasks = _tasksLoaded.value
    const hadCounts = _countsLoaded.value
    _tasksLoaded.value = false
    setTaskRows([])
    _countRows.value = []
    _countsLoaded.value = false
    await load()
    if (hadTasks) await ensureTasks()
    else if (hadCounts) await ensureTaskCounts()
  }

  // `teamId` says which workspace it goes in (null is the personal one); left out, it is the open one.
  async function createProject(name: string, customerId: string | null = null, teamId?: string | null) {
    const project = await $fetch<Project>('/api/projects', {
      method: 'POST', headers: realtimeHeaders(),
      body: { name, customerId, ...(teamId !== undefined && { teamId }) }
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
    setTaskRows(_serverTaskRows.filter(t => t.projectId !== id))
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
    setTaskRows(_serverTaskRows.filter(t => t.projectId !== id))
    reindexSearch()
    _boardCache.delete(id)
    if (_activeProjectId.value === id) {
      _activeProjectId.value = null
      setServerBoard(null)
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
    return `${boardAddress(id)}${_showTrashed.value ? '&trashed=1' : ''}`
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

  // The board as this device kept it, drawn while the server's answer is on its way. An answer that is there first wins.
  async function showKeptBoard(id: string, url: string) {
    const kept = await keptJson<KeptBoard>(url)
    if (!kept) return
    await _initialProjects
    if (_activeProjectId.value !== id || _serverRows || _showTrashed.value) return
    // The row says whether this person is a customer of the board, and the list may not have it (an archived board).
    if (!_projects.value.some(project => project.id === id)) {
      if (!kept.project) return
      _archivedActive.value = kept.project
    }
    _people.value = kept.people
    ingestBoard(id, kept.board)
    _shownFromDevice.value = id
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
        // First, so the changes still waiting for this board are drawn on it.
        _activeProjectId.value = id
        setServerBoard(cached ? { columns: cached.columns, tasks: cached.tasks, subtasks: cached.subtasks } : null)
        _people.value = cached?.people ?? []
        _commentCounts.value = cached?.commentCounts ?? {}
        _githubBadges.value = cached?.githubBadges ?? {}
        _crewBoard.value = cached?.crewBoard ?? false
        _shareAdmin.value = cached?.shareAdmin ?? false
        _linkedCrews.value = cached?.linkedCrews ?? []
        _boardMembers.value = cached?.members ?? []
        _boardWatching.value = cached?.watching ?? false
      }
      const answered = _answered
      const url = boardUrl(id)
      const peopleUrl = `/api/projects/${id}/people`
      if (!_serverRows) void showKeptBoard(id, url)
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
        _people.value = people
        // A board shown from memory is newer than an answer that left before one of this person's changes was saved.
        if (answered === _answered || !_serverRows) ingestBoard(id, board)
        if (answered !== _answered) void reloadBoardQuiet(id)
        // The people came with it, and the kept copy has them too.
        keepBoardSoon()
      }
      _boardLoadError.value = boardLoadStateAfter(_boardLoadError.value, { type: 'loaded' })
      return board
    } catch (error) {
      // A failure keeps the reason for the page's sentence, and the error still goes to the caller.
      const failure = error as { statusCode?: number, status?: number } | null
      const status = failure?.statusCode ?? failure?.status ?? null
      if (status === 403 || status === 404) {
        // Not this person's to see any more: nothing of it stays, on screen or on the device.
        void dropKept(boardUrl(id))
        dropPicture(`/projects/${id}`)
        if (_activeProjectId.value === id && _shownFromDevice.value === id) setServerBoard(null)
      } else if (_shownFromDevice.value === id && _activeProjectId.value === id && _serverRows) {
        // No connection, or the server is away: the board of the last visit stays readable. The socket reads it again once it is back.
        return undefined
      }
      _boardLoadError.value = boardLoadStateAfter(_boardLoadError.value, { type: 'fail', status })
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
  // The list stays the same list while its columns do: every card gets one made from it, and a new one on each change to a
  // task drew every card of the board again.
  const boardColumns = computed<ProjectColumn[]>((previous) => {
    const next = _board.value ? [..._board.value.columns].sort((a, b) => a.position - b.position) : []
    return previous && previous.length === next.length && previous.every((column, i) => column === next[i]) ? previous : next
  })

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
    const id = newRowId()
    const column = await write({
      projectId,
      change: (rows) => {
        const live = rows.columns.filter(other => other.deletedAt == null)
        return { ...rows, columns: [...rows.columns, { id, projectId, name, color: null, position: slotBetween(live, null, null), createdAt: Date.now() }] }
      }
    }, [boardKey(projectId)], () => $fetch<ProjectColumn>(`/api/projects/${projectId}/columns`, {
      method: 'POST', headers: realtimeHeaders(), timeout: WRITE_TIMEOUT_MS,
      body: { id, name }
    }), saved => commit(projectId, rows => ({ ...rows, columns: [...rows.columns.filter(other => other.id !== saved.id), saved] })))
    touchProject(projectId)
    // Which columns read as finished is a fact about the column names, so any
    // change to them re-asks for the board shapes the sidebar counts against.
    void syncProjects().catch(() => {})
    return column
  }

  function updateColumn(id: string, change: Change, body: Record<string, unknown>) {
    const projectId = _activeProjectId.value
    return write({ projectId, change }, [boardKey(projectId)], () => $fetch<ProjectColumn>(`/api/columns/${id}`, {
      method: 'PUT', headers: realtimeHeaders(), timeout: WRITE_TIMEOUT_MS, body
    }), saved => commit(saved.projectId, columnPatch(id, saved)))
  }

  // Colours the column's dot, or clears it back to the one its name implies.
  async function setColumnColor(id: string, color: string | null) {
    return updateColumn(id, columnPatch(id, { color }), { color })
  }

  async function renameColumn(id: string, name: string) {
    const updated = await updateColumn(id, columnPatch(id, { name }), { name })
    void syncProjects().catch(() => {})
    return updated
  }

  async function moveColumn(id: string, beforeId: string | null, afterId: string | null) {
    const expected = placeColumn<ProjectTask, ProjectColumn>(id, beforeId, afterId)
    const updated = await updateColumn(id, expected, { beforeId, afterId })
    // Another place than the one worked out here means the server spread the columns out, so the others moved too.
    if (_serverRows && expected(_serverRows).columns.find(column => column.id === id)?.position !== updated.position) {
      void reloadBoardQuiet(updated.projectId)
    }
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

  // Reads a board without making it the open one. The AI chat inspects boards
  // the user is not looking at, and loadBoard would swap the board under them
  // while the route still points at the old one.
  function fetchBoard(projectId: string) {
    // The full form: the chat reads the descriptions.
    return $fetch<BoardPayload & { tasks: SavedTask[] }>(`/api/projects/${projectId}/board`)
  }

  function isTrashed(row: { deletedAt?: number | null }) {
    return row.deletedAt != null
  }

  async function reloadBoardQuiet(projectId: string) {
    try {
      const answered = _answered
      const url = boardUrl(projectId)
      const board = await $fetch<BoardPayload>(url)
      if (_activeProjectId.value !== projectId) return
      // Read before one of this person's changes was saved, or with the trash the other way: drawing it would undo that on
      // screen, so it is read again once things are quiet.
      if (answered !== _answered || url !== boardUrl(projectId)) return void reloadSoon(projectId)
      ingestBoard(projectId, board)
    } catch { /* board may be gone; leave state as-is */ }
  }

  function reloadSoon(projectId: string) {
    if (_reloadTimer) clearTimeout(_reloadTimer)
    _reloadTimer = setTimeout(() => {
      _reloadTimer = null
      if (_activeProjectId.value === projectId) void reloadBoardQuiet(projectId)
    }, 400)
  }

  // The browser names the new row, so the card is the same card before and after it is saved: it can be opened, moved and
  // edited at once, and those changes wait their turn behind it.
  async function addRow(task: ProjectTask, body: Record<string, unknown>) {
    const { projectId, id } = task
    const request = write({ projectId, change: addTask(task) }, [boardKey(projectId), taskKey(id)], () => $fetch<SavedTask>(`/api/projects/${projectId}/tasks`, {
      method: 'POST', headers: realtimeHeaders(), timeout: WRITE_TIMEOUT_MS,
      body: { ...body, id }
    }), (saved) => {
      const row = keepSaved(saved)
      commit(projectId, putTask(row))
      upsertSearchRow(row)
    })
    _creating.set(id, request.catch(() => {}))
    try {
      const saved = await request
      touchProject(projectId)
      return saved
    } finally {
      _creating.delete(id)
    }
  }

  function draftTask(projectId: string, columnId: string, title: string, id: string): ProjectTask {
    const now = Date.now()
    return {
      id, projectId, columnId, title: title.trim() || 'Untitled', tags: [], visibility: 'customer',
      assigneeId: null, dueOn: null, startOn: null, completedAt: null, parentTaskId: null, position: 0, createdAt: now, updatedAt: now
    }
  }

  async function createTask(projectId: string, columnId: string, title: string, description = '', tags: string[] = []) {
    return addRow({ ...draftTask(projectId, columnId, title, newRowId()), card: taskCardOf(description), tags }, { columnId, title, description, tags })
  }

  async function createSubtask(projectId: string, parentTaskId: string, title: string, id = newRowId()) {
    const parent = findTask(parentTaskId)
    return addRow({ ...draftTask(projectId, parent?.columnId ?? '', title, id), parentTaskId, visibility: parent?.visibility }, { parentTaskId, title })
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
    // What the server will make of it. The description is left out: its editor already shows it, and putting the old text
    // back after a failed save would throw away what was typed.
    const shown: Partial<Pick<ProjectTask, 'title' | 'tags' | 'visibility' | 'assigneeId' | 'dueOn' | 'startOn' | 'completedAt'>> = {}
    if (patch.title !== undefined) shown.title = patch.title.trim() || 'Untitled'
    if (patch.tags !== undefined) shown.tags = [...new Set(patch.tags.map(tag => tag.trim().toLowerCase()).filter(Boolean))].slice(0, 10)
    if (patch.visibility !== undefined) shown.visibility = patch.visibility
    if (patch.assigneeId !== undefined) shown.assigneeId = patch.assigneeId
    if (patch.dueOn !== undefined) shown.dueOn = patch.dueOn
    if (patch.startOn !== undefined) shown.startOn = patch.startOn
    if (patch.completed !== undefined) shown.completedAt = patch.completed ? Date.now() : null
    return sendTask(id, patch, taskPatch(id, shown), row => row.id === id ? { ...row, ...shown } : row)
  }

  // One change to a task that exists. Changes to one task go out in order; a move also waits for the board's other moves,
  // since the server places it by its neighbours.
  async function sendTask(id: string, body: Record<string, unknown>, change: Change, row?: WaitingWrite['row'], alsoAfter: string[] = []) {
    const task = await write({ projectId: projectOfTask(id), change, row }, [taskKey(id), ...alsoAfter], () => $fetch<SavedTask>(`/api/tasks/${id}`, {
      method: 'PUT', headers: realtimeHeaders(), timeout: WRITE_TIMEOUT_MS, body
    }), (answer) => {
      const saved = keepSaved(answer)
      // Asked before the answer is put in: a place other than the one worked out here means the server spread the list out,
      // which moved rows this answer says nothing about.
      const expected = alsoAfter.length && saved.projectId === _activeProjectId.value && _serverRows
        ? [...change(_serverRows).tasks, ...change(_serverRows).subtasks].find(other => other.id === id)?.position
        : saved.position
      commit(saved.projectId, rows => putTask<ProjectTask, ProjectColumn>(saved)(change(rows)))
      upsertSearchRow(saved)
      if (expected !== saved.position) reloadSoon(saved.projectId)
    })
    if (_commentsTaskId.value === id) loadActivity(id).catch(() => {})
    touchProject(task.projectId)
    return task
  }

  async function moveTask(id: string, columnId: string, beforeId: string | null, afterId: string | null) {
    return sendTask(id, { columnId, beforeId, afterId }, moveCard(id, columnId, beforeId, afterId),
      row => row.id === id ? { ...row, columnId } : row, [boardKey(projectOfTask(id))])
  }

  // Same idea as moveTask, but for a subtask: it never changes column, and it
  // can be re-nested under a different parent (indent/outdent) instead of only
  // reordering among its current siblings.
  async function moveSubtask(id: string, parentTaskId: string, beforeId: string | null, afterId: string | null) {
    return sendTask(id, { parentTaskId, beforeId, afterId }, moveUnder(id, parentTaskId, beforeId, afterId), undefined, [boardKey(projectOfTask(id))])
  }

  // First call trashes the card, second removes it for good. The card leaves
  // the search index either way: a trashed task is not something a global
  // search should be able to open.
  async function deleteTask(id: string) {
    const task = findTask(id)
    const projectId = projectOfTask(id)
    // A subtask goes for good, with everything under it, and never counted towards the trash. With the trash on screen a
    // card stays where it is and goes grey.
    const greys = !!task && !task.parentTaskId && task.deletedAt == null && _showTrashed.value
    const trash = !task || task.parentTaskId ? 0 : task.deletedAt == null ? 1 : -1
    const change: Change = greys ? taskPatch(id, { deletedAt: Date.now(), deletedVia: 'ui' }) : dropTask(id)
    if (task && trash === 1) {
      const chain = chainIds(id, _subtasks.value)
      _justTrashed.set(id, { task, subtasks: _subtasks.value.filter(sub => chain.has(sub.id)) })
      if (_justTrashed.size > 20) _justTrashed.delete(_justTrashed.keys().next().value!)
    }
    const res = await write({ projectId, change, trash, row: row => row.id === id ? null : row }, [taskKey(id), boardKey(projectId)],
      () => $fetch<{ ok: boolean, permanent: boolean }>(`/api/tasks/${id}`, { method: 'DELETE', headers: realtimeHeaders(), timeout: WRITE_TIMEOUT_MS }),
      () => {
        if (projectId) commit(projectId, change)
        if (projectId === _activeProjectId.value) _serverTrashed += trash
        removeSearchRow(id)
      })
    return res
  }

  async function restoreTask(id: string) {
    const projectId = projectOfTask(id) ?? _justTrashed.get(id)?.task.projectId ?? _activeProjectId.value
    const held = _justTrashed.get(id)
    const change: Change = (rows) => {
      const live = { deletedAt: null, deletedVia: null }
      if (rows.tasks.some(row => row.id === id)) return taskPatch(id, live)(rows)
      if (!held) return rows
      const known = new Set(rows.subtasks.map(row => row.id))
      return {
        ...rows,
        tasks: [...rows.tasks, { ...held.task, ...live }],
        subtasks: [...rows.subtasks, ...held.subtasks.filter(row => !known.has(row.id))]
      }
    }
    const res = await write({ projectId, change, trash: -1 }, [taskKey(id), boardKey(projectId)],
      () => $fetch<{ ok: boolean, task: SavedTask, restoredColumn: string | null }>(`/api/tasks/${id}/restore`, {
        method: 'POST', headers: realtimeHeaders(), timeout: WRITE_TIMEOUT_MS
      }), (answer) => {
        const row = answer.task && keepSaved(answer.task)
        if (projectId) commit(projectId, rows => row ? putTask<ProjectTask, ProjectColumn>(row)(change(rows)) : change(rows))
        if (projectId === _activeProjectId.value) _serverTrashed = Math.max(0, _serverTrashed - 1)
        if (row) upsertSearchRow(row)
      })
    _justTrashed.delete(id)
    // Its column may have come back with it, and the cards beside it may have moved over.
    if (projectId) void reloadBoardQuiet(projectId)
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
    // A task opened right after it was made has nothing to read until the server has it.
    if (_creating.has(taskId)) await taskSaved(taskId)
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
      const saved = new Set(comments.map(c => c.id))
      const unsent = [..._unsentComments.values()].filter(c => c.taskId === taskId && !saved.has(c.id))
      _comments.value = [...comments, ...unsent]
      _commentCounts.value = { ..._commentCounts.value, [taskId]: _comments.value.length }
    }
    return comments
  }

  // Staff updates start internal unless asked otherwise; the server ignores the
  // choice for a customer contact, whose updates are always customer-visible.
  // replyTo is the id of the comment this one answers; the server checks the author may see it.
  // The author is who the comment is signed with until the server's copy takes its place.
  async function addComment(
    taskId: string, body: string, visibility?: Visibility, replyTo?: string,
    author: { userId: string, userName: string | null, replyTo?: CommentReplyPreview | null } = { userId: '', userName: null }
  ) {
    const id = newRowId()
    const show = (comment: TaskComment | null) => {
      if (_commentsTaskId.value !== taskId) return
      const known = _comments.value.some(c => c.id === id)
      if (!comment) _comments.value = _comments.value.filter(c => c.id !== id)
      else _comments.value = known ? _comments.value.map(c => c.id === id ? comment : c) : [..._comments.value, comment]
    }
    const count = (by: number) => {
      _commentCounts.value = { ..._commentCounts.value, [taskId]: Math.max(0, (_commentCounts.value[taskId] ?? 0) + by) }
    }
    const draft: TaskComment = { id, taskId, body, visibility: visibility ?? 'customer', createdAt: Date.now(), createdVia: 'ui', ...author }
    _unsentComments.set(id, draft)
    show(draft)
    count(1)
    try {
      const comment = await _queue.run([taskKey(taskId)], () => $fetch<TaskComment>(`/api/tasks/${taskId}/comments`, {
        method: 'POST', headers: realtimeHeaders(), timeout: WRITE_TIMEOUT_MS,
        body: { id, body, visibility, ...(replyTo ? { replyTo } : {}) }
      }))
      _unsentComments.delete(id)
      show(comment)
      return comment
    } catch (error) {
      _unsentComments.delete(id)
      show(null)
      count(-1)
      throw error
    }
  }

  // Shows a change to one comment at once, and puts the comment back when the server refuses it.
  async function changeComment<R>(taskId: string, commentId: string, patch: Partial<TaskComment>, body: Record<string, unknown>) {
    const before = _comments.value.find(c => c.id === commentId)
    const show = (change: Partial<TaskComment>) => {
      _comments.value = _comments.value.map(c => c.id === commentId ? { ...c, ...change } : c)
    }
    show(patch)
    try {
      const updated = await _queue.run([taskKey(taskId)], () => $fetch<R>(`/api/tasks/${taskId}/comments/${commentId}`, {
        method: 'PUT', headers: realtimeHeaders(), timeout: WRITE_TIMEOUT_MS, body
      }))
      show(updated as Partial<TaskComment>)
      return updated
    } catch (error) {
      if (before) show(before)
      throw error
    }
  }

  async function editComment(taskId: string, commentId: string, body: string) {
    return changeComment<Pick<TaskComment, 'id' | 'body' | 'editedAt'>>(taskId, commentId, { body }, { body })
  }

  async function setCommentVisibility(taskId: string, commentId: string, visibility: Visibility) {
    return changeComment<Pick<TaskComment, 'id' | 'visibility'>>(taskId, commentId, { visibility }, { visibility })
  }

  async function deleteComment(taskId: string, commentId: string) {
    const before = _comments.value.find(c => c.id === commentId)
    const count = (by: number) => {
      if (before) _commentCounts.value = { ..._commentCounts.value, [taskId]: Math.max(0, (_commentCounts.value[taskId] ?? 1) + by) }
    }
    _comments.value = _comments.value.filter(c => c.id !== commentId)
    count(-1)
    try {
      await _queue.run([taskKey(taskId)], () => $fetch<{ ok: boolean }>(`/api/tasks/${taskId}/comments/${commentId}`, {
        method: 'DELETE', headers: realtimeHeaders(), timeout: WRITE_TIMEOUT_MS
      }))
    } catch (error) {
      if (before && _commentsTaskId.value === taskId && !_comments.value.some(c => c.id === commentId)) {
        _comments.value = [..._comments.value, before].sort((a, b) => a.createdAt - b.createdAt)
      }
      count(1)
      throw error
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
    boardReads: _boardReads,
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
    ensureTaskTexts,
    loadTaskText,
    syncTasks,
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

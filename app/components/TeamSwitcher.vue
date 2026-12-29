<script setup lang="ts">
import type { DropdownMenuItem } from '@nuxt/ui'
import { isInWorkspace, landingBoard } from '~/utils/workspaceGroups'
import { workspaceLabel } from '~/utils/workspaceLabel'

const { teams, activeTeam, isPending } = useTeams()
const { isInstanceAdmin, canCreateOrganizations } = useAuth()
const { projects } = useProjects()
const { switchWorkspace } = useWorkspace()

const showCreateModal = ref(false)
const showJoinModal = ref(false)
const showCustomersModal = ref(false)
const showAdminModal = ref(false)

const route = useRoute()

// The boards of every workspace are in the list already, so nothing is loaded again. Someone looking at a board of another
// workspace goes to this one's most recent board; goals, portfolios and the team page show the new workspace in place.
async function handleSelectTeam(id: string | null) {
  await switchWorkspace(id)
  const here = projects.value.find(project => project.id === route.params.id)
  if (!here || isInWorkspace(here, id)) return
  const next = landingBoard(projects.value, id)
  if (next && isInWorkspace(next, id)) await navigateTo(`/projects/${next.id}`)
}

const dropdownItems = computed<DropdownMenuItem[]>(() => {
  const items: DropdownMenuItem[] = []

  // Personal workspace item
  items.push({
    label: 'Personal Workspace',
    icon: 'i-lucide-user',
    active: !activeTeam.value,
    onSelect: () => handleSelectTeam(null)
  })

  if (teams.value.length > 0) {
    items.push({
      type: 'label',
      label: 'Your Teams'
    })

    teams.value.forEach((t) => {
      items.push({
        label: t.name,
        icon: 'i-lucide-users',
        active: activeTeam.value?.id === t.id,
        onSelect: () => handleSelectTeam(t.id)
      })
    })
  }

  // Only for people who cannot create teams: the sentence would contradict the Create Team entry.
  if (!canCreateOrganizations.value) {
    items.push({
      slot: 'teams-hint',
      // A click on the sentence keeps the menu open; only the link does anything.
      onSelect: (event: Event) => event.preventDefault()
    })
  }

  items.push({
    type: 'separator'
  })

  // Owning an organisation is handed out by the instance admin; the server
  // refuses the rest, so the menu does not offer it to them.
  if (canCreateOrganizations.value) {
    items.push({
      label: 'Create Team',
      icon: 'i-lucide-plus',
      onSelect: () => { showCreateModal.value = true }
    })
  }

  items.push({
    label: 'Join a team with a code',
    icon: 'i-lucide-key-round',
    onSelect: () => { showJoinModal.value = true }
  })

  if (activeTeam.value) {
    items.push({
      label: 'Customers',
      icon: 'i-lucide-building-2',
      onSelect: () => { showCustomersModal.value = true }
    })
    items.push({
      label: 'Team',
      icon: 'i-lucide-settings-2',
      onSelect: () => { navigateTo('/team') }
    })
  }

  if (isInstanceAdmin.value) {
    items.push({
      label: 'Accounts on this instance',
      icon: 'i-lucide-shield',
      onSelect: () => { showAdminModal.value = true }
    })
  }

  return items
})
</script>

<template>
  <div>
    <UDropdownMenu
      :items="dropdownItems"
      :content="{ align: 'start', collisionPadding: 12 }"
      :ui="{ content: 'w-56' }"
    >
      <template #teams-hint>
        <p class="px-2 py-1.5 text-xs text-muted">
          Teams are created by an admin. Have a join code?
          <button
            type="button"
            class="text-primary hover:underline"
            data-team-join-link
            @click="showJoinModal = true"
          >
            Join a team with a code
          </button>
        </p>
      </template>
      <button class="flex w-full items-center gap-2 rounded-lg border border-default bg-elevated/50 px-2.5 py-1.5 text-xs text-default hover:bg-elevated transition-colors">
        <div class="flex size-5 shrink-0 items-center justify-center rounded bg-primary/10 text-primary font-medium">
          <UIcon
            :name="activeTeam ? 'i-lucide-users' : 'i-lucide-user'"
            class="size-3.5"
          />
        </div>
        <span class="min-w-0 flex-1 truncate text-left font-medium">
          {{ workspaceLabel({ teamName: activeTeam?.name ?? null, pending: isPending }) }}
        </span>
        <UBadge
          v-if="activeTeam"
          size="xs"
          variant="subtle"
          color="neutral"
          class="shrink-0 text-[10px]"
        >
          Team
        </UBadge>
        <UIcon
          name="i-lucide-chevrons-up-down"
          class="size-3.5 shrink-0 opacity-50"
        />
      </button>
    </UDropdownMenu>

    <TeamJoinCreateModals
      v-model:create-open="showCreateModal"
      v-model:join-open="showJoinModal"
    />
    <CustomersModal v-model:open="showCustomersModal" />
    <AdminUsersModal
      v-if="isInstanceAdmin"
      v-model:open="showAdminModal"
    />
  </div>
</template>

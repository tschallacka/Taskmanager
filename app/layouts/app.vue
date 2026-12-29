<script setup lang="ts">
const { sidebarOpen } = useSidebar()
// The sidebar is 240 px and collapses to a 64 px rail. The state is remembered in this browser (localStorage).
const RAIL_KEY = 'app-sidebar-rail'
const railCollapsed = ref(false)
onMounted(() => {
  try {
    railCollapsed.value = localStorage.getItem(RAIL_KEY) === '1'
  } catch { /* no storage here: the sidebar opens wide */ }
})
watch(railCollapsed, (value) => {
  try {
    localStorage.setItem(RAIL_KEY, value ? '1' : '0')
  } catch { /* no storage here: the choice lasts this visit */ }
})
// The search dialog and the chat are not part of the first screen: their code loads once the page is drawn.
const pageDrawn = ref(false)
onNuxtReady(() => {
  pageDrawn.value = true
})
</script>

<template>
  <UDashboardGroup
    unit="px"
    storage="local"
    storage-key="app-sidebar"
  >
    <UDashboardSidebar
      id="app-sidebar"
      v-model:open="sidebarOpen"
      v-model:collapsed="railCollapsed"
      collapsible
      :collapsed-size="64"
      :resizable="false"
      :default-size="240"
      :toggle="false"
      :ui="{
        root: 'bg-default',
        header: 'hidden',
        body: 'p-0 gap-0 overflow-hidden',
        footer: 'hidden',
        handle: 'hidden',
        content: 'max-w-[80vw]'
      }"
    >
      <template #default="{ collapsed }">
        <AppSidebar
          :collapsed="collapsed"
          @close="sidebarOpen = false"
          @toggle-rail="railCollapsed = !railCollapsed"
        />
      </template>
    </UDashboardSidebar>

    <!-- One top bar on every page: the sidebar button on a phone, the page title (breadcrumb) and the page's own
         actions. Pages put their title and actions into the two named places with Teleport (defer). -->
    <div
      data-testid="app-main"
      class="flex min-w-0 flex-1 flex-col overflow-hidden"
    >
      <header
        data-testid="app-topbar"
        class="flex shrink-0 flex-wrap items-center gap-2 border-b border-default px-4 py-3 lg:px-6"
      >
        <UButton
          icon="i-lucide-panel-left"
          color="neutral"
          variant="ghost"
          size="sm"
          class="lg:hidden"
          aria-label="Open sidebar"
          @click="sidebarOpen = true"
        />
        <div
          id="app-topbar-title"
          class="flex min-w-0 flex-1 items-center gap-2"
        />
        <div
          id="app-topbar-actions"
          class="flex shrink-0 items-center gap-2 max-sm:w-full empty:hidden"
        />
      </header>
      <!-- The page scrolls here: a page without a scroller of its own (the help pages, Instance settings at a short
           window) reaches its last line. Horizontal overflow stays clipped, as it was. -->
      <div class="flex min-w-0 flex-1 overflow-x-hidden overflow-y-auto pb-[calc(3.5rem+env(safe-area-inset-bottom,0px))] lg:pb-0">
        <slot />
      </div>
    </div>

    <!-- The phone's bottom tab bar (9/9). The page above keeps its bottom clear of it at phone width. -->
    <BottomTabBar />

    <template v-if="pageDrawn">
      <LazySearchModal />
      <LazyAiChatWidget />
    </template>
  </UDashboardGroup>
</template>

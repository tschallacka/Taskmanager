<script setup lang="ts">
// The small grey icon button of a row or a column head: it looks like UButton (xs, neutral, ghost) and is one element. A
// UButton is some eight components, and a board draws two for every column and one for every project.
// It has no text, so give it an aria-label.
defineProps<{ icon: string }>()
</script>

<template>
  <button
    type="button"
    class="inline-flex items-center rounded-md p-1 text-default transition hover:bg-elevated focus:outline-none focus-visible:bg-elevated active:bg-elevated"
  >
    <UIcon
      :name="icon"
      class="size-4 shrink-0"
    />
  </button>
</template>

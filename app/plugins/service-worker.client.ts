/// <reference types="vite-plugin-pwa/client" />
import { registerSW } from 'virtual:pwa-register'

// Registers the service worker, which gives the page and the app's code from this device. After a release it fetches the new
// page beside the one that is running, and the next load is the new version. An open tab moves over by itself, but only while
// nobody is looking and nothing is being written: a reload under someone's hands loses their place.
export default defineNuxtPlugin(() => {
  if (import.meta.dev || !('serviceWorker' in navigator)) return
  let waiting = false
  let timer: ReturnType<typeof setTimeout> | null = null

  function busy() {
    const focus = document.activeElement as HTMLElement | null
    const writing = !!focus && (focus.isContentEditable || focus instanceof HTMLInputElement || focus instanceof HTMLTextAreaElement)
    return writing || !!document.querySelector('[role="dialog"]')
  }

  document.addEventListener('visibilitychange', () => {
    if (timer) clearTimeout(timer)
    timer = null
    if (!waiting || document.visibilityState === 'visible') return
    timer = setTimeout(() => {
      if (document.visibilityState !== 'visible' && !busy()) window.location.reload()
    }, 5000)
  })

  onNuxtReady(() => registerSW({
    immediate: true,
    onNeedReload: () => {
      waiting = true
    }
  }))
})

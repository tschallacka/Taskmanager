import { readSession } from '~/composables/useAuth'

// Opens the live-update socket for a signed-in user. Nothing on screen waits for it, so it does not hold the app's start.
export default defineNuxtPlugin(() => {
  readSession().then(({ data: session }) => {
    if (!session) return
    useRealtime().start()
    // The inbox is read once and then kept current by the same socket. It waits for the page to be drawn: its three
    // requests would otherwise take the connections the board needs.
    onNuxtReady(() => useNotifications().init())
  }).catch(() => {})
})

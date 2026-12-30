import { isPublicPagePath } from '#shared/utils/publicPaths'

// Fetches the frame of the app (sidebar and top bar) beside the page's own code. Nuxt asks for it only when the page's code is
// there and the session is known, one round trip after the other. A page a visitor can open has no such frame.
export default defineNuxtPlugin({
  name: 'early-layout',
  // Before Nuxt's router (-20), which holds every later plugin until the page's code has arrived.
  order: -30,
  setup() {
    const path = window.location.pathname
    if (path === '/login' || isPublicPagePath(path)) return
    // When it fails the layout is asked for again in the usual way, and the error is handled there.
    import('~/layouts/app.vue').catch(() => {})
  }
})

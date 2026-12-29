import { readSession } from '~/composables/useAuth'
import { applyRememberedColors, loadUserSettings } from '~/composables/useUserSettings'

// The app does not wait for the settings: it starts in the colours of the last visit, and the answer corrects them.
export default defineNuxtPlugin(() => {
  applyRememberedColors()
  readSession()
    .then(({ data: session }) => session ? loadUserSettings() : undefined)
    .catch(() => {})
})

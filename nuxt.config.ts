import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { send, setResponseHeader, setResponseStatus } from 'h3'

// https://nuxt.com/docs/api/configuration/nuxt-config
export default defineNuxtConfig({

  modules: [
    '@nuxt/eslint',
    '@nuxt/ui',
    '@vite-pwa/nuxt'
  ],

  ssr: false,

  devtools: {
    enabled: process.env.NODE_ENV !== 'production'
  },

  // The page is served without server rendering, so this viewport is the one in the first HTML. viewport-fit=cover lets
  // env(safe-area-inset-*) reach the page on a notched phone (the tab bar keeps clear of the home indicator).
  app: {
    head: {
      meta: [
        { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' }
      ]
    }
  },

  css: ['~/assets/css/main.css'],

  // System is the default, so a new visitor follows their device; someone who chose dark or light keeps that choice in their browser.
  colorMode: { preference: 'system' },
  runtimeConfig: {
    public: {
      discordEnabled: false,
      githubEnabled: false,
      googleEnabled: false,
      oidcEnabled: false,
      // Label for the sign-in button, e.g. the name of your Authentik or Keycloak.
      oidcName: 'Single sign-on',
      emailCodeEnabled: false,
      passkeysEnabled: true,
      allowSignUp: true
    }
  },

  // A tab left open over a deploy asks for a file that is gone: it reloads at once, also when a part of a page is missing and
  // not only on the next click to another page.
  experimental: {
    emitRouteChunkError: 'automatic-immediate'
  },

  compatibilityDate: '2025-01-15',

  nitro: {
    preset: 'bun',
    // The built files are compressed once, at build time and at the highest level, not again for every visitor.
    compressPublicAssets: { gzip: true, brotli: true },
    // The help pages in docs/ ship inside the server build, so a deployed instance has the same
    // pages the repository has. server/utils/helpStore.ts reads them as `assets:docs`.
    serverAssets: [
      { baseName: 'docs', dir: fileURLToPath(new URL('./docs', import.meta.url)) },
      // The privacy policy and the legal notice (legal/README.md). Served only when published (server/utils/legalPages.ts).
      { baseName: 'legal', dir: fileURLToPath(new URL('./legal', import.meta.url)) }
    ],
    // In dev, a server error is printed as plain text with its stack and answered
    // as JSON. The default renderer (youch) reads source maps through a
    // WebAssembly parser that traps ("unreachable") on this project's bundles,
    // which hid the original error and took the dev worker down with it.
    devErrorHandler: (error, event) => {
      console.error(`[dev] ${event.method} ${event.path} -> ${error.statusCode}:`, error.stack ?? error.message)
      setResponseStatus(event, error.statusCode || 500, error.statusMessage)
      setResponseHeader(event, 'content-type', 'application/json')
      return send(event, JSON.stringify({
        statusCode: error.statusCode || 500,
        statusMessage: error.statusMessage,
        message: error.message,
        data: error.data
      }))
    },
    // Live updates: the browser listens on /_ws for changes made elsewhere —
    // an AI agent over MCP, a teammate, another tab.
    experimental: {
      websocket: true
    },
    typescript: {
      tsConfig: {
        compilerOptions: {
          // Notes are stored as editor HTML, so the API parses and rewrites it
          // through a server-side DOM implementation. That code needs the DOM
          // interface types, which Nitro leaves out by default.
          lib: ['esnext', 'webworker', 'dom', 'dom.iterable']
        }
      }
    }
  },

  vite: {
    plugins: [{
      // Nuxt UI's Icon, wherever it is used, is ours: one element instead of three components (app/overrides/Icon.ts).
      name: 'light-icon',
      enforce: 'pre',
      resolveId(source, importer) {
        if (!source.endsWith('/Icon.vue')) return
        const file = source.startsWith('.') && importer ? resolve(dirname(importer), source) : source
        if (file.endsWith('/@nuxt/ui/dist/runtime/components/Icon.vue')) return fileURLToPath(new URL('./app/overrides/Icon.ts', import.meta.url))
      }
    }],
    build: {
      rollupOptions: {
        output: {
          // Joins small files that several pages share. Without it a board asked for about 90 files, and a browser fetches only
          // six at a time from a server without HTTP/2.
          experimentalMinChunkSize: 40_000
        }
      }
    },
    resolve: {
      dedupe: [
        '@tiptap/core',
        '@tiptap/pm',
        'prosemirror-model',
        'prosemirror-state',
        'prosemirror-tables',
        'prosemirror-view'
      ]
    },
    optimizeDeps: {
      include: [
        '@nuxt/ui > prosemirror-state',
        '@nuxt/ui > prosemirror-transform',
        '@nuxt/ui > prosemirror-model',
        '@nuxt/ui > prosemirror-view',
        '@nuxt/ui > prosemirror-gapcursor',
        '@tiptap/extension-table',
        '@tiptap/pm/tables'
      ]
    }
  },
  hooks: {
    // The per-section address of a project's settings (/projects/<id>/settings/<key>) is a sibling of the board page: it
    // only redirects to the board page's settings tab (settingsTargetFor). The board page itself is not changed.
    'pages:extend': (pages) => {
      pages.push({
        name: 'project-settings-section',
        path: '/projects/:id/settings/:section',
        file: fileURLToPath(new URL('./app/components/settings/ProjectSettingsRedirect.vue', import.meta.url))
      })
    }
  },

  eslint: {
    config: {
      stylistic: {
        commaDangle: 'never',
        braceStyle: '1tbs'
      }
    }
  },

  // Icons come from our own server only. The two collections the app uses are bundled on the server, the icons it
  // uses are bundled into the client, and a missing icon is not looked up at the public Iconify API (no visitor's IP
  // goes to a third party). Card mwjfpwrmy51vqimyvsj.
  icon: {
    provider: 'server',
    fallbackToApi: false,
    serverBundle: { collections: ['lucide', 'simple-icons'] },
    clientBundle: { scan: true }
  },

  pwa: {
    registerType: 'autoUpdate',
    manifest: {
      name: 'Taskmanager',
      short_name: 'Taskmanager',
      description: 'Self-hosted projects, tasks and notes',
      theme_color: '#18181b',
      background_color: '#18181b',
      display: 'standalone',
      orientation: 'portrait',
      scope: '/',
      start_url: '/',
      icons: [
        {
          src: 'logo.svg',
          sizes: 'any',
          type: 'image/svg+xml',
          purpose: 'any'
        },
        {
          src: 'pwa-64x64.png',
          sizes: '64x64',
          type: 'image/png'
        },
        {
          src: 'pwa-192x192.png',
          sizes: '192x192',
          type: 'image/png'
        },
        {
          src: 'pwa-512x512.png',
          sizes: '512x512',
          type: 'image/png'
        },
        {
          src: 'maskable-icon-512x512.png',
          sizes: '512x512',
          type: 'image/png',
          purpose: 'maskable'
        }
      ]
    },
    workbox: {
      // Only the page itself is fetched ahead. It was every file of the app (2.7 MB, the 3D office and the diagram code
      // included), on the first visit and again after a deploy, beside the requests of the board being opened.
      globPatterns: ['*.{html,svg,ico}', '_nuxt/entry*.css'],
      // The page is written by the server and is no file of the build, so it is named here, with a new revision for each build.
      // Without it the worker had no page to give and its script stopped at that line, before the rule for the app's code.
      additionalManifestEntries: [{ url: '/', revision: Date.now().toString(36) }],
      navigateFallback: '/',
      // Only the pages of the signed-in app come from the device. Everything else is the server's: the API and the sign-ins
      // that come back through it, the login page, invitations, shared boards, the legal pages and the crew's files.
      navigateFallbackAllowlist: [/^\/(?:$|\?|(?:projects|office|team|people|settings|shared-with-me)(?:[/?]|$))/],
      // The rest is kept once it has been used. A built file's name changes with its content, so a kept one is never stale.
      runtimeCaching: [{
        urlPattern: /\/_nuxt\/.+\.(?:js|css)$/,
        handler: 'CacheFirst',
        options: {
          cacheName: 'taskmanager-assets',
          expiration: { maxEntries: 300, maxAgeSeconds: 60 * 60 * 24 * 60 },
          cacheableResponse: { statuses: [200] }
        }
      }],
      // Web Push: show what the server sends and open it on a click.
      importScripts: ['/push-sw.js']
    },
    // The app registers the worker itself (app/plugins/service-worker.client.ts): the module's own way reloads an open page the
    // moment a release is in.
    client: {
      registerPlugin: false
    },
    devOptions: {
      enabled: false,
      type: 'module'
    }
  }
})

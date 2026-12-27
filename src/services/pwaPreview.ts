import { ProjectFile, PwaAuditItem, PwaManifestConfig } from '../types/ide';

/**
 * The preview runs in an isolated origin, so project code cannot read the IDE storage (API keys,
 * tokens). There the browser blocks storage, cookies and service workers with an exception:
 * these in-memory stand-ins, valid until the preview reloads, keep ordinary PWAs running.
 */
const ISOLATED_PREVIEW_SHIM = `<script>
(function() {
  function define(target, name, descriptor) {
    try { Object.defineProperty(target, name, Object.assign({ configurable: true }, descriptor)); } catch (e) {}
  }
  function createStorage() {
    var data = new Map();
    var api = {
      getItem: function(k) { k = String(k); return data.has(k) ? data.get(k) : null; },
      setItem: function(k, v) { data.set(String(k), String(v)); },
      removeItem: function(k) { data.delete(String(k)); },
      clear: function() { data.clear(); },
      key: function(i) { var k = Array.from(data.keys())[i]; return k === undefined ? null : k; }
    };
    return new Proxy(api, {
      get: function(t, k) {
        if (k === 'length') return data.size;
        if (typeof k === 'symbol' || k in t) return t[k];
        return data.has(k) ? data.get(k) : undefined;
      },
      set: function(t, k, v) { data.set(String(k), String(v)); return true; },
      deleteProperty: function(t, k) { data.delete(String(k)); return true; },
      has: function(t, k) { return k in t || data.has(String(k)); },
      ownKeys: function() { return Array.from(data.keys()); },
      getOwnPropertyDescriptor: function(t, k) {
        return data.has(k) ? { value: data.get(k), writable: true, enumerable: true, configurable: true } : undefined;
      }
    });
  }
  define(window, 'localStorage', { value: createStorage() });
  define(window, 'sessionStorage', { value: createStorage() });

  var cookies = new Map();
  define(document, 'cookie', {
    get: function() {
      return Array.from(cookies, function(c) { return c[0] + '=' + c[1]; }).join('; ');
    },
    set: function(text) {
      var parts = String(text).split(';');
      var eq = parts[0].indexOf('=');
      var name = parts[0].slice(0, Math.max(eq, 0)).trim();
      var expired = parts.slice(1).some(function(p) {
        var m = /^\\s*(max-age|expires)\\s*=\\s*(.*)$/i.exec(p);
        if (!m) return false;
        return m[1].toLowerCase() === 'max-age' ? Number(m[2]) <= 0 : Date.parse(m[2]) <= Date.now();
      });
      if (expired) cookies.delete(name);
      else cookies.set(name, parts[0].slice(eq + 1).trim());
    }
  });

  var swTarget = new EventTarget();
  define(swTarget, 'controller', { value: null });
  define(swTarget, 'ready', { value: new Promise(function() {}) });
  swTarget.register = function() {
    return Promise.reject(new Error('Service Worker non disponibile nell\\'anteprima: funziona nella PWA pubblicata.'));
  };
  swTarget.getRegistration = function() { return Promise.resolve(undefined); };
  swTarget.getRegistrations = function() { return Promise.resolve([]); };
  define(navigator, 'serviceWorker', { value: swTarget });
})();
</script>`;

/**
 * Inserts the shim before any project script. It goes right after the doctype (which must stay
 * first, or the page switches to quirks mode): the parser puts it in the head by itself.
 */
function injectPreviewShim(html: string): string {
  const at = /^\s*(?:<!--[\s\S]*?-->\s*)*<!doctype[^>]*>/i.exec(html)?.[0].length ?? 0;
  return html.slice(0, at) + ISOLATED_PREVIEW_SHIM + html.slice(at);
}

export function buildPreviewHtml(files: ProjectFile[], simulateOffline: boolean): string {
  const htmlFile = files.find((f) => f.path === 'index.html')?.content || '<h1>index.html mancante</h1>';
  const cssFile = files.find((f) => f.path === 'styles.css')?.content || '';
  const jsFile = files.find((f) => f.path === 'app.js')?.content || '';

  const consoleBridge = `
    <script>
      (function() {
        const origLog = console.log;
        const origErr = console.error;
        const origWarn = console.warn;
        function send(level, args) {
          try {
            window.parent.postMessage({
              source: 'codefid-preview',
              level,
              message: args.map(a => typeof a === 'object' ? JSON.stringify(a) : String(a)).join(' ')
            }, '*');
          } catch (e) {}
        }
        console.log = function(...args) { send('info', args); origLog.apply(console, args); };
        console.warn = function(...args) { send('warn', args); origWarn.apply(console, args); };
        console.error = function(...args) { send('error', args); origErr.apply(console, args); };
        window.addEventListener('error', function(e) {
          send('error', [e.message + ' (line ' + e.lineno + ')']);
        });
      })();
    </script>
  `;

  const offlineBanner = simulateOffline
    ? `<div style="background:#f59e0b;color:#111827;font-family:sans-serif;font-size:12px;font-weight:700;padding:6px 12px;text-align:center;">
         ⚡ MODALITÀ OFFLINE SIMULATA — Risorse servite da Service Worker Cache (sw.js)
       </div>`
    : '';

  let compiled = htmlFile;

  // Replace external stylesheet link with inline style
  if (compiled.includes('href="styles.css"')) {
    compiled = compiled.replace(
      /<link[^>]*href="styles\.css"[^>]*>/i,
      () => `<style>\n${cssFile}\n</style>`
    );
  } else {
    compiled = compiled.replace('</head>', () => `<style>\n${cssFile}\n</style>\n</head>`);
  }

  // Inject console bridge and offline banner
  compiled = compiled.replace('<body>', () => `<body>\n${offlineBanner}\n${consoleBridge}`);

  // Replace external app.js script with inline script
  if (compiled.includes('src="app.js"')) {
    compiled = compiled.replace(
      /<script[^>]*src="app\.js"[^>]*><\/script>/i,
      () => `<script>\n${jsFile}\n</script>`
    );
  } else {
    compiled = compiled.replace('</body>', () => `<script>\n${jsFile}\n</script>\n</body>`);
  }

  return injectPreviewShim(compiled);
}

export function auditPwaProject(files: ProjectFile[]): { score: number; items: PwaAuditItem[] } {
  const html = files.find((f) => f.path === 'index.html')?.content || '';
  const manifestRaw = files.find((f) => f.path === 'manifest.json')?.content || '';
  const sw = files.find((f) => f.path === 'sw.js')?.content || '';
  const js = files.find((f) => f.path === 'app.js')?.content || '';

  let parsedManifest: Record<string, any> | null = null;
  try {
    parsedManifest = JSON.parse(manifestRaw);
  } catch {
    parsedManifest = null;
  }

  const hasValidManifest = Boolean(
    parsedManifest && parsedManifest.name && parsedManifest.short_name && parsedManifest.start_url
  );
  const hasIcons = Boolean(
    parsedManifest && Array.isArray(parsedManifest.icons) && parsedManifest.icons.length >= 2
  );
  const hasStandaloneDisplay = Boolean(
    parsedManifest && ['standalone', 'fullscreen'].includes(parsedManifest.display)
  );
  const hasServiceWorkerFetch =
    sw.includes("addEventListener('fetch'") || sw.includes('addEventListener("fetch"');
  const hasServiceWorkerRegistration =
    js.includes('serviceWorker') || html.includes('serviceWorker');
  const hasViewportMeta = html.includes('name="viewport"');
  const hasThemeColor = html.includes('name="theme-color"');

  const items: PwaAuditItem[] = [
    {
      id: 'manifest-valid',
      title: 'Web App Manifest valido (manifest.json)',
      category: 'manifest',
      passed: hasValidManifest,
      detail: hasValidManifest
        ? `Configurato per "${parsedManifest?.name}" (${parsedManifest?.short_name})`
        : 'manifest.json assente o incompleto di name, short_name e start_url.',
      fixPrompt: 'Rigenera manifest.json completo e valido per PWA tablet'
    },
    {
      id: 'manifest-icons',
      title: 'Set Icone 192x192 & 512x512 Maskable',
      category: 'manifest',
      passed: hasIcons,
      detail: hasIcons
        ? `${parsedManifest?.icons.length} icone dichiarate nel manifest.`
        : 'Servono almeno due icone (192x192 e 512x512) per installazione iOS/Android.',
      fixPrompt: 'Aggiungi le icone 192x192 e 512x512 maskable in manifest.json'
    },
    {
      id: 'display-mode',
      title: 'Display Mode Standalone / Fullscreen per Tablet',
      category: 'responsive',
      passed: hasStandaloneDisplay,
      detail: hasStandaloneDisplay
        ? `Display impostato su "${parsedManifest?.display}".`
        : 'Imposta display su "standalone" o "fullscreen" per esperienza nativa su tablet.',
      fixPrompt: 'Imposta display standalone in manifest.json'
    },
    {
      id: 'sw-fetch',
      title: 'Service Worker con strategia di Caching Offline (sw.js)',
      category: 'service-worker',
      passed: hasServiceWorkerFetch,
      detail: hasServiceWorkerFetch
        ? 'Listener fetch attivo in sw.js con supporto cache offline.'
        : 'sw.js non intercetta gli eventi fetch per il funzionamento offline.',
      fixPrompt: 'Implementa un Service Worker completo con caching offline in sw.js'
    },
    {
      id: 'sw-register',
      title: 'Registrazione Service Worker in app.js / index.html',
      category: 'offline',
      passed: hasServiceWorkerRegistration,
      detail: hasServiceWorkerRegistration
        ? 'navigator.serviceWorker.register rilevato nel codice.'
        : 'Aggiungi navigator.serviceWorker.register("sw.js") in app.js.',
      fixPrompt: 'Registra il service worker sw.js dentro app.js'
    },
    {
      id: 'viewport-meta',
      title: 'Meta Viewport Touch-First & Theme Color',
      category: 'responsive',
      passed: hasViewportMeta && hasThemeColor,
      detail:
        hasViewportMeta && hasThemeColor
          ? 'Meta tag viewport e theme-color presenti in index.html.'
          : 'Mancano i meta tag viewport o theme-color in index.html.',
      fixPrompt: 'Aggiungi meta viewport e theme-color ottimizzati per iPad e Android in index.html'
    }
  ];

  const passedCount = items.filter((i) => i.passed).length;
  const score = Math.round((passedCount / items.length) * 100);

  return { score, items };
}

export function generateManifestJson(config: PwaManifestConfig): string {
  return JSON.stringify(
    {
      name: config.name,
      short_name: config.short_name,
      description: config.description,
      // '/index.html' was the old default: relative URLs also work when the PWA is published
      // in a sub-folder (e.g. GitHub Pages project sites)
      start_url: config.start_url === '/index.html' ? './index.html' : config.start_url,
      display: config.display,
      orientation: config.orientation,
      background_color: config.background_color,
      theme_color: config.theme_color,
      icons: [
        {
          src: './icon-192.png',
          sizes: '192x192',
          type: 'image/png',
          purpose: 'any maskable'
        },
        {
          src: './icon-512.png',
          sizes: '512x512',
          type: 'image/png',
          purpose: 'any maskable'
        }
      ]
    },
    null,
    2
  );
}

export function generateServiceWorkerJs(config: PwaManifestConfig): string {
  const cacheUpdate = `
  // Register the clone before the response can be consumed.
  event.waitUntil(
    network.then((res) => {
      const clone = res.clone();
      return caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
    }).catch(() => undefined)
  );`;

  return `// Auto-generated by CodeFID PWA Studio (${config.cacheStrategy})
// Cache Storage is shared by every PWA on the same domain (e.g. all the sites on
// user.github.io): the scope in the name keeps this app's caches apart from the others.
const CACHE_PREFIX = 'codefid-pwa|' + self.registration.scope + '|';
const CACHE_NAME = CACHE_PREFIX + '${config.short_name.toLowerCase().replace(/[^a-z0-9]/g, '-')}-cache-v1';
const fromCache = (request) =>
  caches.open(CACHE_NAME).then((cache) => cache.match(request));
const PRECACHE_URLS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './manifest.json'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME)
          .map((k) => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  ${
    config.cacheStrategy === 'CacheFirst'
      ? `event.respondWith(
    fromCache(event.request).then((cached) => cached || fetch(event.request))
  );`
      : config.cacheStrategy === 'NetworkFirst'
      ? `const network = fetch(event.request);
${cacheUpdate}
  event.respondWith(network.catch(() => fromCache(event.request)));`
      : `const cached = fromCache(event.request);
  const network = cached.then(() => fetch(event.request));
${cacheUpdate}
  event.respondWith(cached.then((hit) => hit || network.catch(() => hit)));`
  }
});
`;
}

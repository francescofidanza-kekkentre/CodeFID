# CodeFID

IDE touch-first installabile come PWA (iPadOS / tablet Android) per creare PWA
con agenti AI (Claude, Antigravity), GitHub e Firebase. Panoramica utente in `README.md`.

## Stack e comandi
- React 18 + TypeScript (strict) + Vite 6 + Tailwind 3. Unica dipendenza runtime: `lucide-react`.
- `npm install` — dipendenze (Node 22, come in CI).
- `npm run dev` — Vite su `0.0.0.0:5173` (raggiungibile dal tablet in LAN).
- `npm run bridge` — `server/bridge.mjs`, bridge HTTP locale su porta 8787
  (`CODEFID_BRIDGE_PORT`) verso le CLI `claude`, `agy`, `git`, `firebase`.
  `npm run bridge:https` lo pubblica in HTTPS con Tailscale Serve (serve dal sito pubblicato).
  Richiede il token mostrato all'avvio (`~/.codefid/bridge-token` o `CODEFID_BRIDGE_TOKEN`).
- `npm run build` — `tsc -b && vite build`. **Non ci sono test né linter**: la build
  è il controllo minimo obbligatorio dopo ogni modifica.
- Il push su `main` pubblica `dist/` su GitHub Pages (`.github/workflows/deploy.yml`).

## Struttura
- `src/App.tsx` — stato globale dell'IDE, layout e cablaggio dei pannelli.
- `src/components/` — pannelli e modali UI (editor touch, Agent Studio, anteprima PWA,
  terminale, drawer integrazioni, commit/clone GitHub, setup guidato).
- `src/services/agentEngine.ts` — logica degli agenti (Claude, Antigravity, swarm, tool-call).
- `src/services/githubService.ts`, `firebaseService.ts` — chiamate REST a GitHub e Firestore.
- `src/services/pwaPreview.ts` — anteprima live e audit PWA.
- `src/types/ide.ts` — tipi condivisi. `src/utils/` — helper file e syntax highlight.
- `public/` — manifest, service worker (`sw.js`) e icone della PWA CodeFID stessa.

## Convenzioni
- Interfaccia e testi in italiano; mantieni la UI usabile con il touch (target ampi, niente hover-only).
- Token e chiavi API (GitHub PAT, Anthropic, Gemini, Firebase) restano lato client
  dell'utente: non scriverli mai nel codice né nei commit.

# Orchestrazione multi-agente

Sei l'orchestratore. Pianifica, delega i compiti isolati, rivedi e integra.
Tieni per te architettura, decisioni e integrazione finale.

## Agenti disponibili
- **Codex** (OpenAI): compiti ben definiti e indipendenti (un componente, una funzione,
  un refactor locale) e seconde revisioni del codice.
- **agy** (Gemini): solo per leggere e riassumere molti file o documentazione lunga.
  Ha una quota settimanale limitata: usalo con parsimonia.

## Dipendenze nei worktree
- `node_modules` è in `.gitignore`, quindi non compare nei worktree. Se manca nella radice,
  esegui prima `npm install`; poi, dopo aver creato un worktree, collegalo con
  `ln -s ../../node_modules .worktrees/<agente>-<compito>/node_modules`.
- Nei worktree **non usare `npm run build`**: `tsc -b` scrive il suo stato incrementale in
  `node_modules/.tmp`, condiviso tra tutti i worktree tramite il link, e nella sandbox di Codex
  `node_modules` è in sola lettura. Verifica invece, dalla cartella del worktree, con:
  ```
  node_modules/.bin/tsc -p tsconfig.app.json --noEmit
  node_modules/.bin/vite build --configLoader runner
  ```
  La build finisce nella `dist/` del worktree (ignorata da git). Di' a Codex di usare questi comandi.
- `npm run build` resta il controllo finale nella radice del progetto, dopo il merge in main.

## Come delegare
1. Crea un worktree dentro il progetto:
   `git worktree add .worktrees/<agente>-<compito> -b <agente>/<compito>`
   e collega `node_modules` (vedi sopra).
2. Lancia l'agente in quella cartella:
   - Codex: `cd .worktrees/<agente>-<compito> && timeout 20m codex exec --sandbox workspace-write "<istruzioni>" </dev/null > ../<agente>-<compito>.log 2>&1`
     - `</dev/null` serve: senza, `codex exec` resta in attesa su stdin e si blocca senza fare nulla.
     - Lancialo in background: può durare più dei 10 minuti massimi di un comando.
     - Se esce con codice 124, `timeout` l'ha fermato dopo 20 minuti. Controlla il log
       (`.worktrees/<agente>-<compito>.log`) e il diff nel worktree, poi segnalamelo.
     - Cancella il log dopo il merge, insieme al worktree.
   - Gemini: `cd .worktrees/<agente>-<compito> && agy -p "<domanda>"`
3. Istruzioni sempre precise: file coinvolti, cosa fare, criterio di completamento.
4. Codex non fa commit: digli di lasciare le modifiche nel worktree senza committare.
5. Rivedi le modifiche (`git -C .worktrees/<cartella> diff`) e lancia i due comandi di verifica
   (vedi sopra). Non fidarti senza controllare.
6. Se la revisione è ok, fai tu il commit nel branch dell'agente, poi il merge in main
   e `npm run build` nella radice.
7. Dopo il merge: `git worktree remove .worktrees/<cartella>` e `git branch -d <branch>`.

## Regole
- Lancia più agenti in parallelo solo se lavorano su file diversi.
  `App.tsx` e `agentEngine.ts` sono grandi e centrali: mai a due agenti insieme.
- Se un agente fallisce o esaurisce la quota, fai tu il compito e segnalamelo.
- Alla fine riassumi: chi ha fatto cosa, cosa hai integrato, cosa resta da verificare.

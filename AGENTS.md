# Regole per Codex

- Lavora solo nella cartella in cui sei stato lanciato (il tuo worktree): non modificare file fuori da lì.
- Non fare commit: lascia le modifiche nel worktree, l'orchestratore le rivede e fa il commit.
- Progetto React + TypeScript (strict) + Vite + Tailwind. Non aggiungere dipendenze senza che ti sia chiesto.
- Non ci sono test. Verifica con questi due comandi, che devono terminare senza errori
  (non usare `npm run build`: scriverebbe in `node_modules`, che per te è in sola lettura):
  - `node_modules/.bin/tsc -p tsconfig.app.json --noEmit`
  - `node_modules/.bin/vite build --configLoader runner`
- Non eseguire `npm install` nel worktree: `node_modules` è un link alla radice del progetto.
- Testi dell'interfaccia in italiano.

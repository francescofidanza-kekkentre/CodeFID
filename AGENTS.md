# Regole per Codex

- Lavora solo nella cartella in cui sei stato lanciato (il tuo worktree): non modificare file fuori da lì.
- Non fare commit: lascia le modifiche nel worktree, l'orchestratore le rivede e fa il commit.
- Progetto React + TypeScript (strict) + Vite + Tailwind. Non aggiungere dipendenze senza che ti sia chiesto.
- Non ci sono test: verifica con `npm run build`, che deve terminare senza errori.
- Non eseguire `npm install` nel worktree: `node_modules` è un link alla radice del progetto.
- Testi dell'interfaccia in italiano.

import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

// Purge the caches left by old CodeFID versions so the UI is always loaded live from GitHub
// Pages. Cache Storage is shared by every PWA on the same domain: delete only our own names
// (keep in sync with public/sw.js).
if ('caches' in window) {
  Promise.all(
    ['codefid-tablet-ide-v1', 'visualfidcodingapp-v2'].map((key) => caches.delete(key))
  ).catch(() => {});
}

// Register no-cache Service Worker without HTTP cache for sw.js itself
// and automatically reload once when a new Service Worker takes control.
if ('serviceWorker' in navigator) {
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) return;
    reloading = true;
    window.location.reload();
  });

  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('./sw.js', { updateViaCache: 'none' })
      .then((registration) => registration.update())
      .catch(() => {});
  });
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

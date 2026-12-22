import { type PrecacheEntry, Serwist } from 'serwist';

declare const self: ServiceWorkerGlobalScope & {
  __SW_MANIFEST: PrecacheEntry[];
};

const worker = new Serwist({
  precacheEntries: self.__SW_MANIFEST,
  skipWaiting: true,
  clientsClaim: true,
  precacheOptions: { directoryIndex: 'index.html' },
});

worker.addEventListeners();

// 새 파일을 모두 저장하면 열린 화면에 알린다
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const clients = await self.clients.matchAll({
        includeUncontrolled: true,
        type: 'window',
      });

      for (const client of clients) {
        if (client.url.startsWith(self.registration.scope)) {
          client.postMessage('cached');
        }
      }
    })(),
  );
});

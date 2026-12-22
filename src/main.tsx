import { createRoot } from 'react-dom/client';

import { Annotator } from '~/app/annotator';

import '~/styles/globals.css';

const root = document.querySelector('#root');

if (root) {
  createRoot(root).render(<Annotator />);
}

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker
    .register(new URL('sw.js', document.baseURI))
    .catch((error: unknown) => console.warn('오프라인 준비 실패', error));
}

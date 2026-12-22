import { createRoot } from 'react-dom/client';

import { App } from '~/app/app';

import '~/styles/globals.css';

const root = document.querySelector('#root');

if (root) {
  createRoot(root).render(<App />);
}

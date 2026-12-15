import { createRoot } from 'react-dom/client';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { App } from './App';
import { VendorPage } from './VendorPage';
import { tokenFromPath } from '@pressloop/core';
import './pwa';
import './styles.css';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
// A vendor opens /v/<token>: no login and no tenant data, just the confirm page.
const vendorToken = tokenFromPath(location.pathname);
createRoot(document.getElementById('root')!).render(vendorToken ? <VendorPage token={vendorToken} /> : <App />);

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch((e: unknown) => console.warn('Service worker not registered', e));
  });
}

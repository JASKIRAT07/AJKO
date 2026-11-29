import React from 'react';
import ReactDOM from 'react-dom/client';
import './styles/theme.css';
import App from './App';
import { registerServiceWorker } from './serviceWorkerRegistration';

// Benign AbortErrors: the Firebase SDK aborts its own in-flight fetches when a
// Firestore listener / callable is torn down on navigation or unmount. These
// reject with an AbortError that is NOT a real failure. With no handler they
// surface as uncaught rejections (error overlay / console). Swallow ONLY these
// — every other error passes through untouched.
const isAbortError = (x) => !!x && (
  x.name === 'AbortError'
  || x.code === 20
  || (typeof x.message === 'string' && x.message.includes('signal is aborted'))
);
window.addEventListener('unhandledrejection', (e) => {
  if (isAbortError(e.reason)) e.preventDefault();
});
window.addEventListener('error', (e) => {
  if (isAbortError(e.error)) e.preventDefault();
});

const root = ReactDOM.createRoot(document.getElementById('root'));
root.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

registerServiceWorker();

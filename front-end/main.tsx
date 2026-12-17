// Điểm vào của Vite: mount component App từ index.tsx
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './index.tsx';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

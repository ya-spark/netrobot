import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Gate } from './SignIn.js';
import './style.css';

const root = document.getElementById('root');
if (!root) throw new Error('The page has no #root element.');

createRoot(root).render(
  <StrictMode>
    <Gate />
  </StrictMode>,
);

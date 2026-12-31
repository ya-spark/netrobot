import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { comeBack } from './NewAgent.js';
import { askUnderBase } from './base.js';
import { Gate } from './SignIn.js';
import './style.css';

askUnderBase();

const root = document.getElementById('root');
if (!root) throw new Error('The page has no #root element.');

// Before anything is drawn, as it changes the address.
comeBack();
createRoot(root).render(
  <StrictMode>
    <Gate />
  </StrictMode>,
);

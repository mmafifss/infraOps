import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';

export function App() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-950 text-slate-100">
      <h1 className="text-xl font-semibold">InfraOps Hub</h1>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

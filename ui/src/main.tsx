import './bridge'; // window.krea sobre el núcleo en Rust (Tauri)
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { UiProvider } from './components/Overlays';
import { CrashBoundary, StartupErrorScreen } from './components/Resilience';
import { setMediaBase } from './lib/format';
import './lib/media-source'; // registra la prueba de saltos que usa la autoprueba del .exe
import './styles/app.css';
import { v2 } from './lib/v2';

const root = createRoot(document.getElementById('root')!);

async function start() {
  if (!window.krea) {
    // Si el puente seguro no cargó, no se muestran datos falsos: se explica el problema.
    root.render(
      <div className="startup-error">
        <div className="se-card">
          <h1>Krea no pudo iniciar su puente interno</h1>
          <p className="se-msg">Falta un archivo de la aplicación. Vuelve a instalar Krea.</p>
        </div>
      </div>,
    );
    return;
  }
  const startupError = await window.krea.app.startupError().catch(() => null);
  setMediaBase(await window.krea.app.mediaBase?.().catch(() => null) ?? null);
  if (startupError) {
    root.render(<StartupErrorScreen error={startupError} />);
    return;
  }
  root.render(
    <StrictMode>
      <CrashBoundary>
        <UiProvider>
          <App />
        </UiProvider>
      </CrashBoundary>
    </StrictMode>,
  );
  // La ventana se muestra cuando ya hay algo pintado (sin destello blanco).
  requestAnimationFrame(() => void v2.ready().catch(() => undefined));
}
void start();

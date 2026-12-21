// Errores mostrados DENTRO de la app: pantalla de arranque fallido y protección ante fallos de la interfaz.
import { Component, type ReactNode } from 'react';
import { Monogram } from './Brand';

const api = window.krea;

export function StartupErrorScreen({ error }: { error: { title: string; message: string; detail: string; dataDir: string } }) {
  return (
    <div className="startup-error">
      <div className="se-card">
        <Monogram size={56} />
        <h1>{error.title}</h1>
        <p className="se-msg">{error.message}</p>
        <p className="small muted">
          Tus archivos multimedia no se han tocado. Los datos de Krea están en:
          <br />
          <span className="mono">{error.dataDir}</span>
        </p>
        <div className="row-btns">
          <button className="btn primary" onClick={() => api.app.relaunch()}>Reintentar</button>
          <button className="btn" onClick={() => api.app.openDataFolder()}>Abrir carpeta de datos</button>
        </div>
        <details>
          <summary className="small muted">Detalle técnico (para soporte)</summary>
          <pre className="mono small">{error.detail}</pre>
        </details>
        <p className="tiny muted">
          Si el problema continúa: cierra todas las ventanas de Krea, haz una copia de la carpeta de datos y vuelve a abrir Krea.
          Si reinstalaste la app, tus datos siguen en esa carpeta.
        </p>
      </div>
    </div>
  );
}

/** Si un componente de la interfaz falla, se muestra un aviso en lugar de una ventana en blanco. */
export class CrashBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error) {
    console.error(error);
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="startup-error crash-screen">
        <div className="se-card">
          <Monogram size={48} />
          <h1>Algo falló en la pantalla</h1>
          <p className="se-msg">La interfaz encontró un error inesperado. Tu biblioteca y tus archivos están a salvo.</p>
          <div className="row-btns">
            <button className="btn primary" onClick={() => location.reload()}>Recargar Krea</button>
            <button className="btn" onClick={() => this.setState({ error: null })}>Intentar continuar</button>
          </div>
          <details>
            <summary className="small muted">Detalle técnico</summary>
            <pre className="mono small">{String(this.state.error.stack ?? this.state.error.message)}</pre>
          </details>
        </div>
      </div>
    );
  }
}

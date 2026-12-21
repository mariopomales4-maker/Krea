// Primer arranque de Krea 2: elegir (o crear) la carpeta real de la biblioteca y traer lo de Krea 1.x.
import { useEffect, useState } from 'react';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { Modal, useUi } from './Overlays';
import { Monogram } from './Brand';
import { LegacyPanel } from './Krea2Settings';
import { v2, type RootDto } from '../lib/v2';
import { errorMessage } from '../lib/format';

export function SetupDialog({ onClose }: { onClose: () => void }) {
  const ui = useUi();
  const [roots, setRoots] = useState<RootDto[]>([]);
  const [busy, setBusy] = useState(false);
  const reload = () => v2.roots().then(setRoots).catch(() => undefined);
  useEffect(() => {
    reload();
  }, []);

  const create = async () => {
    const parent = await openDialog({ directory: true, title: '¿Dónde creo la carpeta «Krea»? (por ejemplo, Documentos)' });
    if (typeof parent !== 'string') return;
    setBusy(true);
    try {
      await v2.createLibrary(parent, 'Krea', true);
      ui.toast('ok', 'Biblioteca creada', { detail: `${parent}\\Krea con Green Screen, Efectos de sonido, Música, Modelos 3D…` });
      await reload();
    } catch (e) {
      ui.toast('error', 'No se pudo crear la biblioteca', { detail: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };
  const useExisting = async () => {
    const dir = await openDialog({ directory: true, title: 'Elige la carpeta donde tienes tus recursos' });
    if (typeof dir !== 'string') return;
    setBusy(true);
    try {
      await v2.addRoot(dir);
      await reload();
    } catch (e) {
      ui.toast('error', 'No se pudo usar esa carpeta', { detail: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Bienvenido a Krea 2"
      onClose={onClose}
      wide
      footer={<button className="btn primary" disabled={!roots.length} onClick={onClose}>{roots.length ? 'Empezar' : 'Elige una carpeta para empezar'}</button>}
    >
      <div className="welcome-head">
        <Monogram size={52} />
        <div>
          <strong>Tu biblioteca ahora son carpetas reales de Windows</strong>
          <div className="small muted">Lo que muevas en Krea se mueve en el Explorador, y al revés. Sin Internet, sin cuenta.</div>
        </div>
      </div>
      {roots.length === 0 ? (
        <div className="setup-grid">
          <button className="setup-option" disabled={busy} onClick={create}>
            <b>Crear una biblioteca nueva (recomendado)</b>
            <span className="small muted">Krea crea la carpeta «Krea» con Green Screen, Efectos de sonido, Música, Imágenes y PNG, Modelos 3D… Puedes renombrarlas cuando quieras.</span>
          </button>
          <button className="setup-option" disabled={busy} onClick={useExisting}>
            <b>Usar una carpeta que ya tengo</b>
            <span className="small muted">Krea muestra tus subcarpetas tal cual. No copia ni mueve nada al elegirla. Solo vigila esa carpeta, nunca todo el disco.</span>
          </button>
        </div>
      ) : (
        <div className="v2-list">
          {roots.map((r) => (
            <div key={r.id} className="v2-item">
              <span className="grow" title={r.path}>✔ {r.path}</span>
              <span className="muted small">{r.files} recurso(s)</span>
            </div>
          ))}
        </div>
      )}
      <LegacyPanel compact roots={roots} />
    </Modal>
  );
}

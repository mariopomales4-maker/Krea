// Bienvenida guiada (solo la primera vez): qué necesita Krea y cómo se usa.
import { useEffect, useState } from 'react';
import type { AppInfo } from '../../shared/types';
import { useApp } from '../App';
import { Modal } from './Overlays';
import { Monogram } from './Brand';

const api = window.krea;

export function WelcomeDialog({ onClose }: { onClose: () => void }) {
  const { actions } = useApp();
  const [info, setInfo] = useState<AppInfo | null>(null);
  useEffect(() => {
    api.app.info().then(setInfo).catch(() => undefined);
  }, []);
  const done = () => {
    actions.updateSettings({ welcomeSeen: true });
    onClose();
  };
  return (
    <Modal
      title="Bienvenido a Krea"
      onClose={done}
      footer={
        <>
          <button className="btn ghost" onClick={done}>Cerrar</button>
          <button className="btn primary" onClick={() => { done(); actions.pickImport('folders'); }}>Importar mi primera carpeta</button>
        </>
      }
    >
      <div className="welcome-head">
        <Monogram size={52} />
        <div>
          <strong>Tu biblioteca de recursos de edición</strong>
          <div className="small muted">Todo funciona en este equipo.</div>
        </div>
      </div>
      <ul className="welcome-list">
        <li><b>Sin Internet, sin cuenta y sin claves de API.</b> Krea no necesita conectarse a nada.</li>
        <li><b>Sin permisos de administrador.</b> Tus datos se guardan en tu usuario de Windows.</li>
        <li>
          <b>Todo incluido.</b> FFmpeg (análisis de vídeo y audio) viene dentro de Krea:{' '}
          {info ? (info.ffmpeg.ok && info.ffprobe.ok ? <span className="ok-text">funcionando ✔</span> : <span className="err-text">no disponible ✖ (revisa Ajustes › Caché y FFmpeg)</span>) : 'comprobando…'}
        </li>
      </ul>
      <ol className="welcome-steps">
        <li><b>Importa</b> arrastrando archivos o carpetas a esta ventana, o con el botón «Importar».</li>
        <li><b>Busca y previsualiza</b>: vídeos, audios, imágenes, modelos 3D y materiales.</li>
        <li><b>Arrastra</b> cualquier recurso a Premiere, Blender, el Explorador u otra app. Se entrega el archivo original.</li>
      </ol>
      {info && <p className="tiny muted">Tus datos: <span className="mono">{info.userData}</span></p>}
    </Modal>
  );
}

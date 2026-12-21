// Organizar por ambiente: diálogo para las canciones ya importadas, progreso y cola de análisis.
import { useEffect, useState } from 'react';
import type { OrganizeProgress } from '../../shared/types';
import { useApp } from '../App';
import { Modal } from './Overlays';
import { IconAudio, IconX } from './Icons';

const api = window.krea;

export function OrganizeMusicDialog({ onClose }: { onClose: () => void }) {
  const { actions, state } = useApp();
  const [includeOther, setIncludeOther] = useState(false);
  const [music, setMusic] = useState(true);
  const [sfx, setSfx] = useState(true);
  const [reanalyze, setReanalyze] = useState(true);
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    const scope = music && sfx ? 'both' : sfx ? 'sfx' : 'music';
    const id = await actions.run(() => api.music.organize({ includeOtherCategories: includeOther && music, scope, reanalyze }));
    setBusy(false);
    if (id) onClose();
  };
  return (
    <Modal
      title="Organizar música y efectos"
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>Cancelar</button>
          <button className="btn primary" disabled={busy || (!music && !sfx)} onClick={start}>Organizar</button>
        </>
      }
    >
      <label className="check">
        <input type="checkbox" checked={music} onChange={(e) => setMusic(e.target.checked)} />
        <span><b>Música</b> por ambiente: Alegre, Eufórica, Divertida, Triste, Melancólica, Nostálgica, Relajante, Tranquila, Romántica, Esperanzadora, Inspiradora, Épica, Heroica, Dramática, Energética, Agresiva, Misteriosa, Suspenso, Tensión, Terror y Oscura</span>
      </label>
      <label className="check">
        <input type="checkbox" checked={sfx} onChange={(e) => setSfx(e.target.checked)} />
        <span><b>Efectos de sonido</b> por tipo: Impactos, Explosiones, Transiciones y whooshes, Interfaz y clics, Notificaciones, Pasos, Naturaleza, Animales, Ambiente, Máquinas, Vehículos, Voces y Sonidos de caricatura (las emociones van como etiquetas)</span>
      </label>
      <p className="small">Si algo no está claro, va a <b>Sin clasificar</b>: Krea no inventa.</p>
      <ul className="welcome-list small">
        <li>Es organización <b>interna de Krea</b>: tus archivos no se mueven, no se renombran y no se borran.</li>
        <li>Se reutilizan las subcarpetas que ya tengas (por ejemplo «epica» o «Chill»).</li>
        <li>Lo que hayas movido o corregido a mano <b>no se toca</b>, ni tus subcarpetas propias, ni las etiquetas automáticas que hayas quitado.</li>
        <li>Se analiza en segundo plano; puedes seguir usando Krea y cancelar cuando quieras.</li>
      </ul>
      <label className="check">
        <input type="checkbox" checked={reanalyze} onChange={(e) => setReanalyze(e.target.checked)} />
        Volver a analizar también lo ya clasificado (recomendado tras actualizar: ahora hay más ambientes y tipos)
      </label>
      <label className="check">
        <input type="checkbox" checked={includeOther} disabled={!music} onChange={(e) => setIncludeOther(e.target.checked)} />
        Incluir también canciones de más de 1 minuto que estén en otras categorías (por ejemplo «Efectos de sonido»)
      </label>
      <p className="tiny muted">
        El ambiente se estima a partir del sonido (volumen, ritmo, tonalidad mayor/menor, brillo, graves). Es una aproximación: revisa y corrige
        con el selector «Ambiente» de cada canción; Krea recordará tu corrección.
        {state.settings?.autoOrganizeMusic === false && ' La organización automática al importar está desactivada en Ajustes.'}
      </p>
    </Modal>
  );
}

export function OrganizeProgressPanel({ progress: p, onDismiss }: { progress: OrganizeProgress; onDismiss: () => void }) {
  const running = p.phase === 'running';
  const pct = p.total ? Math.round((p.processed / p.total) * 100) : 0;
  useEffect(() => {
    if (p.phase === 'done') {
      const t = setTimeout(onDismiss, 15000);
      return () => clearTimeout(t);
    }
  }, [p.phase]); // eslint-disable-line react-hooks/exhaustive-deps
  const moods = Object.entries(p.byMood).sort((a, b) => b[1] - a[1]);
  return (
    <div className={`import-panel organize-panel ${p.phase}`}>
      <div className="ip-head">
        <strong>
          {running && `Organizando · ${p.processed} de ${p.total}`}
          {p.phase === 'done' && (p.total ? 'Organización terminada' : 'No había nada que organizar')}
          {p.phase === 'cancelled' && 'Organización cancelada'}
          {p.phase === 'error' && 'La organización falló'}
        </strong>
        {running ? (
          <button className="btn small ghost" onClick={() => api.music.cancelOrganize(p.jobId)}>Cancelar</button>
        ) : (
          <button className="icon-btn" onClick={onDismiss}><IconX size={14} /></button>
        )}
      </div>
      {running && <div className="progress"><span style={{ width: `${Math.max(3, pct)}%` }} /></div>}
      {p.current && <div className="ip-current tiny muted" title={p.current}>Analizando: {p.current}</div>}
      <div className="ip-stats small">
        <span className="ok">{p.moved} movidas</span>
        {p.unchanged > 0 && <span className="muted">{p.unchanged} ya estaban bien</span>}
        {p.skippedManual > 0 && <span className="muted">{p.skippedManual} corregidas a mano (respetadas)</span>}
      </div>
      {moods.length > 0 && <div className="tiny muted">{moods.map(([m, n]) => `${m}: ${n}`).join(' · ')}</div>}
      {p.message && <div className="tiny muted">{p.message}</div>}
      {!running && <div className="tiny muted">Tus archivos no se han movido: solo cambió la organización dentro de Krea.</div>}
    </div>
  );
}

/** Indicador discreto mientras hay canciones esperando análisis (tras importar). */
export function MusicQueueChip({ pending }: { pending: number }) {
  if (pending <= 0) return null;
  return (
    <span className="queue-chip" title="Krea está analizando canciones en segundo plano para clasificarlas por ambiente">
      <IconAudio size={13} /> Analizando {pending} {pending === 1 ? 'canción' : 'canciones'}…
    </span>
  );
}

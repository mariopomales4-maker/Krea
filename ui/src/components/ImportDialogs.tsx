import { useEffect, useMemo, useState } from 'react';
import type { ImportItemStatus, ImportProgress } from '../../shared/types';
import { useApp } from '../App';
import { Modal } from './Overlays';
import { errorMessage } from '../lib/format';
import { folderOptions, pathLabel } from '../lib/folders';
import { IconAlert, IconCheck, IconX } from './Icons';

const api = window.krea;

export function ImportDialog({ paths, onClose }: { paths: string[]; onClose: () => void }) {
  const { state, actions } = useApp();
  const s = state.settings;
  const [mode, setMode] = useState(s?.importMode ?? 'reference');
  const [skipDup, setSkipDup] = useState(s?.skipDuplicates ?? false);
  // Si estás dentro de una carpeta, se propone importar ahí.
  const [category, setCategory] = useState<string>(typeof state.nav.categoryId === 'number' ? String(state.nav.categoryId) : 'auto');
  const [preserve, setPreserve] = useState(true);
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);

  const canPreserve = category !== 'auto' && category !== 'none';
  const start = async () => {
    setBusy(true);
    try {
      if (remember) await actions.updateSettings({ importMode: mode, skipDuplicates: skipDup });
      await api.importer.start({
        paths,
        mode,
        skipDuplicates: skipDup,
        ...(category === 'auto' ? {} : { categoryId: category === 'none' ? null : Number(category) }),
        ...(canPreserve && preserve ? { preserveStructure: true } : {}),
      });
      onClose();
    } catch (err) {
      actions.run(async () => { throw new Error(errorMessage(err)); });
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Importar recursos"
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>Cancelar</button>
          <button className="btn primary" onClick={start} disabled={busy}>Importar</button>
        </>
      }
    >
      <div className="import-paths">
        <div className="muted small">{paths.length} elemento(s) seleccionados. Las carpetas se recorren con todas sus subcarpetas.</div>
        <ul>
          {paths.slice(0, 6).map((p) => <li key={p} title={p}>{p}</li>)}
          {paths.length > 6 && <li className="muted">… y {paths.length - 6} más</li>}
        </ul>
      </div>
      <div className="radio-cards">
        <label className={`radio-card ${mode === 'reference' ? 'on' : ''}`}>
          <input type="radio" checked={mode === 'reference'} onChange={() => setMode('reference')} />
          <div>
            <strong>Referenciar originales</strong>
            <p className="small muted">No se copia nada. Krea recuerda dónde está cada archivo. Si lo mueves, podrás relocalizarlo.</p>
          </div>
        </label>
        <label className={`radio-card ${mode === 'copy' ? 'on' : ''}`}>
          <input type="radio" checked={mode === 'copy'} onChange={() => setMode('copy')} />
          <div>
            <strong>Copiar a la carpeta administrada</strong>
            <p className="small muted">Se hace una copia exacta (sin recomprimir) en <span className="mono">{s?.managedDir}</span>. Los originales no se tocan.</p>
          </div>
        </label>
      </div>
      <label className="field">
        <span>Carpeta de destino en Krea</span>
        <select value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="auto">Automática (según carpeta y nombre)</option>
          <option value="none">Sin categoría</option>
          {folderOptions(state.categories).map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select>
      </label>
      <label className={`check ${canPreserve ? '' : 'disabled'}`}>
        <input type="checkbox" checked={canPreserve && preserve} disabled={!canPreserve} onChange={(e) => setPreserve(e.target.checked)} />
        {canPreserve
          ? <>Conservar la estructura de carpetas: se crearán las mismas subcarpetas dentro de «{pathLabel(state.categories, Number(category))}»</>
          : 'Conservar la estructura de carpetas (elige primero una carpeta de destino)'}
      </label>
      {state.settings?.autoOrganizeMusic && (
        <p className="tiny muted">Las canciones se colocarán en subcarpetas de Música según su ambiente cuando termine su análisis (se puede desactivar en Ajustes › Biblioteca).</p>
      )}
      <label className="check">
        <input type="checkbox" checked={skipDup} onChange={(e) => setSkipDup(e.target.checked)} />
        Omitir archivos cuyo contenido ya está en la biblioteca (nunca se borra nada)
      </label>
      <label className="check">
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
        Recordar estas opciones
      </label>
    </Modal>
  );
}

const STATUS_LABEL: Record<ImportItemStatus, string> = {
  imported: 'Importado',
  duplicate: 'Importado · posible duplicado',
  'skipped-duplicate': 'Omitido (duplicado)',
  already: 'Ya estaba',
  ignored: 'Ignorado',
  error: 'Error',
};

export function ImportProgressPanel({ progress: p, onDismiss }: { progress: ImportProgress; onDismiss: () => void }) {
  const [details, setDetails] = useState(false);
  const [filter, setFilter] = useState<'problems' | 'all'>('problems');
  const running = p.phase === 'scanning' || p.phase === 'importing';
  const pct = p.total ? Math.round((p.processed / p.total) * 100) : 0;
  useEffect(() => {
    if (p.phase === 'done' && p.errors === 0 && p.duplicates === 0) {
      const t = setTimeout(onDismiss, 6000);
      return () => clearTimeout(t);
    }
  }, [p.phase]); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = useMemo(
    () => (filter === 'all' ? p.results : p.results.filter((r) => r.status === 'error' || r.status === 'duplicate' || r.status === 'skipped-duplicate')),
    [p.results, filter],
  );
  return (
    <>
      <div className={`import-panel ${p.phase}`}>
        <div className="ip-head">
          <strong>
            {p.phase === 'scanning' && 'Buscando archivos…'}
            {p.phase === 'importing' && `Importando ${p.processed} de ${p.total}`}
            {p.phase === 'done' && 'Importación terminada'}
            {p.phase === 'cancelled' && 'Importación cancelada'}
            {p.phase === 'error' && 'La importación falló'}
          </strong>
          {running ? (
            <button className="btn small ghost" onClick={() => api.importer.cancel(p.jobId)}>Cancelar</button>
          ) : (
            <button className="icon-btn" onClick={onDismiss}><IconX size={14} /></button>
          )}
        </div>
        {running && <div className="progress"><span style={{ width: `${p.phase === 'scanning' ? 8 : pct}%` }} className={p.phase === 'scanning' ? 'indet' : ''} /></div>}
        {p.currentPath && <div className="ip-current tiny muted" title={p.currentPath}>{p.currentPath}</div>}
        <div className="ip-stats small">
          <span className="ok"><IconCheck size={12} /> {p.imported} importados</span>
          {p.duplicates > 0 && <span className="dup">{p.duplicates} duplicados</span>}
          {p.skipped > 0 && <span className="muted">{p.skipped} omitidos</span>}
          {p.errors > 0 && <span className="err"><IconAlert size={12} /> {p.errors} errores</span>}
        </div>
        {p.message && <div className="tiny muted">{p.message}</div>}
        {!running && p.results.length > 0 && (
          <button className="link small" onClick={() => setDetails(true)}>Ver resultados de cada archivo</button>
        )}
        {!running && <div className="tiny muted">Las miniaturas y metadatos se siguen generando en segundo plano.</div>}
      </div>
      {details && (
        <Modal title="Resultados de la importación" wide onClose={() => setDetails(false)}>
          <div className="seg small">
            <button className={filter === 'problems' ? 'on' : ''} onClick={() => setFilter('problems')}>Errores y duplicados</button>
            <button className={filter === 'all' ? 'on' : ''} onClick={() => setFilter('all')}>Todos ({p.results.length})</button>
          </div>
          <div className="results-table">
            {rows.length === 0 && <p className="muted">Nada que mostrar.</p>}
            {rows.slice(0, 2000).map((r, i) => (
              <div key={i} className={`rt-row st-${r.status}`}>
                <span className="rt-status">{STATUS_LABEL[r.status]}</span>
                <span className="rt-path" title={r.path}>{r.path}</span>
                <span className="rt-msg">{r.message}</span>
              </div>
            ))}
          </div>
        </Modal>
      )}
    </>
  );
}

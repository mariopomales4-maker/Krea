import { useEffect, useMemo, useState } from 'react';
import type { ImportItemStatus, ImportProgress } from '../../shared/types';
import { useApp } from '../App';
import { Modal } from './Overlays';
import { errorMessage } from '../lib/format';
import { folderOptions } from '../lib/folders';
import { v2, type InspectItem } from '../lib/v2';
import { IconAlert, IconCheck, IconX } from './Icons';

const api = window.krea;

/**
 * Importar en Krea 2:
 *  · CARPETAS → se añaden tal cual: se quedan donde están en tu PC y aparecen en la barra lateral.
 *    Lo que muevas en Krea se mueve en el Explorador. (Opcional: copiarlas a una carpeta de Krea.)
 *  · ARCHIVOS SUELTOS → se copian (o se mueven, si lo eliges) a la carpeta de Krea que elijas.
 * Nunca se mueve nada de sitio sin que lo elijas expresamente.
 */
export function ImportDialog({ paths, onClose }: { paths: string[]; onClose: () => void }) {
  const { state, actions } = useApp();
  const s = state.settings;
  const [items, setItems] = useState<InspectItem[] | null>(null);
  const [hasCreated, setHasCreated] = useState(false);
  const [folderMode, setFolderMode] = useState<'link' | 'copy'>(s?.importMode === 'copy' ? 'copy' : 'link');
  const [fileMode, setFileMode] = useState<'copy' | 'move'>('copy');
  const [skipDup, setSkipDup] = useState(s?.skipDuplicates ?? false);
  const [category, setCategory] = useState<string>('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    v2.inspect(paths).then(setItems).catch((err) => {
      actions.run(async () => { throw new Error(errorMessage(err)); });
      onClose();
    });
    v2.roots().then((r) => setHasCreated(r.some((x) => x.created))).catch(() => undefined);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const folders = (items ?? []).filter((i) => i.isDir && i.status === 'new');
  const files = (items ?? []).filter((i) => !i.isDir && i.status === 'new');
  const already = (items ?? []).filter((i) => i.status === 'inside');
  const options = folderOptions(state.categories);
  const needsDest = files.length > 0 || (folders.length > 0 && folderMode === 'copy');
  // Destino por defecto: la carpeta abierta; si no, la automática (solo con biblioteca de Krea) o la primera.
  useEffect(() => {
    if (category) return;
    if (typeof state.nav.categoryId === 'number') setCategory(String(state.nav.categoryId));
    else if (hasCreated) setCategory('auto');
    else if (options[0]) setCategory(String(options[0].id));
  }, [hasCreated, options.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const destOk = !needsDest || (category !== '' && (category !== 'auto' || hasCreated));
  const nothing = items !== null && !folders.length && !files.length;

  const start = async () => {
    setBusy(true);
    try {
      let linked: InspectItem[] = [];
      if (folders.length && folderMode === 'link') {
        for (const f of folders) {
          try {
            await v2.addRoot(f.path);
            linked = [...linked, f];
          } catch (err) {
            actions.run(async () => { throw new Error(`«${f.name}»: ${errorMessage(err)}`); });
          }
        }
      }
      const dest = category === 'auto' || category === '' ? {} : { categoryId: Number(category) };
      const copyFolders = folderMode === 'copy' ? folders.map((f) => f.path) : [];
      const byMode: Record<'copy' | 'move', string[]> = { copy: [...copyFolders], move: [] };
      byMode[fileMode].push(...files.map((f) => f.path));
      for (const mode of ['copy', 'move'] as const) {
        if (!byMode[mode].length) continue;
        await api.importer.start({ paths: byMode[mode], mode, skipDuplicates: skipDup, ...dest, ...(dest.categoryId !== undefined ? { preserveStructure: true } : {}) });
      }
      if (linked.length) {
        actions.run(async () => undefined, linked.length === 1 ? `«${linked[0].name}» ya está en Krea` : `${linked.length} carpetas añadidas a Krea`);
        // Abrir la carpeta recién añadida.
        const cats = await api.categories.list().catch(() => []);
        const first = cats.find((c) => c.isRoot && c.path === linked[0].path) ?? cats.find((c) => c.path === linked[0].path);
        if (first) actions.setNav({ view: 'all', categoryId: first.id });
      }
      onClose();
    } catch (err) {
      actions.run(async () => { throw new Error(errorMessage(err)); });
      setBusy(false);
    }
  };

  const list = (xs: InspectItem[]) => (
    <ul>
      {xs.slice(0, 5).map((x) => <li key={x.path} title={x.path}>{x.path}</li>)}
      {xs.length > 5 && <li className="muted">… y {xs.length - 5} más</li>}
    </ul>
  );

  return (
    <Modal
      title="Importar a Krea"
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>{nothing ? 'Cerrar' : 'Cancelar'}</button>
          {!nothing && (
            <button className="btn primary" onClick={start} disabled={busy || items === null || !destOk}>
              {folders.length && folderMode === 'link' && !files.length ? 'Añadir a Krea' : 'Importar'}
            </button>
          )}
        </>
      }
    >
      {items === null && <div className="muted small">Revisando lo que soltaste…</div>}

      {folders.length > 0 && (
        <div className="import-paths">
          <strong>{folders.length === 1 ? 'Carpeta' : `${folders.length} carpetas`}</strong>
          {list(folders)}
          <div className="radio-cards">
            <label className={`radio-card ${folderMode === 'link' ? 'on' : ''}`}>
              <input type="radio" checked={folderMode === 'link'} onChange={() => setFolderMode('link')} />
              <div>
                <strong>Añadir tal cual (recomendado)</strong>
                <p className="small muted">
                  No se copia ni se mueve nada: la carpeta se queda donde está y aparece en la barra lateral con sus subcarpetas.
                  Lo que muevas en Krea se mueve en el Explorador, y al revés.
                </p>
              </div>
            </label>
            <label className={`radio-card ${folderMode === 'copy' ? 'on' : ''}`}>
              <input type="radio" checked={folderMode === 'copy'} onChange={() => setFolderMode('copy')} />
              <div>
                <strong>Copiar dentro de una carpeta de Krea</strong>
                <p className="small muted">Se hace una copia exacta en la carpeta que elijas abajo. Los originales no se tocan.</p>
              </div>
            </label>
          </div>
          {folderMode === 'link' && folders.some((f) => f.absorbs.length) && (
            <p className="tiny muted">
              Dentro hay carpetas que ya estaban en Krea ({[...new Set(folders.flatMap((f) => f.absorbs))].join(', ')}): pasan a formar parte de esta, con sus etiquetas y favoritos.
            </p>
          )}
        </div>
      )}

      {files.length > 0 && (
        <div className="import-paths">
          <strong>{files.length === 1 ? 'Archivo suelto' : `${files.length} archivos sueltos`}</strong>
          {list(files)}
          <div className="radio-cards">
            <label className={`radio-card ${fileMode === 'copy' ? 'on' : ''}`}>
              <input type="radio" checked={fileMode === 'copy'} onChange={() => setFileMode('copy')} />
              <div>
                <strong>Copiar</strong>
                <p className="small muted">Los originales se quedan donde están.</p>
              </div>
            </label>
            <label className={`radio-card ${fileMode === 'move' ? 'on' : ''}`}>
              <input type="radio" checked={fileMode === 'move'} onChange={() => setFileMode('move')} />
              <div>
                <strong>Mover</strong>
                <p className="small muted">Desaparecen de donde están ahora y pasan a la carpeta elegida.</p>
              </div>
            </label>
          </div>
        </div>
      )}

      {needsDest && (
        options.length === 0 && !hasCreated ? (
          <p className="small">Para importar archivos sueltos, primero añade una carpeta a Krea (suelta una carpeta aquí o usa el «+» de la barra lateral).</p>
        ) : (
          <label className="field">
            <span>Carpeta de Krea donde ponerlos</span>
            <select value={category} onChange={(e) => setCategory(e.target.value)}>
              {hasCreated && <option value="auto">Automática (Green Screen, Música… según el nombre)</option>}
              {options.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
          </label>
        )
      )}
      {needsDest && (
        <label className="check">
          <input type="checkbox" checked={skipDup} onChange={(e) => setSkipDup(e.target.checked)} />
          Omitir archivos cuyo contenido ya está en Krea (nunca se borra nada)
        </label>
      )}

      {already.length > 0 && (
        <div className="import-paths">
          <div className="muted small">Ya {already.length === 1 ? 'está' : 'están'} en Krea:</div>
          <ul>
            {already.slice(0, 5).map((a) => (
              <li key={a.path} title={a.path}>
                {a.name}
                {a.folderId !== null && (
                  <button className="btn small ghost" onClick={() => { actions.setNav({ view: 'all', categoryId: a.folderId! }); onClose(); }}>Abrir</button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {items !== null && items.some((i) => i.status === 'missing') && <p className="tiny muted">Algunos elementos ya no existen y se ignoran.</p>}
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

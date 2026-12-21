// Ajustes nuevos de Krea 2: carpetas reales, migración desde 1.x, historial (Deshacer),
// actualizaciones firmadas y la integración opcional con Claude.
import { useEffect, useState } from 'react';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { check, type Update } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import { getVersion } from '@tauri-apps/api/app';
import { useUi } from './Overlays';
import { v2, reportText, type AiStatus, type LegacySummary, type OrganizePlan, type RootDto } from '../lib/v2';
import { errorMessage, formatBytes } from '../lib/format';
import changelog from '../../../CHANGELOG.md?raw';

export function Krea2Settings() {
  const [roots, setRoots] = useState<RootDto[]>([]);
  const reload = () => v2.roots().then(setRoots).catch(() => undefined);
  useEffect(() => {
    reload();
  }, []);
  return (
    <div>
      <RootsPanel roots={roots} reload={reload} />
      <LegacyPanel roots={roots} />
      <HistoryPanel />
      <UpdatesPanel />
      <ClaudePanel />
    </div>
  );
}

function RootsPanel({ roots, reload }: { roots: RootDto[]; reload: () => void }) {
  const ui = useUi();
  const add = async () => {
    const dir = await openDialog({ directory: true, title: 'Añadir una carpeta a Krea' });
    if (typeof dir !== 'string') return;
    try {
      await v2.addRoot(dir);
      reload();
    } catch (e) {
      ui.toast('error', 'No se pudo añadir', { detail: errorMessage(e) });
    }
  };
  const remove = async (r: RootDto) => {
    const ok = await ui.confirm({
      title: 'Quitar carpeta de Krea',
      message: <>Krea dejará de mostrar y vigilar «{r.path}». <b>No se borra ni se mueve ningún archivo.</b></>,
      confirmLabel: 'Quitar de Krea',
    });
    if (!ok) return;
    await v2.removeRoot(r.id).catch((e) => ui.toast('error', errorMessage(e)));
    reload();
  };
  return (
    <section className="v2-section">
      <h3>Carpetas de la biblioteca</h3>
      <p className="small muted">Son carpetas reales: lo que hagas en Krea pasa en el Explorador y al revés. Krea solo vigila estas carpetas, nunca el disco entero.</p>
      <div className="v2-list">
        {roots.map((r) => (
          <div key={r.id} className="v2-item">
            <span className="grow" title={r.path}>{r.path}</span>
            <span className="small muted">{r.available ? `${r.files} recurso(s) · ${r.watching ? 'vigilando' : 'sin vigilar'}` : 'no disponible (¿disco desconectado?)'}</span>
            <button className="btn small ghost" onClick={() => remove(r)}>Quitar</button>
          </div>
        ))}
        {!roots.length && <div className="small muted">Todavía no hay ninguna carpeta.</div>}
      </div>
      <div className="v2-row">
        <button className="btn" onClick={add}>Añadir carpeta…</button>
        <button className="btn ghost" onClick={async () => { const s = await v2.findDuplicates().catch(() => 0); ui.toast('info', `${s} recurso(s) duplicados`, { detail: 'Míralos en la vista «Duplicados» de la barra lateral.' }); }}>Buscar duplicados</button>
      </div>
    </section>
  );
}

export function LegacyPanel({ roots, compact }: { roots: RootDto[]; compact?: boolean }) {
  const ui = useUi();
  const [path, setPath] = useState<string | null>(null);
  const [sum, setSum] = useState<LegacySummary | null>(null);
  const [plan, setPlan] = useState<OrganizePlan | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<string>('');
  useEffect(() => {
    v2.legacyFind().then((p) => {
      setPath(p);
      if (p) v2.legacyInspect(p).then(setSum).catch(() => undefined);
    });
    return v2.onProgress((e) => e.job.startsWith('legacy') && setProgress(`${e.progress.itemsDone} de ${e.progress.itemsTotal}`));
  }, []);
  if (!path || !sum) return compact ? null : (
    <section className="v2-section"><h3>Krea 1.x</h3><p className="small muted">No se encontró una biblioteca de Krea 1.x en este equipo.</p></section>
  );
  const root = roots[0];
  const doImport = async () => {
    setBusy('import');
    try {
      const n = await v2.legacyImport(path);
      ui.toast('ok', 'Datos de Krea 1.x traídos', { detail: `${n} recurso(s) ya recibieron sus etiquetas, favoritos y notas. El resto los recibirá al aparecer en tus carpetas.` });
      setSum(await v2.legacyInspect(path));
    } catch (e) {
      ui.toast('error', 'No se pudo leer Krea 1.x', { detail: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  };
  const doPlan = async () => {
    if (!root) return;
    setBusy('plan');
    try {
      setPlan(await v2.legacyPlan(path, root.id));
    } catch (e) {
      ui.toast('error', errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  const doOrganize = async (mode: 'copy' | 'move') => {
    if (!root || !plan) return;
    const ok = await ui.confirm({
      title: mode === 'copy' ? 'Copiar a carpetas reales' : 'Mover a carpetas reales',
      message: (
        <>
          {plan.items.length} archivo(s) ({formatBytes(plan.bytes)}) irán a las carpetas de «{root.path}» según su carpeta de Krea 1.x.
          <br />
          {mode === 'copy' ? 'Los originales se quedan donde están.' : 'Los originales se mueven (puedes deshacerlo con Ctrl+Z).'} Nunca se sobrescribe nada.
        </>
      ),
      confirmLabel: mode === 'copy' ? 'Copiar' : 'Mover',
    });
    if (!ok) return;
    setBusy('organize');
    try {
      const r = await v2.legacyOrganize(path, root.id, mode);
      const t = reportText(r);
      ui.toast(t.ok ? 'ok' : 'error', t.title, { detail: t.detail, ms: 10000 });
      setPlan(null);
    } catch (e) {
      ui.toast('error', errorMessage(e));
    } finally {
      setBusy(null);
      setProgress('');
    }
  };
  return (
    <section className="v2-section">
      <h3>Tu biblioteca de Krea 1.x</h3>
      <p className="small muted">
        {sum.assets} recurso(s), {sum.favorites} favorito(s), {sum.tags} etiqueta(s), {sum.collections} colección(es). Krea 2 lee ese catálogo sin modificarlo:
        puedes seguir abriendo Krea 1.x si quieres.
      </p>
      <div className="v2-row">
        <button className="btn" disabled={!!busy} onClick={doImport}>{sum.imported ? 'Volver a traer etiquetas y favoritos' : 'Traer etiquetas, favoritos, notas y colecciones'}</button>
        {root && <button className="btn ghost" disabled={!!busy} onClick={doPlan}>Convertir sus carpetas en carpetas reales…</button>}
      </div>
      {plan && (
        <div className="v2-list">
          <div className="small">
            {plan.items.length} archivo(s) para colocar · {plan.alreadyInPlace} ya están en su sitio · {plan.missing} no se encuentran · {plan.uncategorized} sin carpeta (se quedan donde están)
          </div>
          {plan.items.slice(0, 6).map((it) => (
            <div key={it.src} className="v2-item"><span className="grow" title={it.src}>{it.src.split(/[\\/]/).pop()}</span><span className="small muted">→ {it.category}</span></div>
          ))}
          {plan.items.length > 0 && (
            <div className="v2-row">
              <button className="btn primary" disabled={!!busy} onClick={() => doOrganize('copy')}>Copiar (recomendado)</button>
              <button className="btn" disabled={!!busy} onClick={() => doOrganize('move')}>Mover</button>
              {busy === 'organize' && <span className="small muted">Trabajando… {progress}</span>}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function HistoryPanel() {
  const ui = useUi();
  const [list, setList] = useState<{ id: number; label: string; createdAt: number; undone: boolean; items: number }[]>([]);
  const reload = () => v2.history().then(setList).catch(() => undefined);
  useEffect(() => {
    reload();
  }, []);
  return (
    <section className="v2-section">
      <h3>Historial de cambios en el disco</h3>
      <p className="small muted">Lo que Krea hizo en tus carpetas. Ctrl+Z deshace lo último. Lo eliminado va a la Papelera de reciclaje de Windows.</p>
      <div className="v2-list">
        {list.slice(0, 8).map((g) => (
          <div key={g.id} className="v2-item">
            <span className="grow">{g.label}</span>
            <span className="small muted">{new Date(g.createdAt).toLocaleString()}</span>
            {g.undone ? (
              <span className="small muted">deshecho</span>
            ) : (
              <button className="btn small ghost" disabled={!g.items} onClick={async () => { const r = await v2.undo(g.id).catch((e) => { ui.toast('error', errorMessage(e)); return null; }); if (r) { const t = reportText(r); ui.toast(t.ok ? 'ok' : 'error', t.title, { detail: t.detail }); } reload(); }}>Deshacer</button>
            )}
          </div>
        ))}
        {!list.length && <div className="small muted">Todavía no hay cambios.</div>}
      </div>
    </section>
  );
}

function UpdatesPanel() {
  const ui = useUi();
  const [version, setVersion] = useState('');
  const [auto, setAuto] = useState(true);
  const [update, setUpdate] = useState<Update | null>(null);
  const [state, setState] = useState<string>('');
  const [showLog, setShowLog] = useState(false);
  useEffect(() => {
    getVersion().then(setVersion);
    v2.kvGet('updates.auto').then((v) => setAuto(v !== '0'));
  }, []);
  const search = async () => {
    setState('Buscando…');
    try {
      const u = await check();
      setUpdate(u);
      setState(u ? '' : 'Tienes la última versión.');
    } catch (e) {
      setState(`No se pudo comprobar (¿sin Internet?): ${errorMessage(e)}`);
    }
  };
  const install = async () => {
    if (!update) return;
    let total = 0;
    let got = 0;
    try {
      await update.downloadAndInstall((ev) => {
        if (ev.event === 'Started') total = ev.data.contentLength ?? 0;
        if (ev.event === 'Progress') {
          got += ev.data.chunkLength;
          setState(total ? `Descargando… ${Math.round((got / total) * 100)}%` : 'Descargando…');
        }
        if (ev.event === 'Finished') setState('Verificando la firma e instalando…');
      });
      setState('Listo. Reiniciando Krea…');
      await relaunch();
    } catch (e) {
      ui.toast('error', 'No se pudo instalar la actualización', { detail: `${errorMessage(e)}. Tu biblioteca no se tocó.` });
      setState('');
    }
  };
  const postpone = async () => {
    if (!update) return;
    await v2.kvSet('updates.postpone', JSON.stringify({ version: update.version, until: Date.now() + 3 * 86_400_000 }));
    ui.toast('info', `Te lo recordaré en 3 días (versión ${update.version}).`);
    setUpdate(null);
  };
  return (
    <section className="v2-section">
      <h3>Actualizaciones</h3>
      <p className="small muted">Versión instalada: <b>{version}</b>. Las actualizaciones vienen de GitHub Releases, firmadas: Krea comprueba la firma antes de instalar y nunca toca tu biblioteca ni tus ajustes.</p>
      <div className="v2-row">
        <button className="btn" onClick={search}>Buscar actualizaciones</button>
        <label className="small"><input type="checkbox" checked={auto} onChange={(e) => { setAuto(e.target.checked); void v2.kvSet('updates.auto', e.target.checked ? '1' : '0'); }} /> Buscar al abrir Krea</label>
        <button className="btn ghost small" onClick={() => setShowLog((x) => !x)}>{showLog ? 'Ocultar' : 'Historial de versiones'}</button>
        {state && <span className="small muted">{state}</span>}
      </div>
      {update && (
        <div className="v2-list">
          <div className="v2-item"><span className="grow">Nueva versión <b>{update.version}</b> (tienes {update.currentVersion})</span></div>
          {update.body && <pre className="small" style={{ whiteSpace: 'pre-wrap', maxHeight: 180, overflow: 'auto' }}>{update.body}</pre>}
          <div className="v2-row">
            <button className="btn primary" onClick={install}>Descargar e instalar</button>
            <button className="btn ghost" onClick={postpone}>Más tarde</button>
          </div>
        </div>
      )}
      {showLog && <pre className="small" style={{ whiteSpace: 'pre-wrap', maxHeight: 260, overflow: 'auto' }}>{changelog}</pre>}
    </section>
  );
}

const MODELS = [
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 (rápido y económico)' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 (más capaz)' },
];

function ClaudePanel() {
  const ui = useUi();
  const [st, setSt] = useState<AiStatus | null>(null);
  const [key, setKey] = useState('');
  const reload = () => v2.aiStatus().then(setSt).catch(() => undefined);
  useEffect(() => {
    reload();
  }, []);
  if (!st) return null;
  const set = async (k: string, v: string) => {
    await v2.kvSet(k, v);
    reload();
  };
  return (
    <section className="v2-section">
      <h3>Claude (opcional)</h3>
      <p className="small muted">
        Busca con frases como «green screens de explosiones de menos de 10 segundos». Sin Claude, Krea entiende esas frases en local y sin Internet.
        Con Claude activado, solo se envían <b>nombres, carpetas, etiquetas y duraciones</b> (nunca tus archivos). Claude solo <b>propone</b>: mover o etiquetar siempre lo confirmas tú.
      </p>
      <div className="v2-row">
        <label className="small"><input type="checkbox" checked={st.enabled} onChange={(e) => set('ai.enabled', e.target.checked ? '1' : '0')} /> Usar Claude</label>
        <label className="small"><input type="checkbox" checked={st.consent} onChange={(e) => set('ai.consent', e.target.checked ? '1' : '0')} /> Acepto enviar nombres y metadatos a Anthropic</label>
      </div>
      <div className="v2-row">
        <select value={st.model} onChange={(e) => set('ai.model', e.target.value)}>
          {MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
        </select>
        <span className="small muted">{st.hasKey ? 'Clave guardada en el Administrador de credenciales de Windows.' : 'Sin clave.'}</span>
      </div>
      <div className="v2-row">
        <input type="password" placeholder="Clave de la API de Anthropic" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" />
        <button className="btn" disabled={!key} onClick={async () => { try { await v2.aiSetKey(key); setKey(''); ui.toast('ok', 'Clave guardada de forma segura'); reload(); } catch (e) { ui.toast('error', errorMessage(e)); } }}>Guardar clave</button>
        {st.hasKey && <button className="btn ghost" onClick={async () => { await v2.aiClearKey(); reload(); }}>Borrar clave</button>}
      </div>
      <p className="small muted">Crea la clave en console.anthropic.com (API Keys). Se paga por uso. Precios oficiales consultados en diciembre de 2026: Haiku 5.5 desde 0,10 $ por millón de tokens de entrada y 0,50 $ de salida; Sonnet 5.5, 2 $ y 10 $. Una búsqueda típica usa unos pocos miles de tokens.</p>
    </section>
  );
}

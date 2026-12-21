import { Krea2Settings } from './Krea2Settings';
import { useEffect, useState } from 'react';
import type { AppInfo, BackupConfig, BackupEntry, BackupStatus, CacheInfo, SyncRoot } from '../../shared/types';
import { useApp } from '../App';
import { Modal, useUi } from './Overlays';
import { BrandMark, Avatar, PrStripe } from './Brand';
import { brandUrl, formatBytes } from '../lib/format';

const api = window.krea;
export type SettingsTab = 'apariencia' | 'arrastre' | 'biblioteca' | 'sincronizacion' | 'reproduccion' | 'cache' | 'copias' | 'krea2' | 'acerca';

const TABS: { id: SettingsTab; label: string }[] = [
  { id: 'apariencia', label: 'Identidad y colores' },
  { id: 'arrastre', label: 'Llevar a otras apps' },
  { id: 'biblioteca', label: 'Biblioteca' },
  { id: 'sincronizacion', label: 'Sincronización con el disco' },
  { id: 'reproduccion', label: 'Reproducción' },
  { id: 'cache', label: 'Caché y FFmpeg' },
  { id: 'copias', label: 'Copias de seguridad' },
  { id: 'krea2', label: 'Carpetas, actualizaciones y Claude' },
  { id: 'acerca', label: 'Acerca de' },
];

const PRESETS: { name: string; a: string; b: string }[] = [
  { name: 'Boricua (rojo/azul)', a: '#e11d2e', b: '#1d4ed8' },
  { name: 'Creeper', a: '#22c55e', b: '#15803d' },
  { name: 'Diamante', a: '#06b6d4', b: '#0e7490' },
  { name: 'Redstone', a: '#dc2626', b: '#7f1d1d' },
  { name: 'Oro', a: '#f59e0b', b: '#b45309' },
];

function Appearance() {
  const { state, actions } = useApp();
  const s = state.settings!;
  const setBrand = async (fn: () => Promise<typeof s>) => {
    const r = await actions.run(fn);
    if (r) actions.setSettings(r);
  };
  return (
    <div className="settings-section">
      <h3>Identidad</h3>
      <p className="small muted">Si no eliges imágenes se usa el monograma original «AS». Las imágenes se copian a la carpeta de datos de la app.</p>
      <div className="brand-slots">
        {(['logo', 'avatar', 'banner'] as const).map((k) => (
          <div className="brand-slot" key={k}>
            <div className={`slot-preview ${k}`}>
              {k === 'logo' && <BrandMark settings={s} size={56} />}
              {k === 'avatar' && <Avatar settings={s} size={56} />}
              {k === 'banner' && (s.brand.banner ? <img src={brandUrl('banner', s.brand.rev)} alt="" /> : <div className="banner-empty">Sin banner</div>)}
            </div>
            <strong>{{ logo: 'Logo', avatar: 'Avatar', banner: 'Banner (barra lateral)' }[k]}</strong>
            <div className="row-btns">
              <button className="btn small" onClick={() => setBrand(() => api.settings.pickBrandImage(k))}>Elegir…</button>
              {s.brand[k] && <button className="btn small ghost" onClick={() => setBrand(() => api.settings.clearBrandImage(k))}>Quitar</button>}
            </div>
          </div>
        ))}
      </div>
      <h3>Colores</h3>
      <div className="color-row">
        <label className="field inline">
          <span>Acento principal</span>
          <input type="color" value={s.accentColor} onChange={(e) => actions.setSettings({ ...s, accentColor: e.target.value })} onBlur={(e) => actions.updateSettings({ accentColor: e.target.value })} />
        </label>
        <label className="field inline">
          <span>Acento secundario</span>
          <input type="color" value={s.accentColor2} onChange={(e) => actions.setSettings({ ...s, accentColor2: e.target.value })} onBlur={(e) => actions.updateSettings({ accentColor2: e.target.value })} />
        </label>
      </div>
      <div className="chips">
        {PRESETS.map((p) => (
          <button key={p.name} className="chip preset" onClick={() => actions.updateSettings({ accentColor: p.a, accentColor2: p.b })}>
            <span className="dot" style={{ background: p.a }} />
            <span className="dot" style={{ background: p.b }} />
            {p.name}
          </button>
        ))}
      </div>
      <label className="check">
        <input type="checkbox" checked={s.showPrAccents} onChange={(e) => actions.updateSettings({ showPrAccents: e.target.checked })} />
        Mostrar detalles sutiles de Puerto Rico (franja y estrella)
      </label>
      {s.showPrAccents && <div style={{ maxWidth: 240 }}><PrStripe /></div>}
    </div>
  );
}

function DragInfo() {
  return (
    <div className="settings-section">
      <h3>Arrastrar y soltar</h3>
      <p className="small">
        La única forma de llevar recursos a Premiere u otros programas es <b>arrastrarlos</b>. Krea entrega el <b>archivo original</b> del
        disco (nunca la miniatura, un proxy ni una copia con chroma), igual que si lo arrastraras desde el Explorador de Windows.
      </p>
      <ul className="steps small">
        <li>Arrastra una o varias miniaturas, la bandeja completa o el botón «Arrastrar» de la vista previa.</li>
        <li>Si un archivo no está en el disco (movido, borrado o en una unidad desconectada), aparece como «No disponible» y no se arrastra hasta que lo relocalices o vuelva a estar accesible.</li>
        <li>Los modelos 3D con archivos relacionados (.gltf + .bin + texturas, .obj + .mtl + texturas) se pueden arrastrar «con dependencias», o copiar a una carpeta conservando su estructura.</li>
        <li>Un material completo se arrastra como el conjunto de sus mapas.</li>
      </ul>
      <h3>Límites reales</h3>
      <p className="small muted">
        Que el destino acepte el archivo depende del programa: cada aplicación decide qué formatos y cuántos archivos admite al soltar.
        Premiere acepta vídeo, audio e imagen en el panel Proyecto y en la línea de tiempo. Muchas apps 3D no importan modelos al soltarlos
        (o solo ciertos formatos); en ese caso usa «Mostrar en carpeta» o «Copiar ruta» y su menú de importación.
        Krea no se conecta con ningún programa.
      </p>
    </div>
  );
}

function Library() {
  const { state, actions } = useApp();
  const ui = useUi();
  const s = state.settings!;
  return (
    <div className="settings-section">
      <h3>Importación</h3>
      <label className="field">
        <span>Carpeta administrada (para el modo «Copiar»)</span>
        <div className="token-row">
          <input readOnly value={s.managedDir} className="mono" />
          <button className="btn small" onClick={async () => { const r = await actions.run(() => api.settings.pickManagedDir()); if (r) actions.setSettings(r); }}>Cambiar…</button>
        </div>
        <span className="tiny muted">Cambiarla solo afecta a las próximas copias; las existentes no se mueven.</span>
      </label>
      <label className="field inline">
        <span>Al importar una carpeta</span>
        <select value={s.importMode === 'copy' ? 'copy' : 'reference'} onChange={(e) => actions.updateSettings({ importMode: e.target.value as 'reference' | 'copy' })}>
          <option value="reference">Añadirla tal cual (no se copia ni se mueve nada)</option>
          <option value="copy">Copiarla dentro de una carpeta de Krea</option>
        </select>
      </label>
      <label className="check">
        <input type="checkbox" checked={s.skipDuplicates} onChange={(e) => actions.updateSettings({ skipDuplicates: e.target.checked })} />
        Omitir duplicados por defecto al importar
      </label>

      <h3>Archivos movidos o desaparecidos</h3>
      <div className="row-btns">
        <button className="btn" onClick={async () => { const n = await actions.run(() => api.files.checkMissing()); if (n !== undefined) ui.toast('info', n ? `${n} archivo(s) no encontrados` : 'Todos los archivos están en su sitio'); }}>
          Comprobar ahora
        </button>
        <button className="btn" onClick={() => actions.relocateFolder()}>Buscar faltantes en una carpeta…</button>
      </div>

      <h3>Música y efectos de sonido</h3>
      <label className="check">
        <input type="checkbox" checked={s.autoOrganizeMusic} onChange={(e) => actions.updateSettings({ autoOrganizeMusic: e.target.checked })} />
        Al importar, colocar las canciones en subcarpetas de Música por ambiente y los efectos en subcarpetas de Efectos de sonido por tipo
      </label>
      <p className="tiny muted">Solo organiza dentro de Krea: los archivos no se mueven. Las correcciones manuales se respetan siempre.</p>
      <button className="btn small" onClick={() => actions.openOrganizeMusic()}>Organizar lo que ya tengo…</button>

      <h3>Vista previa de chroma key por categoría</h3>
      <p className="tiny muted">En estas categorías los vídeos e imágenes muestran el control de chroma key (solo vista previa).</p>
      <div className="chroma-cats">
        {state.categories.filter((c) => c.section === 'media').map((c) => (
          <label key={c.id} className="check">
            <input type="checkbox" checked={c.chroma} onChange={(e) => actions.run(() => api.categories.setChroma(c.id, e.target.checked))} />
            <span className="dot" style={{ background: c.color }} /> {c.name}
          </label>
        ))}
      </div>

      <h3>Etiquetas</h3>
      <div className="tag-admin">
        {state.tags.length === 0 && <p className="muted small">Aún no hay etiquetas.</p>}
        {state.tags.map((t) => (
          <div key={t.name} className="tag-admin-row">
            <span>#{t.name}</span>
            <span className="muted tiny">{t.count}</span>
            <button className="btn small ghost" onClick={async () => { const n = await ui.prompt({ title: 'Renombrar etiqueta', label: 'Nuevo nombre (si ya existe, se fusionan)', initial: t.name }); if (n) actions.run(() => api.tags.rename(t.name, n)); }}>Renombrar</button>
            <button className="btn small ghost" onClick={async () => { if (await ui.confirm({ title: 'Eliminar etiqueta', message: `Se quitará #${t.name} de ${t.count} recurso(s). Los recursos no se borran.`, confirmLabel: 'Eliminar', danger: true })) actions.run(() => api.tags.remove(t.name)); }}>Eliminar</button>
          </div>
        ))}
      </div>
      <p className="tiny muted">Las categorías y colecciones se administran con clic derecho en la barra lateral.</p>
    </div>
  );
}

function Cache() {
  const { actions } = useApp();
  const [info, setInfo] = useState<CacheInfo | null>(null);
  const [app, setApp] = useState<AppInfo | null>(null);
  const reload = () => {
    api.cache.info().then(setInfo);
    api.app.info().then(setApp);
  };
  useEffect(reload, []);
  const clear = async (k: 'thumbs' | 'waveforms' | 'proxies') => {
    const r = await actions.run(() => api.cache.clear(k));
    if (r) setInfo(r);
  };
  const pick = async (k: 'ffmpeg' | 'ffprobe') => {
    const r = await actions.run(() => api.settings.pickTool(k));
    if (r) {
      actions.setSettings(r);
      reload();
    }
  };
  return (
    <div className="settings-section">
      <h3>Caché</h3>
      <p className="small muted">Solo contiene datos que se pueden regenerar. Borrarla nunca afecta a tus archivos ni al catálogo.</p>
      {info && (
        <div className="cache-grid">
          {(['thumbs', 'waveforms', 'proxies'] as const).map((k) => (
            <div key={k} className="cache-item">
              <strong>{{ thumbs: 'Miniaturas', waveforms: 'Formas de onda', proxies: 'Proxies de vista previa' }[k]}</strong>
              <span className="muted">{formatBytes(info[k])}</span>
              <button className="btn small" onClick={() => clear(k)}>Vaciar</button>
            </div>
          ))}
        </div>
      )}
      <p className="tiny muted mono">{info?.dir}</p>
      <h3>FFmpeg</h3>
      <p className="small muted">Se usa como programa externo para leer metadatos, crear miniaturas, formas de onda y proxies. Puedes usar tu propia instalación.</p>
      {app && (
        <div className="tool-status small">
          <div><b>ffmpeg:</b> {app.ffmpeg.ok ? '✔ ' : '✖ no disponible · '}<span className="mono">{app.ffmpeg.path}</span></div>
          {app.ffmpeg.version && <div className="tiny muted">{app.ffmpeg.version}</div>}
          <div><b>ffprobe:</b> {app.ffprobe.ok ? '✔ ' : '✖ no disponible · '}<span className="mono">{app.ffprobe.path}</span></div>
        </div>
      )}
      <div className="row-btns">
        <button className="btn small" onClick={() => pick('ffmpeg')}>Elegir ffmpeg.exe…</button>
        <button className="btn small" onClick={() => pick('ffprobe')}>Elegir ffprobe.exe…</button>
        <button className="btn small ghost" onClick={async () => { const r = await actions.run(() => api.settings.set({ ffmpegPath: '', ffprobePath: '' })); if (r) { actions.setSettings(r); reload(); } }}>Usar los incluidos</button>
      </div>
    </div>
  );
}

const KIND_LABEL: Record<BackupEntry['kind'], string> = {
  auto: 'Automática',
  manual: 'Manual',
  'pre-update': 'Antes de actualizar',
  'pre-restore': 'Antes de restaurar',
};

function SyncSettings() {
  const { state, actions } = useApp();
  const [roots, setRoots] = useState<SyncRoot[] | null>(null);
  useEffect(() => {
    api.sync.roots().then(setRoots).catch(() => setRoots([]));
  }, []);
  const s = state.settings;
  if (!s) return null;
  return (
    <div className="settings-section">
      <p className="small">
        Krea mantiene al día las carpetas del disco de las que importaste recursos: si mueves, renombras, borras o añades archivos
        desde el Explorador de Windows, la biblioteca lo refleja. Nunca mueve, renombra ni borra nada en el disco.
      </p>
      <label className="check">
        <input type="checkbox" checked={s.autoSync} onChange={(e) => actions.updateSettings({ autoSync: e.target.checked })} />
        Sincronización automática (vigilar los cambios mientras Krea está abierta)
      </label>
      <p className="tiny muted">También se revisa al abrir Krea y cuando pulsas el botón Actualizar (⟳) de la barra superior.</p>
      <div className="row-btns">
        <button className="btn small primary" disabled={state.syncing} onClick={() => actions.syncNow()}>{state.syncing ? 'Revisando…' : 'Actualizar ahora'}</button>
        <button className="btn small" onClick={async () => { const r = await actions.run(() => api.sync.addRoot()); if (r) setRoots(r); }}>Añadir carpeta…</button>
      </div>
      <h3>Carpetas sincronizadas</h3>
      {roots === null ? (
        <p className="tiny muted">Cargando…</p>
      ) : roots.length === 0 ? (
        <p className="small muted">Ninguna todavía. Se añaden solas al importar una carpeta (modo «Referenciar»).</p>
      ) : (
        <div className="bk-list">
          {roots.map((r) => (
            <div className="bk-row" key={r.id}>
              <div>
                <div className="small mono" title={r.path}>{r.path}</div>
                <div className="tiny muted">
                  {!r.available ? 'No disponible (¿disco desconectado?): sus recursos no se marcan como eliminados' : r.watching ? 'Vigilando cambios' : s.autoSync ? 'Sin vigilancia (se revisa al actualizar)' : 'Se revisa al actualizar'}
                </div>
                <label className="check tiny">
                  <input
                    type="checkbox"
                    checked={r.importNew === true}
                    onChange={async (e) => { const x = await actions.run(() => api.sync.setImportNew(r.id, e.target.checked)); if (x) setRoots(x); }}
                  />
                  Añadir también los archivos nuevos{r.importNew === null ? ' (se decidirá en la próxima revisión)' : ''}
                </label>
              </div>
              <button className="btn small ghost" title="Dejar de sincronizar (no borra nada)" onClick={async () => { const x = await actions.run(() => api.sync.removeRoot(r.id)); if (x) setRoots(x); }}>Quitar</button>
            </div>
          ))}
        </div>
      )}
      <p className="tiny muted">
        Los archivos movidos o renombrados se reconocen por su contenido y conservan etiquetas, notas, favoritos, colecciones y carpeta.
        Los que ya no están se marcan como «No encontrado» con todos sus datos, y se recuperan solos si vuelven a aparecer.
      </p>
    </div>
  );
}

function PlaybackSettings() {
  const { state, actions } = useApp();
  const s = state.settings;
  if (!s) return null;
  return (
    <div className="settings-section">
      <label className="check">
        <input type="checkbox" checked={s.hoverPreview} onChange={(e) => actions.updateSettings({ hoverPreview: e.target.checked })} />
        Reproducción automática al pasar el cursor
      </label>
      <p className="tiny muted">
        Activada: al dejar el cursor sobre un vídeo de la biblioteca, se reproduce su previsualización <b>sin sonido</b> y se detiene al salir.
        Desactivada: los vídeos solo se previsualizan con su botón ▶. Nunca se reproduce más de una previsualización a la vez.
      </p>
    </div>
  );
}

function Backups() {
  const { actions } = useApp();
  const ui = useUi();
  const [cfg, setCfg] = useState<BackupConfig | null>(null);
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [list, setList] = useState<BackupEntry[] | null>(null);
  const [busy, setBusy] = useState(false);
  const reload = () => {
    api.backup.config().then(setCfg);
    api.backup.status().then(setStatus);
    api.backup.list().then(setList);
  };
  useEffect(() => {
    reload();
    return api.backup.onStatus((st) => {
      setStatus(st);
      api.backup.list().then(setList);
    });
  }, []);
  const save = async (patch: Partial<Omit<BackupConfig, 'folder'>>) => {
    const r = await actions.run(() => api.backup.setConfig(patch));
    if (r) setCfg(r);
  };
  const runNow = async () => {
    setBusy(true);
    const r = await actions.run(() => api.backup.runNow());
    setBusy(false);
    if (r) {
      setStatus(r);
      ui.toast(r.ok ? 'ok' : 'error', r.ok ? 'Copia creada y verificada' : 'La copia no se pudo crear', { detail: r.message ?? undefined });
      api.backup.list().then(setList);
    }
  };
  const restore = async (folder: string, downgrade = false) => {
    const r = await actions.run(() => (downgrade ? api.backup.prepareDowngrade(folder) : api.backup.restoreFrom(folder)));
    if (r && !r.ok && !r.cancelled) ui.toast('error', r.error ?? 'No se pudo restaurar');
  };
  const fmt = (ms: number | null) => (ms ? new Date(ms).toLocaleString('es-PR', { dateStyle: 'medium', timeStyle: 'short' }) : '—');
  if (!cfg) return null;
  return (
    <div className="settings-section">
      <h3>Estado</h3>
      <div className={`bk-status ${status?.ok === true ? 'ok' : status?.ok === false ? 'err' : ''}`}>
        <div style={{ flex: 1 }}>
          <div className="small">
            <b>Última copia correcta:</b> {fmt(status?.lastSuccess ?? null)}
          </div>
          {status?.lastAttempt && (
            <div className="tiny muted">
              Último intento: {fmt(status.lastAttempt)} · {status.ok ? <span className="ok-text">correcto</span> : <span className="err-text">falló</span>}
              {status.message && <> · {status.message}</>}
            </div>
          )}
        </div>
        <button className="btn primary small" disabled={busy} onClick={runNow}>{busy ? 'Creando…' : 'Crear copia ahora'}</button>
      </div>

      <h3>Copias automáticas</h3>
      <label className="check">
        <input type="checkbox" checked={cfg.enabled} onChange={(e) => save({ enabled: e.target.checked })} /> Crear copias automáticamente
      </label>
      <div className="bk-grid">
        <label className="field">
          <span>Frecuencia</span>
          <select value={cfg.frequency} disabled={!cfg.enabled} onChange={(e) => save({ frequency: e.target.value as BackupConfig['frequency'] })}>
            <option value="close">Al cerrar Krea</option>
            <option value="6h">Cada 6 horas</option>
            <option value="daily">Una vez al día</option>
            <option value="weekly">Una vez por semana</option>
          </select>
        </label>
        <label className="field">
          <span>Copias automáticas a conservar</span>
          <input type="number" min={1} max={100} value={cfg.keep} disabled={!cfg.enabled} onChange={(e) => setCfg({ ...cfg, keep: Number(e.target.value) })} onBlur={(e) => save({ keep: Math.max(1, Number(e.target.value) || 1) })} />
        </label>
      </div>
      <p className="tiny muted">Al llegar al límite se borran las automáticas más antiguas, y solo después de comprobar que la nueva copia está bien. Las copias manuales nunca se borran solas.</p>
      <label className="field">
        <span>Carpeta de las copias (mejor en otra unidad o en una carpeta sincronizada como OneDrive o Google Drive)</span>
        <div className="token-row">
          <input readOnly value={cfg.folder} className="mono" />
          <button className="btn small" onClick={async () => { const r = await actions.run(() => api.backup.pickFolder()); if (r) setCfg(r); }}>Cambiar…</button>
          <button className="btn small ghost" onClick={() => api.backup.openFolder()}>Abrir</button>
        </div>
      </label>
      <label className="check">
        <input type="checkbox" checked={cfg.includeMedia} onChange={(e) => save({ includeMedia: e.target.checked })} />
        Incluir también las copias de la carpeta administrada (archivos importados en modo «Copiar»)
      </label>
      <div className="notice small">
        Qué incluyen: la base de datos con la organización (carpetas, subcarpetas, etiquetas, favoritos, notas, colecciones), los ajustes y la identidad visual.
        {cfg.includeMedia
          ? ' También los archivos de la carpeta administrada. Los archivos originales que están en otras carpetas NO se copian: solo sus rutas.'
          : ' NO incluyen los archivos multimedia originales: solo sus rutas. Haz copia de tus carpetas de recursos por separado.'}
      </div>

      <h3>Copias disponibles</h3>
      {list === null ? (
        <p className="tiny muted">Buscando…</p>
      ) : list.length === 0 ? (
        <p className="small muted">Todavía no hay copias. Pulsa «Crear copia ahora».</p>
      ) : (
        <div className="bk-list">
          {list.map((b) => (
            <div className="bk-row" key={b.folder}>
              <div>
                <div className="small">
                  <span className={`bk-kind ${b.kind}`}>{KIND_LABEL[b.kind]}</span>
                  {new Date(b.createdAt).toLocaleString('es-PR', { dateStyle: 'medium', timeStyle: 'short' })}
                </div>
                <div className="tiny muted">
                  {b.assets} recursos · {b.includesMedia ? 'con medios de la carpeta administrada' : 'sin archivos multimedia (solo rutas)'} · versión {b.appVersion}
                </div>
              </div>
              <div className="row-btns">
                <button className="btn small" onClick={() => restore(b.folder)}>Restaurar…</button>
                {b.kind === 'pre-update' && (
                  <button className="btn small ghost" onClick={() => restore(b.folder, true)} title="Deja la biblioteca como antes de actualizar para instalar la versión anterior de Krea">
                    Volver a la versión anterior…
                  </button>
                )}
                <button className="btn small ghost" onClick={() => api.backup.openFolder(b.folder)}>Abrir</button>
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="row-btns">
        <button className="btn small ghost" onClick={async () => { const r = await actions.run(() => api.backup.restorePick()); if (r && !r.ok && !r.cancelled) ui.toast('error', r.error ?? 'No se pudo restaurar'); }}>
          Restaurar desde otra carpeta…
        </button>
      </div>
      <p className="tiny muted">
        Antes de restaurar, Krea te pide confirmación y guarda el estado actual como copia «Antes de restaurar», así que siempre puedes deshacerlo.
        La copia se verifica antes de reemplazar nada.
      </p>
    </div>
  );
}

function About() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  useEffect(() => {
    api.app.info().then(setInfo);
  }, []);
  return (
    <div className="settings-section">
      <div className="about-head">
        <BrandMark settings={null} size={56} />
        <div>
          <h3>Krea {info?.version}</h3>
          <div className="muted">TheAndreusPR Creator Hub · funciona 100 % en local, sin cuenta ni suscripciones.</div>
        </div>
      </div>
      {info && (
        <dl className="meta">
          <dt>Versión</dt><dd>{info.version} (formato de biblioteca {info.schemaVersion})</dd>
          {info.migration && <><dt>Actualización</dt><dd>Biblioteca actualizada en esta sesión (formato {info.migration.from} → {info.migration.to}). Copia previa: <span className="mono">{info.migration.backupFolder}</span></dd></>}
          <dt>Datos</dt><dd className="mono">{info.userData}</dd>
          <dt>Catálogo</dt><dd className="mono">{info.dbPath}</dd>
          <dt>Sistema</dt><dd>{info.platform}</dd>
        </dl>
      )}
      <h3>Qué necesita Krea</h3>
      <ul className="welcome-list small">
        <li><b>Internet:</b> no. Funciona sin conexión.</li>
        <li><b>Cuenta o claves de API:</b> ninguna. No hay claves dentro de la aplicación.</li>
        <li><b>Permisos de administrador:</b> no. Los datos se guardan en tu usuario.</li>
        <li><b>Programas adicionales:</b> ninguno. Electron, SQLite y FFmpeg vienen incluidos; los procesos de FFmpeg se ejecutan ocultos y se cierran al salir.</li>
      </ul>
      <p className="small muted">Consulta LICENCIAS-TERCEROS.md en la carpeta de instalación.</p>
    </div>
  );
}

export function SettingsDialog({ initialTab, onClose }: { initialTab: SettingsTab; onClose: () => void }) {
  const { state } = useApp();
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  if (!state.settings) return null;
  return (
    <Modal title="Ajustes" wide onClose={onClose}>
      <div className="settings">
        <nav className="settings-tabs">
          {TABS.map((t) => (
            <button key={t.id} className={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)}>
              {t.label}
            </button>
          ))}
        </nav>
        <div className="settings-body">
          {tab === 'apariencia' && <Appearance />}
          {tab === 'arrastre' && <DragInfo />}
          {tab === 'biblioteca' && <Library />}
          {tab === 'sincronizacion' && <SyncSettings />}
          {tab === 'reproduccion' && <PlaybackSettings />}
          {tab === 'cache' && <Cache />}
          {tab === 'copias' && <Backups />}
          {tab === 'krea2' && <Krea2Settings />}
          {tab === 'acerca' && <About />}
        </div>
      </div>
    </Modal>
  );
}

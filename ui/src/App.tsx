import type { UiPrefsDto } from '../shared/api';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AppSettings,
  Asset,
  AssetKind,
  Category,
  Collection,
  ImportProgress,
  LibraryCounts,
  LibraryQuery,
  LibraryView,
  OrganizeProgress,
  CategorySection,
  SortKey,
  TagInfo,
} from '../shared/types';
import { useUi } from './components/Overlays';
import { Sidebar } from './components/Sidebar';
import { TopBar, FilterBar } from './components/TopBar';
import { LibraryView as LibraryGrid } from './components/LibraryView';
import { PreviewPanel } from './components/PreviewPanel';
import { Tray } from './components/Tray';
import { ImportDialog, ImportProgressPanel } from './components/ImportDialogs';
import { SettingsDialog, type SettingsTab } from './components/SettingsDialog';
import { BulkEditDialog } from './components/BulkEditDialog';
import { MetadataDialog } from './components/MetadataDialog';
import { ModelThumbnailBaker } from './components/players/ModelThumbnailBaker';
import { WelcomeDialog } from './components/WelcomeDialog';
import { MusicQueueChip, OrganizeMusicDialog, OrganizeProgressPanel } from './components/OrganizeMusic';
import { useDebounced } from './lib/hooks';
import { pathLabel, pathOf } from './lib/folders';
import { consumeInternalDrag, internalDrag } from './lib/drag';
import { errorMessage } from './lib/format';
import { getNowPlaying, pauseAll, releaseAll, requestPlay, togglePlay, togglePlayback } from './lib/media-bus';
import { call, reportText, v2 } from './lib/v2';
import { toCoreQuery } from './bridge';
import { SetupDialog } from './components/SetupDialog';
import { AiPanel } from './components/AiPanel';

const api = window.krea;

export interface Nav {
  view: LibraryView;
  section?: CategorySection;
  categoryId?: number | null;
  collectionId?: number;
  tag?: string;
}

export interface Filters {
  kinds: AssetKind[];
  duration: 'any' | 'short' | 'medium' | 'long' | 'xlong';
  res: 'any' | '720' | '1080' | '2160';
  imported: 'any' | '1' | '7' | '30';
  sort: SortKey;
  dir: 'asc' | 'desc';
}

const DURATIONS: Record<Filters['duration'], [number?, number?]> = {
  any: [],
  short: [undefined, 5],
  medium: [5, 30],
  long: [30, 180],
  xlong: [180, undefined],
};

export interface AppState {
  settings: AppSettings | null;
  /** Fichas cargadas (lo visible, la selección y lo reciente). NO es la biblioteca entera. */
  assets: Asset[];
  /** Resultado completo de la consulta: ids en orden (los mapas de un material, juntos). */
  items: number[][];
  /** Número de recursos del resultado. */
  total: number;
  /** Resultados mostrados por la búsqueda en lenguaje natural / Claude (null = consulta normal). */
  resultIds: number[] | null;
  counts: LibraryCounts | null;
  categories: Category[];
  collections: Collection[];
  tags: TagInfo[];
  selection: Set<number>;
  /** clave del material cuando la selección es una tarjeta de material agrupado */
  selectionMaterial: string | null;
  focusedId: number | null;
  tray: number[];
  nav: Nav;
  filters: Filters;
  text: string;
  loading: boolean;
  /** Vista de la carpeta actual (cada carpeta recuerda la suya). */
  viewMode: 'grid' | 'list';
  /** Sincronización con el disco en curso. */
  syncing: boolean;
  /** Carpetas desplegadas en el árbol lateral (se recuerdan). */
  expanded: number[];
}

/** Clave estable de la vista de cada lugar (por id: sobrevive a renombrar o mover la carpeta). */
export function navKey(n: Nav): string {
  if (n.collectionId) return `col:${n.collectionId}`;
  if (n.categoryId === null) return 'uncat';
  if (typeof n.categoryId === 'number') return `cat:${n.categoryId}`;
  if (n.tag) return 'tag';
  if (n.section) return `sec:${n.section}`;
  return `view:${n.view}`;
}

export interface Actions {
  /** Pide las fichas que la cuadrícula necesita mostrar (carga por páginas). */
  need(ids: number[]): void;
  /** Deshace la última operación de archivos (Ctrl+Z). */
  undo(): Promise<void>;
  /** Muestra un conjunto concreto de recursos (búsqueda en lenguaje natural o Claude). */
  showResults(ids: number[] | null): void;
  setNav(n: Nav): void;
  /** Cambia la vista SOLO del lugar actual. */
  setView(mode: 'grid' | 'list'): void;
  /** Botón Actualizar: revisa ahora las carpetas sincronizadas. */
  syncNow(): Promise<void>;
  /** Clic en una canción: la selecciona y empieza a sonar (si ya suena, sigue sonando). */
  playAudio(id: number): void;
  /** Botón ▶/⏸ de un archivo de audio. */
  togglePlayAsset(id: number): void;
  setExpanded(ids: number[]): void;
  setFilters(f: Partial<Filters>): void;
  setText(t: string): void;
  select(ids: number[], focus?: number | null, material?: string | null): void;
  /** muestra un único recurso (p. ej. un mapa concreto de un material) */
  focusSingle(id: number): void;
  focus(id: number | null): void;
  exportModel(id: number): Promise<void>;
  /** Organización dentro de Krea: nunca mueve ni borra archivos del disco. */
  moveToFolder(ids: number[], folderId: number | null): Promise<void>;
  /** Mueve una carpeta dentro de otra (de verdad, en el disco). */
  moveFolderInto(id: number, parentId: number): Promise<void>;
  createFolder(parentId: number | null, section?: 'media' | '3d'): Promise<void>;
  renameFolder(id: number): Promise<void>;
  deleteFolder(id: number): Promise<void>;
  openOrganizeMusic(): void;
  updateSettings(patch: Partial<Omit<AppSettings, 'brand'>>): Promise<void>;
  setSettings(s: AppSettings): void;
  refresh(): void;
  addToTray(ids: number[]): void;
  removeFromTray(ids: number[]): void;
  clearTray(): void;
  /** Arrastre nativo de los archivos reales (debe llamarse dentro de un dragstart). */
  dragFiles(ids: number[], withDependencies?: boolean): void;
  exportToFolder(ids: number[]): Promise<void>;
  copyPaths(ids: number[]): Promise<void>;
  removeRecords(ids: number[]): Promise<void>;
  trashFiles(ids: number[]): Promise<void>;
  toggleFavorite(ids: number[], value?: boolean): Promise<void>;
  addToCollection(ids: number[], collectionId: number): Promise<void>;
  removeFromCollection(ids: number[], collectionId: number): Promise<void>;
  newCollection(ids?: number[]): Promise<void>;
  bulkEdit(ids: number[]): void;
  /** Editor de metadatos reales del archivo */
  editMetadata(id: number): void;
  relocate(id: number): Promise<void>;
  relocateFolder(): Promise<void>;
  reanalyze(ids: number[]): Promise<void>;
  openSettings(tab?: SettingsTab): void;
  beginImport(paths: string[]): void;
  pickImport(kind: 'files' | 'folders'): Promise<void>;
  markInternalDrag(): void;
  run<T>(fn: () => Promise<T>, okText?: string): Promise<T | undefined>;
}

const Ctx = createContext<{ state: AppState; actions: Actions } | null>(null);
export const useApp = () => {
  const c = useContext(Ctx);
  if (!c) throw new Error('AppCtx ausente');
  return c;
};

export function App() {
  const ui = useUi();
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [items, setItems] = useState<number[][]>([]);
  const [total, setTotal] = useState(0);
  const [resultIds, setResultIds] = useState<number[] | null>(null);
  const [setupOpen, setSetupOpen] = useState(false);
  // Caché acotada de fichas: nunca se guarda la biblioteca entera en memoria.
  const cache = useRef(new Map<number, Asset>());
  const pending = useRef(new Set<number>());
  const needTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keepIds = useRef<Set<number>>(new Set());
  const [counts, setCounts] = useState<LibraryCounts | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [tags, setTags] = useState<TagInfo[]>([]);
  const [selection, setSelection] = useState<Set<number>>(new Set());
  const [focusedId, setFocusedId] = useState<number | null>(null);
  const [selectionMaterial, setSelectionMaterial] = useState<string | null>(null);
  const [tray, setTray] = useState<number[]>([]);
  const [nav, setNavState] = useState<Nav>({ view: 'all' });
  const [uiPrefs, setUiPrefs] = useState<UiPrefsDto | null>(null);
  const [filters, setFiltersState] = useState<Filters>({ kinds: [], duration: 'any', res: 'any', imported: 'any', sort: 'imported', dir: 'desc' });
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(true);
  const [importPaths, setImportPaths] = useState<string[] | null>(null);
  const [importProgress, setImportProgress] = useState<ImportProgress | null>(null);
  const [settingsTab, setSettingsTab] = useState<SettingsTab | null>(null);
  const [bulkIds, setBulkIds] = useState<number[] | null>(null);
  const [metaId, setMetaId] = useState<number | null>(null);
  const metaAsset = metaId !== null ? assets.find((a) => a.id === metaId) : undefined;
  const [dropActive, setDropActive] = useState(false);
  const [welcome, setWelcome] = useState(false);
  const [organizeOpen, setOrganizeOpen] = useState(false);
  const [organizeProgress, setOrganizeProgress] = useState<OrganizeProgress | null>(null);
  const [musicPending, setMusicPending] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const queryToken = useRef(0);

  const debouncedText = useDebounced(text, 160);
  const query: LibraryQuery = useMemo(() => {
    const [minDuration, maxDuration] = DURATIONS[filters.duration];
    // Dentro de una carpeta se ve su contenido directo; al buscar o filtrar se incluyen sus subcarpetas.
    const searching = !!debouncedText || filters.kinds.length > 0 || filters.duration !== 'any' || filters.res !== 'any' || filters.imported !== 'any' || !!nav.tag;
    return {
      includeSubfolders: typeof nav.categoryId === 'number' && searching ? true : undefined,
      view: nav.view,
      section: nav.section,
      categoryId: nav.categoryId,
      collectionId: nav.collectionId,
      tag: nav.tag,
      text: debouncedText || undefined,
      kinds: filters.kinds.length ? filters.kinds : undefined,
      minDuration,
      maxDuration,
      minHeight: filters.res === 'any' ? undefined : Number(filters.res),
      importedWithinDays: filters.imported === 'any' ? undefined : Number(filters.imported),
      sort: nav.view === 'recent' && filters.sort === 'imported' ? 'recent' : filters.sort,
      dir: filters.dir,
    };
  }, [nav, filters, debouncedText]);

  const publishCache = useCallback(() => {
    const MAX = 3000;
    const c = cache.current;
    if (c.size > MAX) {
      // Se olvidan las fichas más antiguas que no estén seleccionadas ni a la vista.
      for (const id of c.keys()) {
        if (c.size <= MAX * 0.8) break;
        if (!keepIds.current.has(id)) c.delete(id);
      }
    }
    setAssets(Array.from(c.values()));
  }, []);

  const fetchAssets = useCallback(
    async (ids: number[]) => {
      if (!ids.length) return;
      ids.forEach((id) => pending.current.add(id));
      try {
        const list = await api.library.get(ids);
        for (const a of list) {
          cache.current.delete(a.id);
          cache.current.set(a.id, a);
        }
        publishCache();
      } finally {
        ids.forEach((id) => pending.current.delete(id));
      }
    },
    [publishCache],
  );

  const loadAssets = useCallback(async () => {
    const token = ++queryToken.current;
    try {
      const q = { ...toCoreQuery(query), ids: resultIds };
      const r = await call<{ groups: number[][]; total: number }>('library_query', { q, groupMaterials: settings?.groupMaterials !== false });
      if (token !== queryToken.current) return;
      setItems(r.groups);
      setTotal(r.total);
      const ids = new Set(r.groups.flat());
      setSelection((sel) => {
        const next = new Set([...sel].filter((id) => ids.has(id)));
        return next.size === sel.size ? sel : next;
      });
      // Las fichas en caché pueden haber cambiado (movidas, renombradas): se refrescan al verse.
      const stale = [...cache.current.keys()];
      cache.current.clear();
      if (stale.length) void fetchAssets(stale.filter((id) => ids.has(id)).slice(0, 400));
      else publishCache();
    } catch (err) {
      ui.toast('error', 'No se pudo cargar la biblioteca', { detail: errorMessage(err) });
    } finally {
      setLoading(false);
    }
  }, [query, ui, resultIds, settings?.groupMaterials, fetchAssets, publishCache]);

  const loadMeta = useCallback(async () => {
    const [c, cats, cols, t] = await Promise.all([api.library.counts(), api.categories.list(), api.collections.list(), api.tags.list()]);
    setCounts(c);
    setCategories(cats);
    setCollections(cols);
    setTags(t);
  }, []);

  useEffect(() => {
    loadAssets();
  }, [loadAssets]);

  // Carga inicial y suscripciones: UNA sola vez (antes se repetían con cada aviso y generaban una avalancha).
  const uiRef = useRef(ui);
  uiRef.current = ui;
  const loadMetaRef = useRef(loadMeta);
  loadMetaRef.current = loadMeta;
  useEffect(() => {
    const ui = uiRef.current;
    const loadMeta = () => loadMetaRef.current();
    v2.roots().then((r) => r.length === 0 && setSetupOpen(true)).catch(() => undefined);
    // Actualizaciones: comprobación silenciosa al abrir (se puede desactivar o posponer en Ajustes).
    void (async () => {
      if ((await v2.kvGet('updates.auto').catch(() => null)) === '0') return;
      const { check } = await import('@tauri-apps/plugin-updater');
      const u = await check().catch(() => null);
      if (!u) return;
      const p = JSON.parse((await v2.kvGet('updates.postpone').catch(() => null)) ?? 'null') as { version: string; until: number } | null;
      if (p && p.version === u.version && Date.now() < p.until) return;
      ui.toast('info', `Hay una versión nueva de Krea: ${u.version}`, { detail: 'Tu biblioteca y tus ajustes se conservan.', action: { label: 'Ver', run: () => setSettingsTab('krea2') }, ms: 15000 });
    })();
    v2.notes().then((notes) => notes.forEach((n) => ui.toast('info', n, { ms: 12000 }))).catch(() => undefined);
    api.settings.get().then((s) => {
      setSettings(s);
    }).catch((err) => ui.toast('error', 'No se pudieron cargar los ajustes', { detail: errorMessage(err) }));
    // FFmpeg viene incluido; si algo lo impide (antivirus, archivo dañado), se avisa con una solución.
    // Aviso de actualización: lo decide el proceso principal y solo lo entrega UNA vez por versión.
    api.app.consumeUpdateNotice().then((n) => {
      if (n)
        ui.toast('ok', `Krea se actualizó a la versión ${n.to}`, {
          detail: n.migrated
            ? 'Tu biblioteca y tus ajustes se conservaron. Antes de actualizar se guardó una copia (Ajustes › Copias de seguridad).'
            : 'Tu biblioteca y tus ajustes se conservaron.',
          action: { label: 'Ver copias', run: () => setSettingsTab('copias') },
          ms: 12000,
        });
    }).catch(() => undefined);
    api.app.info().then((info) => {
      if (!info.ffmpeg.ok || !info.ffprobe.ok)
        ui.toast('error', 'FFmpeg no funciona: no se generarán miniaturas ni metadatos', {
          detail: 'Puede que un antivirus lo haya bloqueado. Los recursos se pueden importar y arrastrar igualmente.',
          action: { label: 'Ver ajustes', run: () => setSettingsTab('cache') },
          ms: 20000,
        });
    }).catch(() => undefined);
    // Errores inesperados: siempre visibles dentro de la app.
    const onRejection = (e: PromiseRejectionEvent) => uiRef.current.toast('error', 'Ocurrió un error', { detail: errorMessage(e.reason) });
    const onError = (e: ErrorEvent) => uiRef.current.toast('error', 'Ocurrió un error', { detail: e.message });
    window.addEventListener('unhandledrejection', onRejection);
    window.addEventListener('error', onError);
    const offMain = api.app.onMainError((m) => ui.toast('error', 'Error interno de Krea', { detail: m }));
    const onDragError = (e: Event) =>
      uiRef.current.toast('error', 'No se pudo arrastrar el archivo', { detail: `${(e as CustomEvent<string>).detail}. Mientras tanto, usa «Mostrar en carpeta».` });
    window.addEventListener('krea-drag-error', onDragError);
    const offOrg = api.music.onOrganizeProgress((p) => setOrganizeProgress(p));
    const offQueue = api.music.onQueue((q) => setMusicPending(q.pending));
    api.music.queue().then((q) => setMusicPending(q.pending)).catch(() => undefined);
    api.tray.get().then(setTray);
    // Preferencias de la interfaz: última carpeta, orden, árbol y vista por carpeta (se conservan al actualizar).
    Promise.all([api.ui.get(), api.categories.list()])
      .then(([u, cats]) => {
        setUiPrefs(u);
        const n = u.lastNav;
        if (n) {
          const okCat = n.categoryId === undefined || n.categoryId === null || cats.some((c) => c.id === n.categoryId);
          if (okCat) setNavState({ view: n.view as Nav['view'], ...(n.categoryId !== undefined ? { categoryId: n.categoryId } : {}), ...(n.collectionId ? { collectionId: n.collectionId } : {}), ...(n.section ? { section: n.section as Nav['section'] } : {}) });
        }
        if (u.sort || u.dir) setFiltersState((f) => ({ ...f, ...(u.sort ? { sort: u.sort as Filters['sort'] } : {}), ...(u.dir ? { dir: u.dir } : {}) }));
      })
      .catch(() => setUiPrefs({ viewByFolder: {}, lastNav: null, sort: null, dir: null, expanded: [] }));
    loadMeta();
    const offs = [
      // Las importaciones de la sincronización con el disco no abren el panel (se resumen en un solo aviso).
      api.importer.onProgress((p) => !p.silent && setImportProgress(p)),
      api.sync.onState((st) => setSyncing(st.running)),
      api.sync.onResult((r) => {
        const parts = [
          r.moved && `${r.moved} movido(s)`,
          r.renamed && `${r.renamed} renombrado(s)`,
          r.added && `${r.added} nuevo(s)`,
          r.reappeared && `${r.reappeared} recuperado(s)`,
          r.missing && `${r.missing} no encontrado(s)`,
        ].filter(Boolean);
        const detail = [
          r.folderUpdates ? `${r.folderUpdates} cambiaron también de carpeta en Krea, igual que en el disco.` : '',
          r.missing ? 'Los no encontrados conservan sus datos: si vuelven a aparecer, se recuperan solos.' : '',
          r.unavailableRoots.length ? `Carpetas no disponibles (¿disco desconectado?): ${r.unavailableRoots.join(', ')}` : '',
          r.errors.length ? `Errores: ${r.errors.slice(0, 3).join(' · ')}` : '',
        ].filter(Boolean).join(' ');
        if (parts.length) uiRef.current.toast('ok', `Sincronizado con el disco: ${parts.join(', ')}`, { detail: detail || undefined, ms: 7000 });
        else if (r.kind === 'manual') uiRef.current.toast('ok', 'Todo está al día con el disco', { detail: detail || `${r.scannedRoots} carpeta(s) revisadas.` });
        if (r.errors.length && !parts.length) uiRef.current.toast('error', 'La sincronización encontró errores', { detail });
      }),
      api.files.onDragSkipped((items) =>
        ui.toast('error', items.length === 1 ? `«${items[0].name}» no está disponible` : `${items.length} archivo(s) no disponibles`, {
          detail: `${items[0].reason}. Los demás sí se arrastraron. Puedes relocalizarlos desde la vista previa.`,
        }),
      ),
    ];
    return () => {
      offs.forEach((o) => o());
      offMain();
      offOrg();
      offQueue();
      window.removeEventListener('krea-drag-error', onDragError);
      window.removeEventListener('unhandledrejection', onRejection);
      window.removeEventListener('error', onError);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Recordar la última carpeta y el orden (solo cuando ya se cargaron las preferencias, para no pisarlas al iniciar).
  // Se guarda únicamente cuando el usuario CAMBIA algo: al abrir no se reescribe lo que ya estaba guardado
  // (antes, esa escritura inicial podía pisar unas preferencias guardadas justo en ese momento).
  const prefsLoaded = uiPrefs !== null;
  const savedNav = useRef<string | null>(null);
  const savedSort = useRef<string | null>(null);
  useEffect(() => {
    if (!prefsLoaded) return;
    const lastNav = { view: nav.view, ...(nav.categoryId !== undefined ? { categoryId: nav.categoryId } : {}), ...(nav.collectionId ? { collectionId: nav.collectionId } : {}), ...(nav.section ? { section: nav.section } : {}) };
    const key = JSON.stringify(lastNav);
    if (savedNav.current === null) {
      savedNav.current = key; // estado recién cargado: no hay nada que guardar
      return;
    }
    if (savedNav.current === key) return;
    const t = setTimeout(() => {
      savedNav.current = key;
      api.ui.set({ lastNav }).catch(() => undefined);
    }, 300);
    return () => clearTimeout(t);
  }, [prefsLoaded, nav]);
  useEffect(() => {
    if (!prefsLoaded) return;
    const key = `${filters.sort}|${filters.dir}`;
    if (savedSort.current === null || savedSort.current === key) {
      savedSort.current = key;
      return;
    }
    savedSort.current = key;
    api.ui.set({ sort: filters.sort, dir: filters.dir }).catch(() => undefined);
  }, [prefsLoaded, filters.sort, filters.dir]);

  // Cambios en la biblioteca: recargar (agrupado)
  const reloadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadAssetsRef = useRef(loadAssets);
  loadAssetsRef.current = loadAssets;
  const fetchAssetsRef = useRef(fetchAssets);
  fetchAssetsRef.current = fetchAssets;
  useEffect(() => {
    const schedule = () => {
      if (reloadTimer.current) clearTimeout(reloadTimer.current);
      reloadTimer.current = setTimeout(() => {
        loadAssetsRef.current();
        loadMeta();
      }, 150);
    };
    const off1 = api.app.onChanged(schedule);
    const off2 = api.app.onAssetsUpdated(async (ids) => {
      const mine = ids.filter((id) => cache.current.has(id));
      if (mine.length) await fetchAssetsRef.current(mine);
    });
    return () => {
      off1();
      off2();
    };
  }, [loadMeta]);

  // Colores de acento
  useEffect(() => {
    if (!settings) return;
    document.documentElement.style.setProperty('--accent', settings.accentColor);
    document.documentElement.style.setProperty('--accent2', settings.accentColor2);
    document.documentElement.dataset.pr = settings.showPrAccents ? 'on' : 'off';
  }, [settings]);

  const run = useCallback(
    async <T,>(fn: () => Promise<T>, okText?: string): Promise<T | undefined> => {
      try {
        const r = await fn();
        if (okText) ui.toast('ok', okText);
        return r;
      } catch (err) {
        ui.toast('error', errorMessage(err));
        return undefined;
      }
    },
    [ui],
  );

  const persistTray = (ids: number[]) => {
    setTray(ids);
    api.tray.set(ids).catch(() => undefined);
  };

  const actions: Actions = {
    need: (ids) => {
      for (const id of ids) keepIds.current.add(id);
      if (keepIds.current.size > 1500) keepIds.current = new Set(ids);
      const missing = ids.filter((id) => !cache.current.has(id) && !pending.current.has(id));
      if (!missing.length) return;
      if (needTimer.current) clearTimeout(needTimer.current);
      needTimer.current = setTimeout(() => {
        const ids2 = missing.filter((id) => !cache.current.has(id) && !pending.current.has(id));
        for (let i = 0; i < ids2.length; i += 300) void fetchAssets(ids2.slice(i, i + 300));
        void call('media_prioritize', { ids: ids2.slice(0, 200) }).catch(() => undefined);
      }, 25);
    },
    undo: async () => {
      try {
        const r = await v2.undo();
        const t = reportText(r);
        ui.toast(t.ok ? 'ok' : 'error', t.title, { detail: t.detail });
      } catch (err) {
        ui.toast('info', errorMessage(err));
      }
    },
    showResults: (ids) => {
      setResultIds(ids);
      setSelection(new Set());
    },
    setNav: (n) => {
      setResultIds(null);
      setNavState(n);
      setSelection(new Set());
      setSelectionMaterial(null);
    },
    setFilters: (f) => setFiltersState((x) => ({ ...x, ...f })),
    syncNow: async () => {
      setSyncing(true);
      try {
        await api.sync.run(); // el resultado llega como aviso (sync:result)
      } catch (err) {
        ui.toast('error', 'No se pudo sincronizar con el disco', { detail: errorMessage(err) });
      } finally {
        setSyncing(false);
      }
    },
    setView: (mode) => {
      const key = navKey(nav);
      setUiPrefs((u) => ({ ...(u ?? { viewByFolder: {}, lastNav: null, sort: null, dir: null, expanded: [] }), viewByFolder: { ...(u?.viewByFolder ?? {}), [key]: mode } }));
      api.ui.set({ viewByFolder: { [key]: mode } }).catch((err) => ui.toast('error', 'No se pudo guardar la vista', { detail: errorMessage(err) }));
    },
    setExpanded: (ids) => {
      setUiPrefs((u) => (u ? { ...u, expanded: ids } : u));
      api.ui.set({ expanded: ids }).catch(() => undefined);
    },
    setText,
    select: (ids, focus, material) => {
      setSelection(new Set(ids));
      setSelectionMaterial(material ?? null);
      if (focus !== undefined) setFocusedId(focus);
    },
    playAudio: (id) => {
      setSelection(new Set([id]));
      setSelectionMaterial(null);
      setFocusedId(id);
      requestPlay(id);
    },
    togglePlayAsset: (id) => {
      if (getNowPlaying().assetId === id) {
        togglePlay(id);
        return;
      }
      setSelection(new Set([id]));
      setSelectionMaterial(null);
      setFocusedId(id);
      requestPlay(id);
    },
    focusSingle: (id) => {
      setSelection(new Set([id]));
      setSelectionMaterial(null);
      setFocusedId(id);
    },
    exportModel: async (id) => {
      const r = await run(() => api.files.exportWithDependencies(id));
      if (!r) return;
      if (r.failed.length) ui.toast('error', `Copiados ${r.copied.length}; ${r.failed.length} no encontrados`, { detail: r.failed.map((f) => f.path.split(/[\\/]/).pop()).join(', ') });
      else ui.toast('ok', `Modelo copiado con ${r.copied.length - 1} archivo(s) relacionado(s)`, { detail: r.folder });
    },
    focus: setFocusedId,
    updateSettings: async (patch) => {
      // Cambio inmediato en pantalla (los controles responden al clic); si falla, se recupera el valor guardado.
      setSettings((cur) => (cur ? { ...cur, ...patch } : cur));
      const s = await run(() => api.settings.set(patch));
      if (s) setSettings(s);
      else api.settings.get().then(setSettings).catch(() => undefined);
    },
    setSettings,
    refresh: () => {
      loadAssets();
      loadMeta();
    },
    addToTray: (ids) => {
      const next = [...tray, ...ids.filter((id) => !tray.includes(id))];
      persistTray(next);
      const added = next.length - tray.length;
      ui.toast('info', added ? `${added} recurso(s) en la bandeja` : 'Ya estaban en la bandeja', { ms: 2200 });
    },
    removeFromTray: (ids) => persistTray(tray.filter((id) => !ids.includes(id))),
    clearTray: () => persistTray([]),
    dragFiles: (ids, withDependencies) => {
      api.files.startDrag(ids, withDependencies);
    },
    moveFolderInto: async (id, parentId) => {
      const c = categories.find((x) => x.id === id);
      if (!c || id === parentId || pathOf(categories, parentId).some((x) => x.id === id)) return;
      if (c.isRoot) {
        ui.toast('info', 'Esta carpeta se queda donde está en tu PC', {
          detail: 'Las carpetas que añadiste a Krea solo se pueden ordenar. Para moverla, hazlo en el Explorador y vuelve a añadirla.',
        });
        return;
      }
      releaseAll();
      let done = false;
      await run(async () => {
        await api.categories.move(id, parentId);
        done = true;
      }, `«${c.name}» movida a «${pathLabel(categories, parentId)}» (también en el Explorador)`);
      if (done) actionsRef.current.setExpanded([...new Set([...(uiPrefs?.expanded ?? []), parentId])]);
    },
    moveToFolder: async (ids, folderId) => {
      if (!ids.length) return;
      releaseAll(); // un archivo en reproducción está bloqueado en Windows
      const dest = folderId === null ? 'la carpeta principal' : `«${pathLabel(categories, folderId)}»`;
      try {
        const paths = await v2.paths(ids);
        const conflicts = await v2.plan(paths, folderId);
        let policy: 'ask' | 'rename' = 'ask';
        if (conflicts.length) {
          const ok = await ui.confirm({
            title: 'Ya existen archivos con ese nombre',
            message: (
              <>
                En {dest} ya hay {conflicts.length === 1 ? <>un archivo llamado «{conflicts[0].name}»</> : <>{conflicts.length} archivos con el mismo nombre</>}.
                <br />
                Krea <b>nunca sobrescribe</b>: los que muevas se guardarán con otro nombre, por ejemplo «Nombre (2)».
              </>
            ),
            confirmLabel: 'Mover con otro nombre',
          });
          if (!ok) return;
          policy = 'rename';
        }
        const r = await v2.transfer(paths, folderId, 'move', policy);
        const t = reportText(r);
        ui.toast(t.ok ? 'ok' : 'error', r.failed.length ? t.title : `${r.done} recurso(s) movidos a ${dest}`, {
          detail: t.detail ?? 'Se movieron de verdad en el disco (igual que en el Explorador de Windows).',
          action: r.done ? { label: 'Deshacer', run: () => void actionsRef.current.undo() } : undefined,
          ms: 6000,
        });
      } catch (err) {
        ui.toast('error', 'No se pudo mover', { detail: errorMessage(err) });
      }
    },
    createFolder: async (parentId, section) => {
      const parentName = parentId ? pathLabel(categories, parentId) : null;
      const name = await ui.prompt({
        title: parentId ? 'Crear subcarpeta' : 'Nueva categoría',
        label: parentId ? `Nombre de la subcarpeta dentro de «${parentName}»` : 'Nombre',
        confirmLabel: 'Crear',
      });
      if (!name) return;
      await run(() => api.categories.create(name, undefined, section, parentId), parentId ? `Subcarpeta «${name}» creada` : undefined);
    },
    renameFolder: async (id) => {
      const c = categories.find((x) => x.id === id);
      if (!c) return;
      const name = await ui.prompt({ title: c.parentId ? 'Renombrar subcarpeta' : 'Renombrar categoría', label: 'Nombre', initial: c.name });
      if (name && name !== c.name) await run(() => api.categories.rename(id, name));
    },
    openOrganizeMusic: () => setOrganizeOpen(true),
    deleteFolder: async (id) => {
      const c = categories.find((x) => x.id === id);
      if (!c) return;
      const parent = c.parentId ? pathLabel(categories, c.parentId) : null;
      const subs = categories.filter((x) => x.parentId === id).length;
      const ok = await ui.confirm({
        title: 'Enviar la carpeta a la Papelera',
        message: (
          <>
            La carpeta «{c.name}»{parent ? <> (dentro de «{parent}»)</> : null} se enviará a la <b>Papelera de reciclaje</b> de Windows
            {c.count > 0 ? <> con sus {c.count} recurso(s)</> : null}{subs > 0 ? <> y {subs} subcarpeta(s)</> : null}.
            <br />
            Podrás recuperarla con <b>Deshacer</b> (Ctrl+Z) o desde la Papelera.
          </>
        ),
        confirmLabel: 'Enviar a la Papelera',
        danger: true,
      });
      if (!ok) return;
      await run(() => api.categories.remove(id));
      if (nav.categoryId === id) setNavState({ ...nav, categoryId: c.parentId ?? undefined, view: 'all' });
    },
    exportToFolder: async (ids) => {
      const r = await run(() => api.files.exportToFolder(ids));
      if (!r) return;
      if (r.failed.length) {
        ui.toast('error', `Copiados ${r.copied.length}; ${r.failed.length} con error`, { detail: r.failed.map((f) => f.reason).slice(0, 2).join(' · ') });
      } else {
        ui.toast('ok', `${r.copied.length} archivo(s) copiados sin sobrescribir nada`, { detail: r.folder });
      }
    },
    copyPaths: async (ids) => {
      const n = await run(() => api.files.copyPaths(ids));
      if (n) ui.toast('info', n === 1 ? 'Ruta copiada' : `${n} rutas copiadas`, { ms: 2000 });
    },
    // En Krea 2 la biblioteca ES el disco: quitar un recurso = enviarlo a la Papelera (recuperable).
    removeRecords: async (ids) => actionsRef.current.trashFiles(ids),
    trashFiles: async (ids) => {
      const ok = await ui.confirm({
        title: 'Enviar a la Papelera',
        message: (
          <>
            {ids.length === 1 ? 'El archivo' : <>Los <b>{ids.length}</b> archivos</>} se moverán a la <b>Papelera de reciclaje</b> de Windows.
            <br />
            Podrás recuperarlos con <b>Deshacer</b> (Ctrl+Z) o desde la Papelera. Krea nunca borra definitivamente.
          </>
        ),
        confirmLabel: 'Enviar a la Papelera',
        danger: true,
      });
      if (!ok) return;
      releaseAll(); // en Windows un archivo en reproducción no se puede mover a la Papelera
      const r = await run(() => api.library.trashFiles(ids));
      if (!r || r.cancelled) return;
      persistTray(tray.filter((id) => !ids.includes(id)));
      if (r.failed.length) ui.toast('error', `${r.trashed} enviados a la Papelera; ${r.failed.length} fallaron`, { detail: r.failed[0].reason });
      else ui.toast('ok', `${r.trashed} archivo(s) enviados a la Papelera`, { action: { label: 'Deshacer', run: () => void actionsRef.current.undo() }, ms: 6000 });
    },
    toggleFavorite: async (ids, value) => {
      const current = assets.filter((a) => ids.includes(a.id));
      const target = value ?? !current.every((a) => a.favorite);
      await run(() => api.library.bulkEdit({ ids, favorite: target }));
    },
    addToCollection: async (ids, collectionId) => {
      await run(() => api.collections.addItems(collectionId, ids), `Añadido(s) a la colección`);
    },
    removeFromCollection: async (ids, collectionId) => {
      await run(() => api.collections.removeItems(collectionId, ids));
    },
    newCollection: async (ids = []) => {
      const name = await ui.prompt({ title: 'Nueva colección', label: 'Nombre de la colección', confirmLabel: 'Crear' });
      if (!name) return;
      const id = await run(() => api.collections.create(name, ids), `Colección "${name}" creada`);
      if (id && ids.length === 0) actions.setNav({ view: 'all', collectionId: id });
    },
    bulkEdit: (ids) => setBulkIds(ids),
    editMetadata: (id) => setMetaId(id),
    relocate: async (id) => {
      releaseAll();
      const r = await run(() => api.files.relocate(id));
      if (!r || r.cancelled) return;
      if (r.ok) ui.toast(r.sizeMatches ? 'ok' : 'info', r.sizeMatches ? 'Archivo relocalizado' : 'Relocalizado (el tamaño es distinto al original)');
      else ui.toast('error', r.error ?? 'No se pudo relocalizar');
    },
    relocateFolder: async () => {
      const r = await run(() => api.files.relocateFolder());
      if (r) ui.toast(r.fixed ? 'ok' : 'info', `Encontrados ${r.fixed}; siguen sin localizar ${r.notFound}`);
    },
    reanalyze: async (ids) => {
      await run(() => api.library.reanalyze(ids), 'Análisis en cola');
    },
    openSettings: (tab = 'apariencia') => setSettingsTab(tab),
    beginImport: (paths) => paths.length && setImportPaths(paths),
    pickImport: async (kind) => {
      const paths = await run(() => (kind === 'files' ? api.importer.pickFiles() : api.importer.pickFolders()));
      if (paths?.length) setImportPaths(paths);
    },
    markInternalDrag: () => undefined,
    run,
  };

  // Soltar en Krea: archivos y carpetas desde Windows (importar) o recursos y carpetas de la propia Krea
  // sobre una carpeta (mover de verdad en el disco). Todo llega como arrastre del sistema (ver lib/drag.ts).
  const catsRef = useRef(categories);
  catsRef.current = categories;
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');
    // Los eventos de arrastre «de verdad» del navegador (isTrusted) solo sirven para aceptar el soltar
    // (Linux); lo que se hace al soltar llega una sola vez desde Tauri como evento sintético (bridge.ts).
    const onEnter = (e: DragEvent) => {
      if (e.isTrusted || !hasFiles(e) || internalDrag()) return;
      depth++;
      setDropActive(true);
    };
    const onLeave = (e: DragEvent) => {
      if (e.isTrusted) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDropActive(false);
    };
    let hoverEl: Element | null = null;
    const folderTarget = (e: DragEvent) => (e.target instanceof Element ? e.target.closest('[data-folder-id]') : null);
    const setHover = (el: Element | null) => {
      if (hoverEl === el) return;
      hoverEl?.classList.remove('drop-hover');
      hoverEl = el;
      hoverEl?.classList.add('drop-hover');
    };
    /** Se puede soltar la carpeta `id` en `t` (no en sí misma ni dentro de sus subcarpetas). */
    const folderOk = (id: number, t: Element) => {
      const raw = t.getAttribute('data-folder-id');
      if (!raw || raw === 'none') return false;
      const target = Number(raw);
      return target !== id && !pathOf(catsRef.current, target).some((c) => c.id === id);
    };
    const onOver = (e: DragEvent) => {
      const d = internalDrag();
      if (d) {
        let t = folderTarget(e);
        if (t && d.kind === 'folder' && !folderOk(d.id, t)) t = null;
        setHover(t);
        if (t) {
          e.preventDefault();
          // «copy» es lo único que permite el arrastre (para que soltar en el Explorador nunca mueva
          // tus archivos); el «mover» lo hace Krea al recibirlo.
          if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
        }
        return;
      }
      if (hasFiles(e)) e.preventDefault();
    };
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      if (e.isTrusted) return;
      depth = 0;
      setDropActive(false);
      const d = internalDrag();
      if (d) {
        const t = folderTarget(e);
        setHover(null);
        consumeInternalDrag(); // soltado en Krea: no cuenta como «usado» en otro programa
        if (!t) return;
        const raw = t.getAttribute('data-folder-id');
        if (d.kind === 'assets') actionsRef.current.moveToFolder(d.ids, raw === 'none' ? null : Number(raw));
        else if (folderOk(d.id, t)) void actionsRef.current.moveFolderInto(d.id, Number(raw));
        return;
      }
      const files = Array.from(e.dataTransfer?.files ?? []);
      const paths = api.importer.pathsForFiles(files);
      if (paths.length) setImportPaths(paths);
    };
    window.addEventListener('dragenter', onEnter);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('dragover', onOver);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onEnter);
      window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('drop', onDrop);
    };
  }, []);

  // Atajos de teclado
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      if (e.ctrlKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        document.getElementById('search-input')?.focus();
        return;
      }
      if (typing || document.querySelector('.modal-backdrop')) return;
      if (e.ctrlKey && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        setSelection(new Set(items.flat()));
      } else if (e.ctrlKey && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        void actionsRef.current.undo();
      } else if (e.key === 'Escape') {
        setSelection(new Set());
        setSelectionMaterial(null);
        pauseAll();
      } else if (e.key === ' ') {
        if (togglePlayback()) e.preventDefault();
      } else if (e.key === 'Delete' && selection.size) {
        e.preventDefault();
        actionsRef.current.removeRecords([...selection]);
      } else if (e.key.toLowerCase() === 'b' && e.ctrlKey && selection.size) {
        e.preventDefault();
        actionsRef.current.addToTray([...selection]);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [items, selection]);

  // Vista del lugar actual: la suya; si es una subcarpeta sin vista propia, la de su carpeta superior más cercana;
  // y si no, la elección global de versiones anteriores (así nadie pierde su preferencia al actualizar).
  const viewMode: 'grid' | 'list' = (() => {
    const map = uiPrefs?.viewByFolder ?? {};
    const own = map[navKey(nav)];
    if (own) return own;
    if (typeof nav.categoryId === 'number') {
      let c = categories.find((x) => x.id === nav.categoryId);
      while (c && c.parentId !== null) {
        const up = map[`cat:${c.parentId}`];
        if (up) return up;
        c = categories.find((x) => x.id === c!.parentId);
      }
    }
    return settings?.viewMode === 'list' ? 'list' : 'grid';
  })();
  const state: AppState = { settings, assets, items, total, resultIds, counts, categories, collections, tags, selection, selectionMaterial, focusedId, tray, nav, filters, text, loading, viewMode, syncing, expanded: uiPrefs?.expanded ?? [] };

  return (
    <Ctx.Provider value={{ state, actions }}>
      <div className="app">
        <Sidebar />
        <div className="main">
          <TopBar />
          <FilterBar />
          <div className="content">
            <LibraryGrid />
            <PreviewPanel />
          </div>
          <Tray />
        </div>
        {dropActive && (
          <div className="drop-overlay">
            <div className="drop-card">
              <div className="drop-title">Suelta para añadir a tu biblioteca</div>
              <div className="muted">Se copian a las carpetas de Krea (los originales no se tocan). Sobre una carpeta: van ahí.</div>
            </div>
          </div>
        )}
        {importPaths && <ImportDialog paths={importPaths} onClose={() => setImportPaths(null)} />}
        {importProgress && <ImportProgressPanel progress={importProgress} onDismiss={() => setImportProgress(null)} />}
        {settingsTab && <SettingsDialog initialTab={settingsTab} onClose={() => setSettingsTab(null)} />}
        {bulkIds && <BulkEditDialog ids={bulkIds} onClose={() => setBulkIds(null)} />}
        {metaAsset && <MetadataDialog asset={metaAsset} onClose={() => setMetaId(null)} />}
        <ModelThumbnailBaker assets={assets} />
        {welcome && <WelcomeDialog onClose={() => setWelcome(false)} />}
        {setupOpen && <SetupDialog onClose={() => { setSetupOpen(false); loadMeta(); loadAssets(); }} />}
        <AiPanel />
        {organizeOpen && <OrganizeMusicDialog onClose={() => setOrganizeOpen(false)} />}
        {organizeProgress && <OrganizeProgressPanel progress={organizeProgress} onDismiss={() => setOrganizeProgress(null)} />}
        <div className="queue-chip-wrap"><MusicQueueChip pending={musicPending} /></div>
      </div>
    </Ctx.Provider>
  );
}

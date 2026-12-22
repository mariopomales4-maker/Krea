// Implementación de la API de Krea (window.krea) sobre el núcleo en Rust (Tauri 2).
// Mantiene el mismo contrato que usaba la interfaz de Krea 1.x con Electron, más las funciones
// nuevas de Krea 2 (carpetas reales, consultas por páginas). Ver docs/ARQUITECTURA.md.
import { Channel } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { getVersion } from '@tauri-apps/api/app';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { relaunch } from '@tauri-apps/plugin-process';
import type { KreaApi, UiPrefsDto } from '../shared/api';
import type {
  AppInfo, AppSettings, Asset, BackupConfig, BackupEntry, BackupStatus, Category, ChangeReason, Collection, ImportOptions,
  ImportProgress, LibraryCounts, LibraryQuery, SyncRoot, SyncSummary, TagInfo,
} from '../shared/types';
import { call, on, v2, type RootDto } from './lib/v2';
import { clearInternalDrag, startSystemDrag } from './lib/drag';

import { KREA_BASE } from './lib/base';

const SORT: Record<string, string> = { name: 'name', imported: 'added', duration: 'duration', recent: 'used', size: 'size' };

let cats: Category[] = [];
let rootFolderId: number | null = null;
let lastDropPaths: string[] = [];

async function refreshCats(): Promise<Category[]> {
  cats = await call<Category[]>('folders_list');
  return cats;
}

/** Consulta de la interfaz (LibraryQuery) → consulta del núcleo en Rust. */
export function toCoreQuery(q: LibraryQuery): Record<string, unknown> {
  const sectionIds = q.section && q.categoryId === undefined ? cats.filter((c) => c.parentId === null && c.section === q.section).map((c) => c.id) : null;
  return {
    view: q.view ?? 'all',
    text: q.text ?? '',
    kinds: q.kinds ?? [],
    tag: q.tag ?? null,
    collectionId: q.collectionId ?? null,
    folderId: typeof q.categoryId === 'number' ? q.categoryId : q.categoryId === null ? rootFolderId : null,
    recursive: !!q.includeSubfolders,
    minDuration: q.minDuration ?? null,
    maxDuration: q.maxDuration ?? null,
    minShortSide: q.minHeight ?? null,
    addedWithinDays: q.importedWithinDays ?? null,
    folderIds: sectionIds,
    sort: SORT[q.sort ?? 'imported'] ?? 'added',
    desc: (q.dir ?? 'desc') === 'desc',
  };
}

// ---------------------------------------------------------------- ajustes

const DEFAULT_SETTINGS: AppSettings = {
  accentColor: '#e11d2e',
  accentColor2: '#1d4ed8',
  managedDir: '',
  importMode: 'copy',
  skipDuplicates: false,
  gridSize: 190,
  viewMode: 'grid',
  groupMaterials: true,
  ffmpegPath: '',
  ffprobePath: '',
  showPrAccents: true,
  welcomeSeen: false,
  autoOrganizeMusic: false,
  autoSync: true,
  hoverPreview: false,
  brand: { logo: null, avatar: null, banner: null, rev: 0 },
};

async function kvJson<T>(key: string, fallback: T): Promise<T> {
  const raw = await v2.kvGet(key);
  if (!raw) return fallback;
  try {
    return { ...fallback, ...JSON.parse(raw) };
  } catch {
    return fallback;
  }
}

async function getSettings(): Promise<AppSettings> {
  const s = await kvJson<AppSettings>('settings', DEFAULT_SETTINGS);
  const roots = await v2.roots().catch(() => [] as RootDto[]);
  return { ...s, managedDir: roots[0]?.path ?? s.managedDir };
}

// ---------------------------------------------------------------- arrastre

const dragSkippedListeners = new Set<(items: { id: number; name: string; reason: string }[]) => void>();

/**
 * Arrastre y soltar del sistema (Windows → Krea y Krea → Krea). Tauri entrega las rutas reales;
 * aquí se convierten en eventos HTML (dragenter/dragover/drop) para que la interfaz de siempre funcione.
 */
function installDropBridge() {
  let target: Element | null = null;
  const fire = (type: string, x: number, y: number) => {
    const el = document.elementFromPoint(x, y) ?? document.body;
    const dt = new DataTransfer();
    for (const p of lastDropPaths.slice(0, 50)) dt.items.add(new File([], p.split(/[\\/]/).pop() || 'archivo'));
    if (type !== 'dragleave' && target && target !== el) target.dispatchEvent(new DragEvent('dragleave', { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt }));
    el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt }));
    target = type === 'drop' || type === 'dragleave' ? null : el;
  };
  getCurrentWebview()
    .onDragDropEvent((ev) => {
      const p = ev.payload;
      const scale = window.devicePixelRatio || 1;
      const pos = 'position' in p ? { x: p.position.x / scale, y: p.position.y / scale } : { x: 0, y: 0 };
      if (p.type === 'enter') {
        lastDropPaths = p.paths;
        fire('dragenter', pos.x, pos.y);
      } else if (p.type === 'over') fire('dragover', pos.x, pos.y);
      else if (p.type === 'drop') {
        lastDropPaths = p.paths;
        fire('drop', pos.x, pos.y);
      } else fire('dragleave', pos.x, pos.y);
    })
    .catch(() => undefined);
}

/**
 * Arrastrar recursos de Krea a Premiere, DaVinci, el Explorador…
 *
 * En Windows, con la recepción de archivos de Tauri activada (necesaria para soltar archivos EN Krea),
 * el arrastre HTML del navegador no sirve para llevar archivos fuera. Por eso:
 *  1. Se bloquea el arrastre HTML nativo (si empezara, llevaría datos que los editores rechazan).
 *  2. Al pulsar y mover el ratón más de unos píxeles sobre algo arrastrable de Krea, se avisa a la
 *     interfaz con un «dragstart» propio y esta llama a startDrag, que inicia el arrastre del sistema
 *     (CF_HDROP, los archivos originales), igual que el Explorador de Windows.
 */
function installDragOutBridge() {
  let press: { x: number; y: number; el: Element } | null = null;
  const fire = (el: Element, x: number, y: number) => {
    press = null;
    el.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: new DataTransfer() }));
  };
  window.addEventListener(
    'dragstart',
    (e) => {
      if (!e.isTrusted) return;
      // Nunca arrastre HTML: si el navegador lo empieza antes que nosotros, se cancela y se usa el del sistema.
      e.preventDefault();
      e.stopImmediatePropagation();
      if (press) fire(press.el, e.clientX, e.clientY);
    },
    true,
  );
  window.addEventListener(
    'mousedown',
    (e) => {
      press = null;
      if (e.button !== 0) return;
      clearInternalDrag(); // por si un arrastre anterior no avisó de su final
      const t = e.target as Element | null;
      const el = t?.closest?.('[data-krea-drag]');
      if (!el || el.getAttribute('draggable') === 'false') return;
      // Un botón o campo DENTRO de lo arrastrable (reproducir, favorito…) no empieza un arrastre.
      const control = t!.closest('button, input, select, textarea, a');
      if (control && control !== el && el.contains(control)) return;
      press = { x: e.clientX, y: e.clientY, el };
    },
    true,
  );
  window.addEventListener(
    'mousemove',
    (e) => {
      if (!press) return;
      if (!(e.buttons & 1)) {
        press = null;
        return;
      }
      if (Math.abs(e.clientX - press.x) + Math.abs(e.clientY - press.y) < 5) return;
      fire(press.el, e.clientX, e.clientY);
    },
    true,
  );
  window.addEventListener('mouseup', () => (press = null), true);
}

/** Solo en la prueba automática de Windows (KREA_E2E=1): anota la posición de lo que la prueba arrastra. */
function installE2eProbe() {
  void call<boolean>('e2e_mode')
    .then((on) => {
      if (!on) return;
      const c = (el: Element | undefined) => {
        if (!el) return null;
        const b = el.getBoundingClientRect();
        return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) };
      };
      const nav = (name: string) => [...document.querySelectorAll('.nav-item[data-folder-id]')].find((e) => e.getAttribute('title') === name);
      setInterval(() => {
        const card = [...document.querySelectorAll('.lib-scroll [data-krea-drag]')].find((e) => /clip[ _]?a(?![a-z])/i.test(e.textContent ?? ''));
        const layout = { dpr: window.devicePixelRatio, cardA: c(card), A: c(nav('A')), B: c(nav('B')) };
        void call('log_js', { level: 'info', message: `E2E ${JSON.stringify(layout)}` }).catch(() => undefined);
      }, 1000);
    })
    .catch(() => undefined);
}

/** Arrastrar una carpeta de la barra lateral: a otra carpeta de Krea (mover) o a otro programa. */
export function dragFolder(id: number) {
  const c = cats.find((x) => x.id === id);
  if (!c?.path) return;
  void startSystemDrag([c.path], { kind: 'folder', id }).catch(reportDragError);
}

function reportDragError(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  console.error('arrastre', err);
  void call('log_js', { level: 'error', message: `arrastre: ${message}` }).catch(() => undefined);
  window.dispatchEvent(new CustomEvent('krea-drag-error', { detail: message }));
}

// ---------------------------------------------------------------- API

const unsupported = (what: string) => new Error(`${what} todavía no está en Krea 2. Llegará en una próxima versión.`);

const api: KreaApi = {
  library: {
    async query(q) {
      const r = await call<{ groups: number[][]; total: number }>('library_query', { q: toCoreQuery(q), groupMaterials: false });
      return call<Asset[]>('library_get', { ids: r.groups.flat().slice(0, 2000) });
    },
    get: (ids) => call<Asset[]>('library_get', { ids }),
    material: (key) => call<Asset[]>('library_material', { key }),
    counts: () => call<LibraryCounts>('library_counts'),
    async update(id, patch) {
      const { categoryId, ...rest } = patch;
      if (categoryId !== undefined) await moveToFolder([id], categoryId);
      if (Object.keys(rest).length) return (await call<Asset[]>('library_update', { ids: [id], patch: rest }))[0] ?? null;
      return (await call<Asset[]>('library_get', { ids: [id] }))[0] ?? null;
    },
    setTags: async (id, tags) => (await call<Asset[]>('library_set_tags', { id, tags }))[0] ?? null,
    async bulkEdit(b) {
      if (b.categoryId !== undefined) await moveToFolder(b.ids, b.categoryId);
      await call('library_bulk', { ids: b.ids, addTags: b.addTags ?? [], removeTags: b.removeTags ?? [], favorite: b.favorite ?? null });
    },
    async remove(ids) {
      const r = await v2.trash(ids);
      return r.done;
    },
    async trashFiles(ids) {
      const r = await v2.trash(ids);
      return { trashed: r.done, failed: r.failed.map((f) => ({ path: f.path, reason: f.message })), cancelled: false };
    },
    reanalyze: (ids) => call('library_reanalyze', { ids }),
    reportClientMeta: (id, m) => call('library_client_meta', { id, duration: m.duration ?? null, width: m.width ?? null, height: m.height ?? null }),
    moveToFolder: async (ids, folderId) => {
      await moveToFolder(ids, folderId);
    },
  },
  metadata: {
    read: async () => ({
      format: '',
      editable: false,
      reason: 'La edición de etiquetas dentro del archivo (título, artista, portada…) todavía no está en Krea 2.',
      fields: [],
      values: {},
      other: [],
      cover: { supported: false, present: false },
    }),
    save: async () => ({ ok: false, error: unsupported('Editar metadatos del archivo').message }),
    restore: async () => ({ ok: false, error: unsupported('Restaurar metadatos').message }),
  },
  sync: {
    run: () => call<SyncSummary>('sync_run'),
    roots: async () => (await v2.roots()).map(rootToSync),
    async addRoot() {
      const dir = await openDialog({ directory: true, multiple: false, title: 'Elige una carpeta para Krea' });
      if (typeof dir === 'string') await v2.addRoot(dir);
      return (await v2.roots()).map(rootToSync);
    },
    async removeRoot(id) {
      await v2.removeRoot(id);
      return (await v2.roots()).map(rootToSync);
    },
    setImportNew: async () => (await v2.roots()).map(rootToSync),
    onResult: (cb) => on<SyncSummary>('krea://sync-result', cb),
    onState: (cb) => on<{ running: boolean }>('krea://sync-state', cb),
  },
  ui: {
    get: () => kvJson<UiPrefsDto>('ui', { viewByFolder: {}, lastNav: null, sort: null, dir: null, expanded: [] }),
    async set(patch) {
      const cur = await kvJson<UiPrefsDto>('ui', { viewByFolder: {}, lastNav: null, sort: null, dir: null, expanded: [] });
      const viewByFolder = { ...cur.viewByFolder };
      for (const [k, v] of Object.entries(patch.viewByFolder ?? {})) {
        if (v === null) delete viewByFolder[k];
        else viewByFolder[k] = v;
      }
      const next: UiPrefsDto = { ...cur, ...patch, viewByFolder };
      await v2.kvSet('ui', JSON.stringify(next));
      return next;
    },
  },
  music: {
    suggestions: async () => [],
    accept: async () => undefined,
    reject: async () => undefined,
    analyze: async () => undefined,
    organize: async () => {
      throw unsupported('La organización automática por ambiente');
    },
    cancelOrganize: async () => false,
    queue: async () => ({ pending: 0 }),
    setMood: async () => null,
    onOrganizeProgress: () => () => undefined,
    onQueue: () => () => undefined,
  },
  categories: {
    list: refreshCats,
    create: (name, _color, section, parentId) => call<number>('folder_create', { parentId: parentId ?? null, name, section: section ?? null }),
    move: async (id, parentId) => {
      await call('folder_reorder', { id, parentId, beforeId: null });
    },
    reorder: async (id, parentId, beforeId) => {
      await call('folder_reorder', { id, parentId, beforeId });
    },
    async path(id) {
      const list = cats.length ? cats : await refreshCats();
      const out: { id: number; name: string }[] = [];
      let cur = list.find((c) => c.id === id);
      while (cur) {
        out.unshift({ id: cur.id, name: cur.name });
        cur = cur.parentId === null ? undefined : list.find((c) => c.id === cur!.parentId);
      }
      return out;
    },
    rename: (id, name) => call('folder_rename', { id, name }),
    recolor: (id, color) => call('folder_style', { id, color, chroma: null }),
    setChroma: (id, onv) => call('folder_style', { id, color: null, chroma: onv }),
    remove: async (id) => {
      await call('folder_trash', { id });
    },
  },
  tags: {
    list: () => call<TagInfo[]>('tags_list'),
    rename: (oldName, newName) => call('tag_rename', { oldName, newName }),
    remove: (name) => call('tag_remove', { name }),
  },
  collections: {
    list: async () => (await call<{ id: number; name: string; count: number }[]>('collections_list')).map((c): Collection => ({ ...c, createdAt: 0 })),
    create: (name, assetIds) => call<number>('collection_create', { name, ids: assetIds ?? [] }),
    rename: (id, name) => call('collection_rename', { id, name }),
    remove: (id) => call('collection_remove', { id }),
    addItems: (id, assetIds) => call('collection_add', { id, ids: assetIds }),
    removeItems: (id, assetIds) => call('collection_remove_items', { id, ids: assetIds }),
  },
  importer: {
    async pickFiles() {
      const r = await openDialog({ multiple: true, title: 'Elige archivos para añadir a Krea' });
      return Array.isArray(r) ? r : r ? [r] : [];
    },
    async pickFolders() {
      const r = await openDialog({ directory: true, multiple: true, title: 'Elige carpetas para añadir a Krea' });
      return Array.isArray(r) ? r : r ? [r] : [];
    },
    pathsForFiles: (files) => (files.length ? lastDropPaths.slice() : []),
    start: (opts: ImportOptions) => call<string>('import_start', { opts: { ...opts, mode: opts.mode === 'move' ? 'move' : 'copy', preserveStructure: opts.preserveStructure ?? true } }),
    cancel: (jobId) => call<boolean>('fs_cancel', { job: jobId }),
    onProgress: (cb) => on<ImportProgress>('krea://import-progress', (p) => cb({ ...p, mode: (p.mode as string) === 'move' ? 'reference' : 'copy' })),
  },
  media: {
    waveform: (id) => call<number[] | null>('media_waveform', { id }),
    prioritize: (id) => call('media_prioritize', { ids: [id] }),
    async makeProxy(id) {
      try {
        await call('media_make_proxy', { id });
        return { ok: true };
      } catch (e) {
        return { ok: false, error: (e as Error).message };
      }
    },
    cancelProxy: (id) => call('media_cancel_proxy', { id }),
    saveThumbnail: (id, dataUrl) => call('media_save_thumbnail', { id, dataUrl }),
    onProxyProgress: (cb) => on<{ id: number; fraction: number }>('krea://proxy-progress', cb),
  },
  files: {
    async openExternal(id) {
      try {
        await call('files_open', { id });
        return { ok: true };
      } catch (e) {
        return { ok: false, error: (e as Error).message };
      }
    },
    showInFolder: (id) => call('files_reveal', { id, path: null }),
    async copyPaths(ids) {
      const paths = await v2.paths(ids);
      await navigator.clipboard.writeText(paths.join('\r\n'));
      return paths.length;
    },
    startDrag(ids, withDependencies) {
      void (async () => {
        const check = await call<{ files: string[]; unavailable: { id: number; name: string; reason: string }[] }>('files_drag_check', { ids, withDependencies: !!withDependencies, markUsed: false });
        if (check.unavailable.length) dragSkippedListeners.forEach((l) => l(check.unavailable));
        if (!check.files.length) return;
        // Soltado en otro programa (Premiere, DaVinci…) = «usado»; soltado en una carpeta de Krea = mover.
        await startSystemDrag(check.files, { kind: 'assets', ids }, () => {
          void call('files_drag_check', { ids, withDependencies: false, markUsed: true }).catch(() => undefined);
        });
      })().catch(reportDragError);
    },
    dragCheck: (ids, withDependencies) => call('files_drag_check', { ids, withDependencies: !!withDependencies }),
    onDragSkipped: (cb) => {
      dragSkippedListeners.add(cb);
      return () => dragSkippedListeners.delete(cb);
    },
    dependencies: (id) => call('files_dependencies', { id }),
    async exportWithDependencies(id) {
      const dest = await openDialog({ directory: true, title: 'Copiar el modelo con sus archivos a…' });
      if (typeof dest !== 'string') return null;
      return call('files_export_with_deps', { id, dest });
    },
    checkMissing: () => call<number>('files_check_missing'),
    relocate: async () => ({
      ok: false,
      error: 'En Krea 2 no hace falta relocalizar: pon el archivo en cualquier carpeta de tu biblioteca y Krea lo reconoce solo, con sus etiquetas y favoritos.',
    }),
    relocateFolder: async () => null,
    async exportToFolder(ids) {
      const dest = await openDialog({ directory: true, title: 'Copiar a la carpeta…' });
      if (typeof dest !== 'string') return null;
      const r = await call<{ done: number; failed: { path: string; message: string }[]; results: string[] }>('files_export', { ids, dest });
      return { folder: dest, copied: r.results.map((to) => ({ from: '', to })), failed: r.failed.map((f) => ({ path: f.path, reason: f.message })) };
    },
  },
  tray: {
    get: async () => {
      const raw = await v2.kvGet('tray');
      return raw ? (JSON.parse(raw) as number[]) : [];
    },
    set: (ids) => v2.kvSet('tray', JSON.stringify(ids)),
  },
  settings: {
    get: getSettings,
    async set(patch) {
      const cur = await kvJson<AppSettings>('settings', DEFAULT_SETTINGS);
      const next = { ...cur, ...patch };
      await v2.kvSet('settings', JSON.stringify(next));
      if (patch.autoSync !== undefined) await v2.setSyncEnabled(patch.autoSync);
      if (patch.ffmpegPath) await call('tools_set', { kind: 'ffmpeg', path: patch.ffmpegPath });
      if (patch.ffprobePath) await call('tools_set', { kind: 'ffprobe', path: patch.ffprobePath });
      return getSettings();
    },
    pickBrandImage: async () => {
      throw unsupported('Personalizar el logotipo');
    },
    clearBrandImage: getSettings,
    async pickManagedDir() {
      const dir = await openDialog({ directory: true, title: 'Carpeta de tu biblioteca' });
      if (typeof dir === 'string') await v2.addRoot(dir);
      return getSettings();
    },
    async pickTool(kind) {
      const f = await openDialog({ multiple: false, title: kind === 'ffmpeg' ? 'Elige ffmpeg.exe' : 'Elige ffprobe.exe' });
      if (typeof f === 'string') await call('tools_set', { kind, path: f });
      return getSettings();
    },
  },
  cache: {
    info: () => call('cache_info'),
    clear: (kind) => call('cache_clear', { kind }),
  },
  backup: {
    config: async (): Promise<BackupConfig> => ({ enabled: true, frequency: 'daily', keep: 10, folder: 'Documentos\\Krea\\Copias de seguridad', includeMedia: false }),
    setConfig: async () => api.backup.config(),
    pickFolder: async () => api.backup.config(),
    status: async (): Promise<BackupStatus> => {
      const list = await call<{ path: string; createdAt: number }[]>('backup_list');
      const last = list[0];
      return { lastAttempt: last?.createdAt ?? null, lastSuccess: last?.createdAt ?? null, ok: last ? true : null, message: null, lastFolder: last?.path ?? null, lastKind: last ? 'auto' : null };
    },
    list: async (): Promise<BackupEntry[]> =>
      (await call<{ path: string; createdAt: number; size: number }[]>('backup_list')).map((b) => ({
        folder: b.path,
        name: b.path.split(/[\\/]/).pop() ?? b.path,
        kind: b.path.includes('-manual-') ? 'manual' : 'auto',
        createdAt: new Date(b.createdAt).toISOString(),
        appVersion: '2',
        schemaVersion: 1,
        includesMedia: false,
        assets: 0,
        note: 'Catálogo de Krea 2 (etiquetas, favoritos, notas, colecciones). Tus archivos siguen en sus carpetas.',
      })),
    async runNow() {
      await call('backup_run');
      return api.backup.status();
    },
    openFolder: () => call('backup_open'),
    restoreFrom: async () => ({ ok: false, error: 'Para restaurar una copia: cierra Krea y sustituye %APPDATA%\\Krea\\v2\\krea2.sqlite por la copia (ver docs/USO.md).' }),
    restorePick: async () => ({ ok: false, error: 'Para restaurar una copia: cierra Krea y sustituye %APPDATA%\\Krea\\v2\\krea2.sqlite por la copia (ver docs/USO.md).' }),
    prepareDowngrade: async () => ({ ok: false, error: 'Krea 1.x sigue usando su propio catálogo, que Krea 2 nunca modifica: puedes volver a abrirla sin preparar nada.' }),
    onStatus: () => () => undefined,
  },
  app: {
    async info() {
      const i = await call<AppInfo & { rootFolderId: number | null }>('app_info');
      rootFolderId = i.rootFolderId;
      return i;
    },
    startupError: async () => null,
    mediaBase: async () => ({ base: KREA_BASE, token: '' }),
    gpu: async () => ({ motor: 'WebView2 (Tauri 2)' }),
    async consumeUpdateNotice() {
      const version = await getVersion();
      const seen = await v2.kvGet('lastVersionSeen');
      if (seen === version) return null;
      await v2.kvSet('lastVersionSeen', version);
      return seen ? { from: seen, to: version, migrated: false } : null;
    },
    openDataFolder: () => call<string>('app_open_data_folder'),
    relaunch: () => relaunch(),
    onMainError: (cb) => on<{ notices: { level: string; text: string }[] }>('krea://change', (c) => c.notices.filter((n) => n.level === 'error').forEach((n) => cb(n.text))),
    onChanged: (cb) =>
      on<{ roots: boolean; tree: number[]; folders: number[]; assets: number[] }>('krea://change', (c) => {
        const reason: ChangeReason | null = c.roots || c.tree.length ? 'all' : c.folders.length ? 'assets' : null;
        if (reason) {
          if (reason === 'all') void refreshCats().catch(() => undefined);
          cb(reason);
        }
      }),
    onAssetsUpdated: (cb) => on<{ assets: number[]; folders: number[] }>('krea://change', (c) => c.assets.length && !c.folders.length && cb(c.assets)),
  },
};

function rootToSync(r: RootDto): SyncRoot {
  return { id: r.id, path: r.path, importNew: true, available: r.available, watching: r.watching };
}

/** Mover recursos a una carpeta = moverlos de verdad en el disco (sin sobrescribir nunca). */
async function moveToFolder(ids: number[], folderId: number | null) {
  const paths = await v2.paths(ids);
  const conflicts = await v2.plan(paths, folderId ?? rootFolderId);
  const r = await v2.transfer(paths, folderId ?? rootFolderId, 'move', conflicts.length ? 'rename' : 'ask');
  lastMoveReport = r;
  if (r.failed.length && !r.done) throw new Error(r.failed[0].message);
}

/** Último informe de «mover» (para ofrecer «Deshacer» en el aviso). */
export let lastMoveReport: import('./lib/v2').OpReport | null = null;

window.krea = api;
installE2eProbe();
installDropBridge();
installDragOutBridge();
// Datos iniciales que la API necesita (raíz única y carpetas).
void api.app.info().catch(() => undefined);
void refreshCats().catch(() => undefined);

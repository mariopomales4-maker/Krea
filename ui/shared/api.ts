// Contrato de la API que el preload expone a la interfaz como window.krea.
// Cada método corresponde a un canal IPC validado en el proceso principal (src/main/ipc.ts).
import type {
  AppInfo,
  AppSettings,
  BackupConfig,
  BackupEntry,
  BackupStatus,
  MusicSuggestion,
  SyncRoot,
  MetadataInfo,
  MetadataSaveRequest,
  MetadataSaveResult,
  SyncSummary,
  MusicQueueState,
  OrganizeOptions,
  OrganizeProgress,
  Asset,
  AssetPatch,
  BackupResult,
  BulkEdit,
  CacheInfo,
  Category,
  CategorySection,
  ChangeReason,
  Collection,
  DependencyInfo,
  DragCheck,
  ExportResult,
  ImportOptions,
  ImportProgress,
  LibraryCounts,
  LibraryQuery,
  RelocateResult,
  TagInfo,
} from './types';

export type Unsubscribe = () => void;

export interface UiPrefsDto {
  viewByFolder: Record<string, 'grid' | 'list'>;
  lastNav: { view: string; categoryId?: number | null; collectionId?: number; section?: string } | null;
  sort: string | null;
  dir: 'asc' | 'desc' | null;
  expanded: number[];
}

export interface KreaApi {
  library: {
    query(q: LibraryQuery): Promise<Asset[]>;
    get(ids: number[]): Promise<Asset[]>;
    material(key: string): Promise<Asset[]>;
    counts(): Promise<LibraryCounts>;
    update(id: number, patch: AssetPatch): Promise<Asset | null>;
    setTags(id: number, tags: string[]): Promise<Asset | null>;
    bulkEdit(b: BulkEdit): Promise<void>;
    remove(ids: number[]): Promise<number>;
    trashFiles(ids: number[]): Promise<{ trashed: number; failed: { path: string; reason: string }[]; cancelled: boolean }>;
    reanalyze(ids: number[]): Promise<void>;
    reportClientMeta(id: number, meta: { duration?: number; width?: number; height?: number }): Promise<void>;
    /** Organiza en Krea (no mueve archivos del disco). null = sin categoría. */
    moveToFolder(ids: number[], folderId: number | null): Promise<void>;
  };
  metadata: {
    /** Metadatos reales del archivo y qué campos admite su formato. */
    read(id: number): Promise<MetadataInfo>;
    save(req: MetadataSaveRequest): Promise<MetadataSaveResult>;
    /** Devuelve el archivo a como estaba antes de una edición. */
    restore(id: number, backupId: number): Promise<MetadataSaveResult>;
  };
  sync: {
    run(): Promise<SyncSummary>;
    roots(): Promise<SyncRoot[]>;
    addRoot(): Promise<SyncRoot[]>;
    removeRoot(id: number): Promise<SyncRoot[]>;
    setImportNew(id: number, v: boolean): Promise<SyncRoot[]>;
    onResult(cb: (r: SyncSummary) => void): Unsubscribe;
    onState(cb: (s: { running: boolean }) => void): Unsubscribe;
  };
  ui: {
    get(): Promise<UiPrefsDto>;
    set(patch: Partial<Omit<UiPrefsDto, 'viewByFolder'>> & { viewByFolder?: Record<string, 'grid' | 'list' | null> }): Promise<UiPrefsDto>;
  };
  music: {
    suggestions(id: number): Promise<MusicSuggestion[]>;
    accept(suggestionId: number): Promise<void>;
    reject(suggestionId: number): Promise<void>;
    analyze(ids: number[]): Promise<void>;
    organize(opts: OrganizeOptions): Promise<string>;
    cancelOrganize(jobId: string): Promise<boolean>;
    queue(): Promise<MusicQueueState>;
    /** 'auto' = que Krea decida; o un ambiente / "Sin clasificar" (corrección manual que se respeta). */
    setMood(id: number, value: string): Promise<Asset | null>;
    onOrganizeProgress(cb: (p: OrganizeProgress) => void): Unsubscribe;
    onQueue(cb: (q: MusicQueueState) => void): Unsubscribe;
  };
  categories: {
    list(): Promise<Category[]>;
    create(name: string, color?: string, section?: CategorySection, parentId?: number | null): Promise<number>;
    move(id: number, parentId: number | null): Promise<void>;
    /** Coloca la carpeta dentro de parentId (null = principal), antes de beforeId (null = al final). */
    reorder(id: number, parentId: number | null, beforeId: number | null, section?: CategorySection): Promise<void>;
    path(id: number): Promise<{ id: number; name: string }[]>;
    rename(id: number, name: string): Promise<void>;
    recolor(id: number, color: string): Promise<void>;
    setChroma(id: number, on: boolean): Promise<void>;
    remove(id: number): Promise<void>;
  };
  tags: {
    list(): Promise<TagInfo[]>;
    rename(oldName: string, newName: string): Promise<void>;
    remove(name: string): Promise<void>;
  };
  collections: {
    list(): Promise<Collection[]>;
    create(name: string, assetIds?: number[]): Promise<number>;
    rename(id: number, name: string): Promise<void>;
    remove(id: number): Promise<void>;
    addItems(id: number, assetIds: number[]): Promise<void>;
    removeItems(id: number, assetIds: number[]): Promise<void>;
  };
  importer: {
    pickFiles(): Promise<string[]>;
    pickFolders(): Promise<string[]>;
    pathsForFiles(files: File[]): string[];
    start(opts: ImportOptions): Promise<string>;
    cancel(jobId: string): Promise<boolean>;
    onProgress(cb: (p: ImportProgress) => void): Unsubscribe;
  };
  media: {
    waveform(id: number): Promise<number[] | null>;
    prioritize(id: number): Promise<void>;
    makeProxy(id: number): Promise<{ ok: boolean; error?: string }>;
    cancelProxy(id: number): Promise<void>;
    saveThumbnail(id: number, pngDataUrl: string): Promise<void>;
    onProxyProgress(cb: (p: { id: number; fraction: number }) => void): Unsubscribe;
  };
  files: {
    openExternal(id: number): Promise<{ ok: boolean; error?: string }>;
    showInFolder(id: number): Promise<void>;
    copyPaths(ids: number[]): Promise<number>;
    /** Arrastre nativo de los archivos reales. withDependencies incluye .bin/.mtl/texturas de los modelos. */
    startDrag(ids: number[], withDependencies?: boolean): void;
    dragCheck(ids: number[], withDependencies?: boolean): Promise<DragCheck>;
    onDragSkipped(cb: (items: DragCheck['unavailable']) => void): Unsubscribe;
    dependencies(id: number): Promise<DependencyInfo | null>;
    exportWithDependencies(id: number): Promise<ExportResult | null>;
    checkMissing(): Promise<number>;
    relocate(id: number): Promise<{ ok: boolean; cancelled?: boolean; sizeMatches?: boolean; error?: string }>;
    relocateFolder(): Promise<RelocateResult | null>;
    exportToFolder(ids: number[]): Promise<ExportResult | null>;
  };
  tray: {
    get(): Promise<number[]>;
    set(ids: number[]): Promise<void>;
  };
  settings: {
    get(): Promise<AppSettings>;
    set(patch: Partial<Omit<AppSettings, 'brand'>>): Promise<AppSettings>;
    pickBrandImage(kind: 'logo' | 'avatar' | 'banner'): Promise<AppSettings>;
    clearBrandImage(kind: 'logo' | 'avatar' | 'banner'): Promise<AppSettings>;
    pickManagedDir(): Promise<AppSettings>;
    pickTool(kind: 'ffmpeg' | 'ffprobe'): Promise<AppSettings>;
  };
  cache: {
    info(): Promise<CacheInfo>;
    clear(kind: 'thumbs' | 'waveforms' | 'proxies'): Promise<CacheInfo>;
  };
  backup: {
    config(): Promise<BackupConfig>;
    setConfig(patch: Partial<Omit<BackupConfig, 'folder'>>): Promise<BackupConfig>;
    pickFolder(): Promise<BackupConfig>;
    status(): Promise<BackupStatus>;
    list(): Promise<BackupEntry[]>;
    runNow(): Promise<BackupStatus>;
    openFolder(folder?: string): Promise<void>;
    restoreFrom(folder: string): Promise<{ ok: boolean; cancelled?: boolean; error?: string }>;
    restorePick(): Promise<{ ok: boolean; cancelled?: boolean; error?: string }>;
    prepareDowngrade(folder: string): Promise<{ ok: boolean; cancelled?: boolean; error?: string }>;
    onStatus(cb: (s: BackupStatus) => void): Unsubscribe;
  };
  app: {
    info(): Promise<AppInfo>;
    /** Error de arranque (null si Krea inició bien). */
    /** Servidor local de medios (audio/vídeo con saltos fiables). null si no se pudo iniciar. */
    mediaBase(): Promise<{ base: string; token: string } | null>;
    /** Estado de la GPU (decodificación de vídeo, composición, WebGL…) para el diagnóstico de reproducción. */
    gpu(): Promise<Record<string, string>>;
    /** Aviso de actualización (una vez por versión); null si no hay nada que anunciar. */
    consumeUpdateNotice(): Promise<{ from: string | null; to: string; migrated: boolean } | null>;
    startupError(): Promise<{ title: string; message: string; detail: string; dataDir: string } | null>;
    openDataFolder(): Promise<string>;
    relaunch(): Promise<void>;
    onMainError(cb: (message: string) => void): Unsubscribe;
    onChanged(cb: (reason: ChangeReason, ids?: number[]) => void): Unsubscribe;
    onAssetsUpdated(cb: (ids: number[]) => void): Unsubscribe;
  };
}

declare global {
  interface Window {
    krea: KreaApi;
  }
}

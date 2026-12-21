// Tipos compartidos entre el proceso principal, el preload y la interfaz.
// No importar nada de Node ni de Electron aquí.

export type AssetKind = 'video' | 'audio' | 'image' | 'model' | 'other';

/** Función de un mapa dentro de un material PBR. */
export type MapRole =
  | 'basecolor'
  | 'normal'
  | 'roughness'
  | 'metallic'
  | 'displacement'
  | 'ao'
  | 'opacity'
  | 'emissive'
  | 'specular'
  | 'gloss'
  | 'packed';
export type MetaStatus = 'pending' | 'ok' | 'error';

export interface Asset {
  id: number;
  path: string;
  managed: boolean; // true si es una copia dentro de la carpeta administrada
  displayName: string;
  fileName: string;
  ext: string;
  kind: AssetKind;
  categoryId: number | null;
  size: number;
  mtimeMs: number;
  quickHash: string | null;
  duration: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  format: string | null;
  pixFmt: string | null;
  hasAudio: boolean;
  hasAlpha: boolean;
  favorite: boolean;
  notes: string;
  source: string;
  license: string;
  attribution: string;
  importedAt: number;
  lastUsedAt: number | null;
  useCount: number;
  missing: boolean;
  metaStatus: MetaStatus;
  metaError: string | null;
  thumbRev: number; // se incrementa cada vez que se regenera (evita caché del navegador)
  hasThumb: boolean;
  hasWaveform: boolean;
  hasProxy: boolean;
  tags: string[];
  duplicateCount: number; // otros recursos con el mismo contenido
  materialKey: string | null; // carpeta + nombre base: agrupa los mapas de un mismo material
  mapRole: MapRole | null;
  musicStatus: MusicStatus;
  musicInfo: MusicInfo | null;
  categoryAuto: boolean; // la carpeta la eligió Krea
  moodManual: boolean; // el usuario corrigió la carpeta/ambiente: Krea no la cambia
  moodAuto: string | null; // ambiente asignado por Krea
}

export const MOOD_NAMES = [
  'Alegre', 'Eufórica', 'Divertida', 'Triste', 'Melancólica', 'Nostálgica', 'Relajante', 'Tranquila', 'Romántica',
  'Esperanzadora', 'Inspiradora', 'Épica', 'Heroica', 'Dramática', 'Energética', 'Agresiva', 'Misteriosa', 'Suspenso',
  'Tensión', 'Terror', 'Oscura',
] as const;
export const MOOD_UNCLASSIFIED = 'Sin clasificar';

export const SFX_TYPE_NAMES = [
  'Impactos', 'Explosiones', 'Transiciones y whooshes', 'Interfaz y clics', 'Notificaciones', 'Pasos', 'Naturaleza',
  'Animales', 'Ambiente', 'Máquinas', 'Vehículos', 'Voces', 'Sonidos de caricatura',
] as const;

export interface OrganizeOptions {
  /** También canciones de más de 1 minuto que estén fuera de Música. */
  includeOtherCategories: boolean;
  /** Qué organizar (por defecto, solo música). */
  scope?: 'music' | 'sfx' | 'both';
  /** Volver a analizar lo ya analizado (p. ej. tras ampliar los ambientes). Nunca toca las correcciones manuales. */
  reanalyze?: boolean;
}

export interface MusicQueueState {
  pending: number; // canciones esperando análisis
}

export interface OrganizeProgress {
  jobId: string;
  phase: 'running' | 'done' | 'cancelled' | 'error';
  total: number;
  processed: number;
  moved: number;
  unchanged: number;
  skippedManual: number;
  byMood: Record<string, number>;
  current?: string;
  message?: string;
}

export type MusicStatus = 'none' | 'pending' | 'done' | 'error';

export interface MusicInfo {
  bpm: number | null;
  rmsDb: number;
  dynamicRangeDb: number;
  centroidHz: number;
  analyzedSeconds: number;
  error?: string;
  tags?: { genre?: string; title?: string; artist?: string };
  mood?: { value: string; confidence: number; reason: string; key?: string | null; family?: string | null; secondary?: string[] };
  sfx?: { type: string; confidence: number; reason: string; emotions: string[] };
}

export interface MusicSuggestion {
  id: number;
  kind: 'genre' | 'mood' | 'energy' | 'vocals';
  value: string;
  source: 'metadatos' | 'nombre' | 'audio';
  confidence: number;
  status: 'suggested' | 'accepted' | 'rejected';
}

export type AssetPatch = Partial<
  Pick<Asset, 'displayName' | 'categoryId' | 'favorite' | 'notes' | 'source' | 'license' | 'attribution'>
>;

export type LibraryView = 'all' | 'favorites' | 'recent' | 'duplicates' | 'missing';
export type SortKey = 'name' | 'imported' | 'duration' | 'recent' | 'size';

export interface LibraryQuery {
  view?: LibraryView;
  text?: string;
  kinds?: AssetKind[];
  categoryId?: number | null; // null = sin categoría; undefined = todas
  includeSubfolders?: boolean; // con categoryId: incluir también el contenido de las subcarpetas
  tag?: string;
  collectionId?: number;
  minDuration?: number;
  maxDuration?: number;
  minHeight?: number;
  importedWithinDays?: number;
  section?: CategorySection; // limita a categorías de una sección
  sort?: SortKey;
  dir?: 'asc' | 'desc';
}

export type CategorySection = 'media' | '3d';

export interface Category {
  id: number;
  name: string;
  color: string;
  sort: number;
  parentId: number | null; // null = carpeta principal; si no, subcarpeta
  depth: number;
  ownCount: number; // recursos directamente en esta carpeta
  count: number; // incluye subcarpetas
  section: CategorySection;
  chroma: boolean; // efectivo: propio o heredado de la carpeta principal
  ownChroma: boolean;
  /** Krea 2: carpeta real en el disco. */
  path?: string;
  rootId?: number;
  /** Krea 2: carpeta que el usuario añadió a Krea (se queda donde está en su PC). */
  isRoot?: boolean;
}

export interface Collection {
  id: number;
  name: string;
  createdAt: number;
  count: number;
}

export interface TagInfo {
  name: string;
  count: number;
}

export interface LibraryCounts {
  all: number;
  favorites: number;
  recent: number;
  duplicates: number;
  missing: number;
  uncategorized: number;
}

export interface BulkEdit {
  ids: number[];
  categoryId?: number | null;
  addTags?: string[];
  removeTags?: string[];
  favorite?: boolean;
}

// ---------- Importación ----------

/** reference: las carpetas se añaden tal cual (los archivos sueltos se copian); copy / move: a una carpeta de Krea. */
export type ImportMode = 'reference' | 'copy' | 'move';

export interface ImportOptions {
  paths: string[];
  mode: ImportMode;
  skipDuplicates: boolean;
  categoryId?: number | null; // si se indica, fuerza la categoría
  /** Con una carpeta de destino: recrea dentro de ella las subcarpetas de lo importado. */
  preserveStructure?: boolean;
  /** Importación de la sincronización con el disco: sin panel de progreso (un solo aviso resumen). */
  silent?: boolean;
}

export type ImportItemStatus =
  | 'imported'
  | 'duplicate' // importado, pero ya había otro con el mismo contenido
  | 'skipped-duplicate'
  | 'already' // la ruta ya estaba en la biblioteca
  | 'ignored' // archivos de sistema (Thumbs.db, desktop.ini…)
  | 'error';

export interface ImportItemResult {
  path: string;
  status: ImportItemStatus;
  message?: string;
  assetId?: number;
}

export type ImportPhase = 'scanning' | 'importing' | 'done' | 'cancelled' | 'error';

export interface ImportProgress {
  jobId: string;
  phase: ImportPhase;
  mode: ImportMode;
  total: number;
  processed: number;
  imported: number;
  duplicates: number;
  skipped: number;
  errors: number;
  currentPath?: string;
  results: ImportItemResult[]; // solo se envía completo al final
  message?: string;
  silent?: boolean;
}

// ---------- Ajustes ----------

export interface BrandAssets {
  logo: string | null; // nombre de archivo dentro de la carpeta branding
  avatar: string | null;
  banner: string | null;
  rev: number;
}

export interface AppSettings {
  accentColor: string;
  accentColor2: string;
  managedDir: string;
  importMode: ImportMode;
  skipDuplicates: boolean;
  gridSize: number;
  viewMode: 'grid' | 'list';
  groupMaterials: boolean;
  ffmpegPath: string;
  ffprobePath: string;
  showPrAccents: boolean;
  welcomeSeen: boolean;
  autoOrganizeMusic: boolean; // al importar canciones, colocarlas en subcarpetas de Música por ambiente
  autoSync: boolean; // vigilar las carpetas sincronizadas y reflejar los cambios del Explorador
  hoverPreview: boolean; // reproducir (sin sonido) la previsualización de un vídeo al pasar el cursor
  brand: BrandAssets;
}

export interface CacheInfo {
  thumbs: number;
  waveforms: number;
  proxies: number;
  dir: string;
}

export interface AppInfo {
  version: string;
  userData: string;
  dbPath: string;
  ffmpeg: { path: string | null; ok: boolean; version?: string };
  ffprobe: { path: string | null; ok: boolean };
  platform: string;
  schemaVersion: number;
  migration: { from: number; to: number; backupFolder: string | null } | null;
}

export type BackupFrequency = 'close' | '6h' | 'daily' | 'weekly';
export interface BackupConfig {
  enabled: boolean;
  frequency: BackupFrequency;
  keep: number;
  folder: string;
  includeMedia: boolean;
}
export interface BackupStatus {
  lastAttempt: number | null;
  lastSuccess: number | null;
  ok: boolean | null;
  message: string | null;
  lastFolder: string | null;
  lastKind: 'manual' | 'auto' | 'pre-update' | 'pre-restore' | null;
}
export interface BackupEntry {
  folder: string;
  name: string;
  kind: 'manual' | 'auto' | 'pre-update' | 'pre-restore';
  createdAt: string;
  appVersion: string;
  schemaVersion: number;
  includesMedia: boolean;
  assets: number;
  note: string;
}

export interface ExportResult {
  folder: string;
  copied: { from: string; to: string }[];
  failed: { path: string; reason: string }[];
}

export interface RelocateResult {
  fixed: number;
  notFound: number;
}

export interface BackupResult {
  folder: string;
  includesMedia: boolean;
  assets: number;
  mediaFiles: number;
}

export interface DependencyInfo {
  main: string;
  files: { rel: string; path: string; exists: boolean }[];
  outside: string[]; // referencias fuera de la carpeta del modelo (no se incluyen)
  note?: string;
}

export interface DragCheck {
  files: string[];
  unavailable: { id: number; name: string; reason: string }[];
}

export type ChangeReason = 'assets' | 'categories' | 'collections' | 'tags' | 'all';

export interface SyncRoot {
  id: number;
  path: string;
  importNew: boolean | null;
  available: boolean;
  watching: boolean;
}

export interface SyncSummary {
  kind: 'manual' | 'auto';
  scannedRoots: number;
  unavailableRoots: string[];
  moved: number;
  renamed: number;
  added: number;
  missing: number;
  reappeared: number;
  folderUpdates: number;
  errors: string[];
}

// --- Metadatos reales del archivo (1.5) ---
export type MetaField = 'title' | 'artist' | 'album' | 'album_artist' | 'genre' | 'date' | 'track' | 'disc' | 'composer' | 'comment' | 'copyright' | 'description';

export interface MetadataInfo {
  /** Formato tal como se muestra al usuario (p. ej. "MP3 (ID3v2.3)") */
  format: string;
  editable: boolean;
  /** Por qué no se puede editar (si editable = false) */
  reason: string | null;
  /** Campos que este formato puede guardar */
  fields: MetaField[];
  values: Partial<Record<MetaField, string>>;
  /** Otras etiquetas del archivo (se conservan siempre al guardar) */
  other: { key: string; value: string }[];
  cover: { supported: boolean; present: boolean; dataUrl?: string | null };
  backups?: { id: number; createdAt: number }[];
}

export interface MetadataSaveRequest {
  id: number;
  changes: Partial<Record<MetaField, string>>;
  /** 'pick' = la app pide la imagen con un diálogo; 'remove' = quitar portada */
  cover?: 'pick' | 'remove';
}

export interface MetadataSaveResult {
  ok: boolean;
  error?: string;
  written?: MetaField[];
  coverChanged?: boolean;
  warnings?: string[];
  cancelled?: boolean;
}

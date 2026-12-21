import { KREA_BASE } from './base';
import type { Asset, AssetKind, MapRole } from '../../shared/types';

/** Tamaño legible: 980 B · 12 KB · 3,4 MB · 1,25 GB (base 1024, como el Explorador de Windows). */
export function formatBytes(n: number): string {
  if (!n || n < 0) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  const v = n / 1024 ** i;
  const decimals = i <= 1 ? 0 : i === 2 ? (v < 100 ? 1 : 0) : 2;
  return `${v.toLocaleString('es', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })} ${u[i]}`;
}

/** Reloj de reproducción: 0:07 · 3:25 · 1:02:09. */
export function formatClock(s: number | null | undefined): string {
  if (s === null || s === undefined || !Number.isFinite(s) || s < 0) return '0:00';
  const t = Math.floor(s);
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = t % 60;
  const pad = (x: number) => String(x).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

export function formatDuration(s: number | null | undefined): string {
  if (s === null || s === undefined || !Number.isFinite(s)) return '—';
  const total = Math.max(0, s);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = Math.floor(total % 60);
  const pad = (x: number) => String(x).padStart(2, '0');
  if (h) return `${h}:${pad(m)}:${pad(sec)}`;
  if (total < 10) return `${m}:${pad(sec)}.${Math.floor((total % 1) * 10)}`;
  return `${m}:${pad(sec)}`;
}

export function formatDate(ms: number | null | undefined): string {
  if (!ms) return '—';
  return new Date(ms).toLocaleString('es-PR', { dateStyle: 'medium', timeStyle: 'short' });
}

export function formatShortDate(ms: number | null | undefined): string {
  if (!ms) return '—';
  return new Date(ms).toLocaleDateString('es-PR', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function resolutionLabel(a: Pick<Asset, 'width' | 'height'>): string {
  if (!a.width || !a.height) return '—';
  const p = Math.min(a.width, a.height);
  const tag = p >= 2160 ? '4K' : p >= 1440 ? '1440p' : p >= 1080 ? '1080p' : p >= 720 ? '720p' : `${p}p`;
  return `${a.width}×${a.height} (${tag})`;
}

export const KIND_LABEL: Record<AssetKind, string> = { video: 'Vídeo', audio: 'Audio', image: 'Imagen', model: 'Modelo 3D', other: 'Otro' };

/** Formatos 3D con vista previa interactiva en Krea. */
export const MODEL_PREVIEWABLE_EXT = new Set(['glb', 'gltf', 'obj', 'stl', 'ply']);

// Audio, vídeo e imágenes se piden al servidor local (HTTP con saltos estándar); si no está, a krea://.
let media: { base: string; token: string } | null = null;
export function setMediaBase(m: { base: string; token: string } | null): void {
  media = m;
}
export const mediaUrl = (a: Pick<Asset, 'id' | 'mtimeMs'>) =>
  media ? `${media.base}/m/${a.id}?k=${media.token}&v=${a.mtimeMs}` : `${KREA_BASE}/media/${a.id}?m=${a.mtimeMs}`;
/** Imágenes: no necesitan saltos, se leen siempre por el canal interno. */
export const imageUrl = (a: Pick<Asset, 'id' | 'mtimeMs'>) => `${KREA_BASE}/media/${a.id}?m=${a.mtimeMs}`;
export const proxyUrl = (a: Pick<Asset, 'id'>, rev = 0) =>
  media ? `${media.base}/p/${a.id}?k=${media.token}&r=${rev}` : `${KREA_BASE}/proxy/${a.id}?r=${rev}`;
export const thumbUrl = (a: Pick<Asset, 'id' | 'thumbRev'>) => `${KREA_BASE}/thumb/${a.id}?v=${a.thumbRev}`;
export const brandUrl = (kind: string, rev: number) => `${KREA_BASE}/brand/${kind}?r=${rev}`;

// Formatos que Chromium suele reproducir/mostrar sin proxy.
// Electron (Chromium con códecs propietarios): H.264/AAC/MP3 en MP4/MOV, VP8/VP9/AV1/Opus en WebM/MKV.
const PLAYABLE_VIDEO = new Set(['mp4', 'm4v', 'webm', 'mov', 'mkv']);
const PLAYABLE_AUDIO = new Set(['mp3', 'wav', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'flac']);
const BROWSER_IMAGE = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'avif', 'ico']);
export const likelyPlayable = (a: Asset) =>
  a.kind === 'video' ? PLAYABLE_VIDEO.has(a.ext) : a.kind === 'audio' ? PLAYABLE_AUDIO.has(a.ext) : a.kind === 'image' ? BROWSER_IMAGE.has(a.ext) : false;
export const browserImage = (ext: string) => BROWSER_IMAGE.has(ext);

export function errorMessage(err: unknown): string {
  const m = (err as Error)?.message ?? String(err);
  // Electron antepone "Error invoking remote method 'x': Error: "
  return m.replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '');
}

export const MAP_ROLE_LABEL: Record<MapRole, string> = {
  basecolor: 'Color base',
  normal: 'Normal',
  roughness: 'Rugosidad',
  metallic: 'Metallic',
  displacement: 'Desplazamiento',
  ao: 'Ambient occlusion',
  opacity: 'Opacidad',
  emissive: 'Emisión',
  specular: 'Especular',
  gloss: 'Brillo (gloss)',
  packed: 'Empaquetado AO/Rug./Metal',
};

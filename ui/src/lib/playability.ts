// Qué puede reproducir el reproductor integrado (Chromium dentro de Electron).
// Lista basada en los decodificadores de Chromium: H.264, VP8, VP9 (también con alfa), AV1, Theora;
// HEVC depende del equipo, así que se intenta. Los formatos de edición profesional (ProRes, Animation/QTRLE,
// PNG en MOV, DNxHD, CineForm…) no se pueden decodificar: para ellos Krea ofrece un proxy de vista previa
// (con transparencia si el vídeo la tiene) y el original se arrastra siempre sin cambios.
import type { Asset } from '../../shared/types';

const UNPLAYABLE_VIDEO = new Set([
  'prores', 'qtrle', 'png', 'dnxhd', 'cfhd', 'rawvideo', 'ffv1', 'huffyuv', 'ffvhuff', 'utvideo', 'v210', 'r210', 'v410',
  'dvvideo', 'mpeg2video', 'mpeg1video', 'wmv1', 'wmv2', 'wmv3', 'vc1', 'msmpeg4v2', 'msmpeg4v3', 'flv1', 'h263',
  'mjpeg', 'hap', 'cinepak', 'svq3', 'jpeg2000', 'dirac', 'magicyuv', 'sheervideo', 'tiff', 'targa', 'dxv', 'notchlc',
]);

const NAMES: Record<string, string> = {
  prores: 'Apple ProRes', qtrle: 'QuickTime Animation', png: 'PNG en MOV', dnxhd: 'Avid DNxHD/DNxHR', cfhd: 'GoPro CineForm',
  hap: 'HAP', mjpeg: 'Motion JPEG', mpeg2video: 'MPEG-2', rawvideo: 'vídeo sin comprimir', utvideo: 'Ut Video',
};

export function videoCodecUnsupported(a: Pick<Asset, 'kind' | 'videoCodec'>): boolean {
  return a.kind === 'video' && !!a.videoCodec && UNPLAYABLE_VIDEO.has(a.videoCodec.toLowerCase());
}

export function codecName(codec: string | null): string {
  if (!codec) return 'desconocido';
  return NAMES[codec.toLowerCase()] ?? codec.toUpperCase();
}

// Identidad: logo de Krea (K oscura sobre blanco) con estrella (guiño a Puerto Rico) y esquinas en bloques (guiño a Minecraft).
import type { AppSettings } from '../../shared/types';
import { brandUrl } from '../lib/format';

export function Monogram({ size = 40 }: { size?: number }) {
  // Mismo diseño que el icono del .exe (build/icon.svg): cuadrado blanco y K oscura de trazo uniforme.
  return (
    <svg width={size} height={size} viewBox="0 0 512 512" aria-label="Krea" role="img">
      <rect x="32" y="32" width="448" height="448" rx="104" fill="#FFFFFF" />
      <g stroke="#111114" strokeWidth="60" strokeLinecap="round" strokeLinejoin="round" fill="none">
        <path d="M190 150 V362" />
        <path d="M352 150 L208 274" />
        <path d="M262 236 L352 362" />
      </g>
    </svg>
  );
}

export function BrandMark({ settings, size = 40 }: { settings: AppSettings | null; size?: number }) {
  const b = settings?.brand;
  if (b?.logo) return <img className="brand-img" src={brandUrl('logo', b.rev)} width={size} height={size} alt="Logo" />;
  return <Monogram size={size} />;
}

export function Avatar({ settings, size = 28 }: { settings: AppSettings | null; size?: number }) {
  const b = settings?.brand;
  if (b?.avatar) return <img className="avatar" src={brandUrl('avatar', b.rev)} width={size} height={size} alt="Avatar" />;
  return (
    <div className="avatar placeholder" style={{ width: size, height: size }}>
      A
    </div>
  );
}

/** Franja sutil rojo/blanco/azul. */
export function PrStripe() {
  return (
    <div className="pr-stripe" aria-hidden>
      <span style={{ background: 'var(--accent)' }} />
      <span style={{ background: '#f4f4f5' }} />
      <span style={{ background: 'var(--accent2)' }} />
    </div>
  );
}

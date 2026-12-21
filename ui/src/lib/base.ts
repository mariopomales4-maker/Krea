/** Base del protocolo interno de Krea: en Windows (WebView2) es http://krea.localhost; en Linux/macOS, krea://localhost. */
export const KREA_BASE = /windows/i.test(navigator.userAgent) ? 'http://krea.localhost' : 'krea://localhost';

# Krea 2 — TheAndreusPR Creator Hub

Gestor de recursos para creadores de contenido: green screens, PNG, vídeos, efectos de sonido, música, imágenes y modelos 3D, organizados en **carpetas reales de Windows** con vista previa, búsqueda instantánea y arrastre directo a **Premiere Pro**, **DaVinci Resolve** y el Explorador.

- **Rápido y ligero:** el núcleo está en Rust (Tauri 2) y usa el WebView2 que ya trae Windows. No lleva un Chromium propio como Electron.
- **Carpetas reales:** mover un archivo en Krea lo mueve en el Explorador, y lo que hagas en el Explorador aparece en Krea sin reiniciar.
- **Seguro:** nunca sobrescribe, envía a la Papelera en lugar de borrar, tiene Deshacer (Ctrl+Z) y un diario que recupera las copias interrumpidas.
- **Sin Internet ni cuenta.** Claude es **opcional** y siempre pide confirmación.
- **Actualizaciones automáticas firmadas** desde GitHub Releases.

## Descargar

En **Releases**, descarga `Krea_<versión>_x64-setup.exe` (instalador) o `Krea-<versión>-portable-x64.zip`. Requiere Windows 10 u 11 de 64 bits.

## Documentación

| Documento | Para qué |
|---|---|
| [docs/USO.md](docs/USO.md) | Cómo se usa Krea 2 y qué cambió desde 1.x |
| [docs/COMPILAR.md](docs/COMPILAR.md) | Compilar, crear el instalador, configurar GitHub y publicar versiones |
| [docs/ARQUITECTURA.md](docs/ARQUITECTURA.md) | Cómo está hecho (Rust, Tauri, SQLite, sincronización) |
| [docs/CLAUDE.md](docs/CLAUDE.md) | Integración opcional con Claude: clave, costes y privacidad |
| [docs/INFORME-RENDIMIENTO.md](docs/INFORME-RENDIMIENTO.md) | Diagnóstico de 1.5, optimizaciones y mediciones reales |
| [docs/ESTADO.md](docs/ESTADO.md) | Qué está terminado, qué está pendiente y qué falta verificar |
| [CHANGELOG.md](CHANGELOG.md) | Historial de versiones |

## Estructura

```
crates/krea-core/   Núcleo en Rust: biblioteca, SQLite, sincronización, operaciones de archivos, miniaturas, migración
src-tauri/          App de escritorio (Tauri 2): comandos, protocolo de medios, actualizaciones, Claude
ui/                 Interfaz (React 19 + TypeScript), la de Krea 1.5 adaptada a Krea 2
.github/workflows/  Pruebas, instalador y publicación automática
scripts/            Ayudas de compilación (FFmpeg, medición de memoria)
docs/               Documentación
```

## Compilar (resumen)

```
npm ci
npm run tauri build        # instalador en target/release/bundle/nsis
cargo test --workspace     # pruebas
```

Detalles, requisitos y publicación: [docs/COMPILAR.md](docs/COMPILAR.md).

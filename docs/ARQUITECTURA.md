# Arquitectura de Krea 2

```
┌──────────────────────── Ventana (WebView2 de Windows) ────────────────────────┐
│ ui/ — React 19 + TypeScript (la interfaz de Krea 1.5, adaptada)                │
│   bridge.ts: window.krea (contrato de 1.x) → invoke() de Tauri                 │
│   lib/v2.ts: funciones nuevas (carpetas reales, Deshacer, migración, Claude)   │
└───────────────▲───────────────────────────────────────▲────────────────────────┘
        invoke / eventos «krea://…»           protocolo krea:// (miniaturas, medios con Range)
┌───────────────┴───────────────────────────────────────┴────────────────────────┐
│ src-tauri/ — app (Rust)                                                         │
│   commands.rs  comandos (todo lo lento va en spawn_blocking)                    │
│   protocol.rs  medios por tramos de 2 MB (saltos de vídeo/audio sin cargar todo)│
│   import.rs    copiar/mover a la biblioteca con la carpeta sugerida              │
│   backup.rs    copia diaria del catálogo (VACUUM INTO)                           │
│   ai.rs        Claude opcional + búsqueda con frases en local                    │
│   plugins: updater (firmado), dialog, opener, process, single-instance, drag    │
└───────────────▲────────────────────────────────────────────────────────────────┘
┌───────────────┴──── crates/krea-core — núcleo (Rust, sin interfaz) ─────────────┐
│ library.rs  raíces, conexiones SQLite (1 escritura + 1 lectura), canal de cambios│
│ index.rs    disco → base de datos, idempotente (altas, cambios, movimientos)     │
│ scan.rs     escaneo por fecha y tamaño (sin abrir archivos), por lotes           │
│ watch.rs    vigilancia en vivo (notify → ReadDirectoryChangesW) con debounce     │
│ ops.rs      mover/copiar/renombrar/carpetas/Papelera + diario + Deshacer         │
│ query.rs    consultas por páginas, FTS5, etiquetas, colecciones, favoritos      │
│ worker.rs   miniaturas y metadatos en 1–3 hilos, lo visible primero, duerme sin trabajo │
│ media.rs    FFmpeg/ffprobe (prioridad baja, sin ventana, con límite de tiempo)  │
│ legacy.rs   migración desde Krea 1.x (lee una copia, nunca el original)          │
└─────────────────────────────────────────────────────────────────────────────────┘
        │ SQLite (WAL)                     │ Sistema de archivos (carpetas del usuario)
   %APPDATA%\Krea\v2\krea2.sqlite      D:\Krea\Green Screen\…, Música\…, Modelos 3D\…
```

## Por qué Tauri 2 (y no egui ni Slint)

| Criterio | Tauri 2 | egui | Slint |
|---|---|---|---|
| Memoria en reposo | WebView2 compartido con Windows: ~60–120 MB en total (estimado, a medir en Windows) | La más baja (~30–60 MB) | Baja (~40–70 MB) |
| Vídeo con barra de avance, chroma, audio | Nativo del navegador (H.264, VP9 con alfa, AAC…) | Habría que escribir un reproductor con FFmpeg → texturas | Igual que egui |
| Visor 3D (glTF/OBJ/STL/PLY) | Se reutiliza el de Krea 1.5 (WebGL) | Reescribir con wgpu | Reescribir |
| Conservar la identidad visual de 1.5 | Sí (misma interfaz y estilos) | No (todo nuevo) | No (todo nuevo) |
| Arrastrar a Premiere/DaVinci (CF_HDROP) | Plugin `tauri-plugin-drag` | Código Win32 propio | Código Win32 propio |
| Actualizaciones firmadas | Plugin oficial | Propio | Propio |

**Decisión:** Tauri 2. egui gastaría menos memoria, pero obligaría a reescribir desde cero el reproductor de vídeo, el chroma y el visor 3D, con más riesgo de fallos y sin la identidad visual. Con Tauri, el trabajo pesado está en Rust y la capa web es delgada: solo dibuja lo visible y pide los datos por páginas.

## Decisiones clave

1. **La biblioteca son carpetas reales.** SQLite solo guarda metadatos (etiquetas, favoritos, notas, colecciones, miniaturas y huellas). Cada recurso se identifica por raíz + ruta relativa; las carpetas, por raíz + ruta (y su id se conserva al renombrarlas o moverlas, así que conservan color y orden).
2. **Idempotencia en lugar de «suprimir eventos».** Cuando Krea mueve un archivo, actualiza la base de datos al momento. El aviso que llega después del Explorador encuentra todo ya en su sitio y no hace nada. Así no hay bucles ni duplicados, aunque Windows repita eventos.
3. **Desaparecido no es borrado.** Si un archivo desaparece, se marca como `missing`. Si reaparece en otro sitio (mismo nombre y tamaño y, si tenía datos del usuario, misma huella SHA-1 de 192 KB, compatible con 1.x), recupera sus etiquetas. Los que no tienen datos del usuario se olvidan a los 90 s. Un disco desconectado no marca nada.
4. **Escaneo completo solo al abrir** (o si Windows avisa de un desbordamiento de eventos). Compara fecha y tamaño sin abrir los archivos; los cambios se aplican en lotes de 4.000.
5. **La interfaz nunca recibe la biblioteca entera.** `library_query` devuelve solo los ids ordenados (con los mapas de cada material agrupados); la cuadrícula pide las fichas de lo visible más una pantalla de margen, y la caché se recorta a 3.000 fichas.
6. **Búsqueda FTS5** (`unicode61 remove_diacritics`, prefijos), indexada por nombre, palabras (camelCase y números separados), carpeta, etiquetas y notas.
7. **Nunca sobrescribir.** Los renombrados usan `MoveFileExW` sin `REPLACE_EXISTING`. Las copias van a un temporal oculto (`.nombre.krea-partial-N`) que solo pasa al nombre final, con verificación de tamaño, cuando la copia está completa. Lo eliminado va a la Papelera con `RecycleItem` de Windows, que nunca borra definitivamente: en unidades de red Krea se niega a borrar.
8. **Diario de operaciones** (tabla `ops`): al abrir, las operaciones a medias se limpian o se cierran sin perder el original.
9. **Trabajo en segundo plano acotado:** de 1 a 3 hilos de miniaturas, con FFmpeg en prioridad *por debajo de lo normal*. Sin trabajo, los hilos esperan en una `Condvar`: CPU en cero.

## Preparado para Linux y macOS

El núcleo y la app son multiplataforma: se compilan y se prueban en Linux. Lo específico de Windows está aislado con `#[cfg(windows)]`: renombrar sin reemplazar, detectar unidades de red y crear procesos sin ventana. Para macOS habría que añadir el *bundle* `.dmg` y firmar la app.

## Ampliar Krea

- **Nuevo comando:** función `#[tauri::command]` en `src-tauri/src/commands.rs`, añadirla a `handler()` y llamarla desde `ui/src/lib/v2.ts`.
- **Nueva columna en la base de datos:** añadir una migración **al final** de `MIGRATIONS` en `crates/krea-core/src/db.rs`. Nunca hay que modificar una ya publicada.
- **Nuevo tipo de archivo:** las listas están en `crates/krea-core/src/classify.rs`.

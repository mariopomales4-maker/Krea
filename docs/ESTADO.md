# Estado de Krea 2.0 (21/12/2026)

Todas las pruebas automáticas (23) pasan en Linux y en Windows (GitHub Actions).

✅ = hecho y probado aquí · 🟡 = hecho, pero aún no probado en Windows · ⏳ = pendiente

## Núcleo (Rust)
| Función | Estado | Cómo se probó |
|---|---|---|
| Base de datos SQLite (WAL, migraciones, FTS5) | ✅ | pruebas unitarias |
| Escaneo por fecha y tamaño; 50.000 archivos en 1,5 s | ✅ | `bench` (Linux) |
| Consultas por páginas, filtros, orden y búsqueda sin tildes | ✅ | prueba `scan_query_and_search` + app |
| Mover y renombrar conservando etiquetas, favoritos y notas | ✅ | `moves_preserve_metadata_and_undo` + app real |
| Crear, renombrar y mover carpetas (mantienen su id y color) | ✅ | `folders_create_rename_move_keep_ids` |
| Nunca sobrescribir; conflictos (preguntar, renombrar, omitir, reemplazar a la Papelera) | ✅ | `conflicts_never_overwrite` |
| Papelera de reciclaje y restaurar con Deshacer | ✅ Linux y Windows | `trash_and_restore` (Papelera real de Windows en CI) |
| Deshacer (mover, renombrar, copiar, carpetas, Papelera) | ✅ | pruebas |
| Diario y recuperación de copias interrumpidas | ✅ | `interrupted_copy_is_cleaned_on_start` |
| Movimientos entre unidades (copiar, verificar, borrar) | ✅ lógica / 🟡 entre discos físicos | el código sigue el mismo camino que la copia probada |
| Detectar cambios hechos con Krea cerrada (movidos, nuevos, borrados) | ✅ | `changes_made_while_closed_are_detected` |
| Disco desconectado: no marca nada como borrado | ✅ | `unplugged_drive_marks_nothing_missing` |
| Sincronización en vivo (crear, mover, renombrar, borrar, modificar; sin bucles) | ✅ Linux y Windows | `live_sync_with_external_changes` con inotify y con ReadDirectoryChangesW (CI de Windows) + app real |
| Migración desde 1.5 (sin modificar su catálogo) y conversión a carpetas reales | ✅ | `migrates_krea_15_catalog`, con el esquema real de 1.5 |
| Miniaturas (PNG con alfa, JPG, vídeo) y metadatos con FFmpeg | ✅ | `thumbnails_and_metadata_with_ffmpeg` |
| Forma de onda y vistas previas compatibles (proxy) | ✅ forma de onda / 🟡 proxy | prueba y código portado de 1.5 |

## App (Tauri) e interfaz
| Función | Estado |
|---|---|
| Interfaz de 1.5 (identidad visual, reproductores, visor 3D, chroma, bandeja, colecciones, etiquetas) sobre Rust | ✅ arranca, navega, busca, se desplaza por 2.000 recursos, muestra miniaturas, mueve archivos de verdad y refleja los cambios externos (probado en Linux) |
| Cuadrícula por páginas (solo lo visible) | ✅ |
| Arrastrar a Premiere, DaVinci o el Explorador (`tauri-plugin-drag`, CF_HDROP) | 🟡 Windows (no se puede probar sin Windows) |
| Soltar desde Windows en Krea (copiar a la carpeta, con carpeta sugerida) | 🟡 |
| Arrastrar dentro de Krea a una carpeta = mover | 🟡 (mover con el menú contextual ✅) |
| Abrir con el programa predeterminado y mostrar en el Explorador | 🟡 |
| Asistente de primer arranque y migración | ✅ compila; 🟡 flujo completo en Windows |
| Ajustes › Carpetas, historial y Deshacer, actualizaciones, Claude | ✅ compila; 🟡 en Windows |
| Actualizaciones firmadas (comprobar, notas, descargar, verificar, instalar, reiniciar, posponer, historial) | 🟡 se necesitan los secretos y una primera publicación |
| Copias de seguridad diarias del catálogo | ✅ código / 🟡 Windows |
| Claude (búsqueda local con frases sin IA ✅; chat con herramientas 🟡 sin clave para probarlo) | ✅ / 🟡 |
| Instalador NSIS y versión portable | ✅ generados en GitHub Actions (Windows); 🟡 instalación probada por el usuario |
| Memoria y CPU en Windows | ✅ medido en CI: 115 MB privados, 0,08 % de CPU en reposo |

## Pendiente (no está en 2.0; los menús correspondientes se quitaron, no son botones decorativos)
| Función de 1.5 | Qué pasa en 2.0 |
|---|---|
| Analizar música por ambiente y efectos por tipo (y «Organizar…») | ⏳ Los ambientes que asignó 1.x se conservan y se ven en la ficha. El análisis DSP (unas 800 líneas de 1.5) se portará a Rust en 2.1. |
| Editar metadatos dentro del archivo (título, artista, portada) | ⏳ El diálogo explica que llegará más adelante |
| Logotipo, avatar y banner personalizados | ⏳ Se mantienen los colores de acento |
| Restaurar copias del catálogo desde la app | ⏳ Por ahora es manual (cerrar Krea y sustituir `krea2.sqlite`) |
| Reducir la memoria de WebView2 al minimizar | ⏳ Ver INFORME-RENDIMIENTO, apartado 4 |
| Linux y macOS | ⏳ La arquitectura está lista (el núcleo y la app compilan y funcionan en Linux); falta empaquetarlos |

# Informe de rendimiento: Krea 1.5 → Krea 2.0

## 1. Diagnóstico de Krea 1.5 (auditoría del código)

Fuente: `krea-codigo.zip` (1.5.0) del repositorio y `app.asar` de la versión compilada.

| # | Problema | Dónde | Efecto |
|---|---|---|---|
| 1 | Electron incluye Chromium y Node completos | toda la app | 571 MB en disco y 4 o más procesos antes de cargar un recurso |
| 2 | `library:query` devolvía **todos** los recursos de la vista, sin límite, cada vez | `repository.ts › query()` | Con 50.000 archivos: 50.000 objetos de ~45 campos copiados por IPC en cada clic, búsqueda u orden → picos de RAM y congelamientos |
| 3 | Dos subconsultas por fila (etiquetas y conteo de duplicados) en cada consulta | `SELECT_ASSETS` | Coste multiplicado por el número de recursos |
| 4 | Búsqueda con `LIKE '%texto%'` | `query()` | Recorrido completo de la tabla en cada tecla |
| 5 | Cualquier cambio en una carpeta vigilada → a los 2,5 s, **re-escaneo completo** de todas las raíces | `sync-service.ts` + `sync.ts` | CPU y disco ocupados con cada archivo copiado; comparaciones O(N×M) |
| 6 | `neighbourCategories()` llamaba a `query({})` (toda la biblioteca) en cada sincronización con archivos nuevos | `sync.ts` | Ídem |
| 7 | Organización virtual: las carpetas de Krea no existían en el disco | diseño | No cumplía la sincronización bidireccional pedida para la V2 |

Bien resuelto en 1.5, y conservado: cola de trabajos limitada a 2, caché de miniaturas, cuadrícula que solo dibuja las filas visibles, SQLite en WAL, migraciones verificadas y copias de seguridad.

## 2. Qué se cambió

| Problema | Solución en 2.0 |
|---|---|
| Electron | Tauri 2: núcleo en Rust y WebView2 del sistema (sin Chromium propio) |
| Consultas sin límite | `library_query` devuelve solo los **ids** ordenados (con los materiales agrupados); las fichas se piden por tramos para lo visible más una pantalla de margen; la caché de la interfaz se limita a 3.000 fichas |
| Subconsultas por fila | Solo se calculan para las fichas pedidas (≤ 2.000 por llamada) |
| `LIKE` | Índice **FTS5** (sin tildes, por prefijo), con nombre, palabras, carpeta, etiquetas y notas |
| Re-escaneo completo | Vigilancia **incremental**: cada evento toca solo su ruta. Escaneo completo únicamente al abrir (por fecha y tamaño) o si Windows pierde eventos |
| Altas lentas | Índice parcial `(name_key, size) WHERE missing = 1` para reconocer archivos movidos sin recorrer la tabla |
| Miniaturas | Imágenes en Rust (crate `image`) leyendo solo la cabecera para las medidas; vídeo con FFmpeg en prioridad baja; 1–3 hilos; lo visible primero; hilos dormidos sin trabajo |
| Medios | Protocolo `krea://` con **Range** en tramos de 2 MB: el vídeo y el audio nunca se cargan enteros en memoria |
| Memoria de SQLite | Caché de páginas acotada a 4 MB por conexión |

## 3. Mediciones reales

### 3.1 Núcleo (Rust), biblioteca sintética
`cargo run --release -p krea-core --example bench` · Linux x86-64, 2 núcleos, disco SSD virtual · 21/12/2026.
Todos los archivos tienen el **mismo tamaño**, que es el peor caso para reconocer movimientos.

| Archivos | Escaneo inicial | Re-escaneo sin cambios | Contar todo | Página de 200 (mitad de la lista) | Búsqueda «explosion» | Carpeta con subcarpetas | RSS tras escanear | Pico de RSS | Base de datos |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1.000 | 26 ms | 4 ms | 0,2 ms | 0,4 ms | 0,6 ms | 0,5 ms | 7 MB | 7 MB | < 0,1 MB |
| 10.000 | 284 ms | 40 ms | 1,5 ms | 1,9 ms | 1,9 ms | 2,0 ms | 13 MB | 14 MB | 4,8 MB |
| 50.000 | 1.534 ms | 203 ms | 6,5 ms | 9,4 ms | 6,9 ms | 7,2 ms | 21 MB | 26 MB | 30,2 MB |

> Durante la medición se encontró y corrigió un cuello de botella: el primer escaneo de 50.000 archivos tardaba **177.807 ms**, porque al buscar «archivo movido» se usaba el índice general por tamaño. Con el índice parcial propio pasó a **1.534 ms**, lineal.

### 3.2 La app completa en funcionamiento (Linux, compilación de depuración)
Krea 2 abierta con una biblioteca de 2.000 archivos, tras navegar, buscar y desplazarse (pantalla virtual Xvfb, sin GPU).

| Proceso | Memoria privada (RssAnon) | CPU en reposo |
|---|---:|---:|
| `krea` (núcleo Rust + Tauri) | 44 MB | 0,0 % |
| Motor web (WebKitGTK, renderizado por software, modo desarrollo) | 202 MB | 0,2 % |
| Red de WebKitGTK | 9 MB | 0 % |

**Advertencia:** estas cifras del motor web **no** representan a Windows. En Linux, Tauri usa WebKitGTK; en Windows usa WebView2, que comparte procesos y memoria con el sistema. Además, la prueba se hizo en modo desarrollo (React sin optimizar y con recarga en caliente) y sin GPU.

### 3.3 Windows (medido en GitHub Actions, `windows-latest`, 21/12/2026)
Banco del núcleo (`bench`, compilación optimizada, NTFS, con Windows Defender activo):

| Archivos | Escaneo inicial | Re-escaneo sin cambios | Contar todo | Página de 200 | Búsqueda «explosion» | Carpeta |
|---:|---:|---:|---:|---:|---:|---:|
| 1.000 | 22 ms | 7 ms | 0,2 ms | 0,3 ms | 0,6 ms | 0,3 ms |
| 10.000 | 419 ms | 25 ms | 2,0 ms | 1,3 ms | 1,4 ms | 1,0 ms |
| 50.000 | 3.741 ms | 120 ms | 8,2 ms | 7,0 ms | 3,1 ms | 2,3 ms |

Krea.exe de verdad (compilación final), abierta en reposo con la pantalla de bienvenida (`scripts/measure-idle.ps1`):

| Medida | Valor |
|---|---:|
| Procesos (Krea + WebView2) | 7 |
| **Memoria privada total** | **115 MB** |
| Conjunto de trabajo (incluye memoria compartida entre procesos, se cuenta varias veces) | 351 MB |
| **CPU media en reposo** | **0,08 %** |

Instalador NSIS: `Krea_2.0.0_x64-setup.exe`, 98,7 MB (casi todo es FFmpeg y ffprobe).

### 3.4 Comparación con 1.5
No pude ejecutar Krea 1.5 (Windows/Electron) en este entorno, así que **no hay medición real de 1.5**. Las mejoras se deducen del código: los apartados 1 y 2 explican los cambios. Para comparar en tu PC, abre la misma biblioteca en cada versión y mira el Administrador de tareas (Krea 1.5 suma «Krea» + «Krea Helper»; Krea 2 suma «Krea» + «Microsoft Edge WebView2»). O ejecuta `scripts/measure-idle.ps1` con cada `.exe`.

## 4. ¿Menos de 100 MB en reposo?

- **Núcleo Rust:** sí, de sobra (21–44 MB con 2.000–50.000 recursos).
- **Total con la interfaz (medido en Windows):** 115 MB de memoria privada en reposo, sumando los 7 procesos. El objetivo de 100 MB queda cerca, pero no se cumple todavía; casi todo ese consumo es de WebView2. Alternativas, de menor a mayor esfuerzo:
  1. Reducir la memoria de WebView2 cuando Krea esté minimizada (`MemoryUsageTargetLevel = Low` de `ICoreWebView2_19`).
  2. Desactivar la vista previa de vídeo al pasar el cursor (ya viene apagada por defecto).
  3. Migrar la cuadrícula y la barra lateral a una interfaz nativa (egui o Slint) y dejar la capa web solo para el visor de vídeo y 3D, a costa de reescribir esa interfaz.

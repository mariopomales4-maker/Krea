# Registro de cambios

Formato: [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/) · Versionado: [SemVer](https://semver.org/lang/es/).

## [2.0.3] — 2026-12-21

### Corregido
- **Arrastrar desde Krea no funcionaba en la versión instalada** (ni a Premiere/DaVinci ni a las carpetas de Krea). El icono del arrastre se leía de una forma que las reglas de seguridad de la app bloquean («Failed to fetch»), y el arrastre se cancelaba antes de empezar. Ahora el icono va incluido directamente y el arrastre nunca depende de él.
- **«Referenciar originales» movía los archivos.** Al importar con esa opción (la marcada por defecto), los archivos se movían a la carpeta de Krea en vez de quedarse donde estaban. Ya no ocurre: nada cambia de sitio sin que lo elijas expresamente.
- Mover carpetas arrastrándolas en la barra lateral no funcionaba en Windows.

### Cambiado
- **Tus carpetas, tal cual.** Cada carpeta que importas aparece en la barra lateral con su nombre y sus subcarpetas, sin copiar ni mover nada (aunque sea una sola carpeta y no tenga subcarpetas). Si importas una carpeta que contiene otra que ya estaba en Krea, la absorbe sin perder etiquetas ni favoritos.
- **Importar:** las carpetas se añaden tal cual (recomendado) o se copian a una carpeta de Krea; los archivos sueltos se copian (o se mueven, si lo eliges) a la carpeta que elijas.
- Arrastra recursos a una carpeta, o una carpeta dentro de otra, y se mueven en el Explorador. Arrastra a Premiere, DaVinci o el Explorador y llegan los archivos originales (siempre como copia: soltar en el Explorador nunca te quita el archivo de Krea).
- Barra lateral: «+» → «Añadir carpetas de tu PC…»; clic derecho en una carpeta añadida → «Abrir en el Explorador» o «Quitar de Krea (no se borra nada)».
- Primer arranque: «Usar mis carpetas» es ahora la opción recomendada y se pueden elegir varias.
- Nueva prueba automática en un Windows real: arrastra con el ratón a otro programa, a una carpeta y una carpeta dentro de otra, y comprueba el disco.

## [2.0.2] — 2026-12-21

### Corregido
- **Barra lateral:** al desplegar una carpeta, sus subcarpetas aparecían mezcladas con otras carpetas (por ejemplo, las de «Música» debajo de «Sonidos»). Ahora cada subcarpeta sale justo debajo de su carpeta, en orden alfabético o en el orden que tú elijas.

## [2.0.1] — 2026-12-21

### Corregido
- **Arrastrar a Premiere, DaVinci y otros editores** desde la cuadrícula, la vista previa y la bandeja. En Windows el arrastre no salía de Krea; ahora empieza como en el Explorador (pulsar y mover) y entrega los archivos originales.
- Mirar un recurso en la vista previa ya no lo marca como «usado recientemente».
- Si un arrastre falla, Krea lo avisa y lo anota en el registro (`%LOCALAPPDATA%\Krea\logs\krea.log`).

## [2.0.0] — 2026-12-21

### Nuevo
- Núcleo reescrito en **Rust** con **Tauri 2** (sustituye a Electron): menos memoria, arranque más rápido y CPU en reposo prácticamente a cero.
- **Carpetas reales**: la biblioteca son carpetas de Windows. Mover, copiar, renombrar, crear o eliminar en Krea lo hace de verdad en el disco.
- **Sincronización en vivo** con el Explorador de Windows: los cambios hechos fuera de Krea aparecen solos, sin reiniciar y sin escanear todo.
- **Deshacer** (Ctrl+Z) para mover, copiar, renombrar, crear carpetas y eliminar. Lo eliminado va a la Papelera de reciclaje.
- Nunca se sobrescribe un archivo: ante un nombre repetido, Krea pregunta o guarda «Nombre (2)».
- Diario de operaciones: si Krea se cierra a mitad de una copia entre discos, al abrir limpia lo incompleto y el original queda intacto.
- **Carga por páginas**: la interfaz solo pide las fichas de lo que se ve. Probado con 50.000 archivos.
- Búsqueda indexada (sin tildes, por prefijo, por nombre, carpeta, etiquetas y notas).
- **Búsqueda con frases** («green screens de explosiones de menos de 10 segundos»), en local y sin Internet.
- Integración **opcional** con Claude (desactivada por defecto; clave en el Administrador de credenciales de Windows; solo propone, tú confirmas).
- **Actualizaciones automáticas firmadas** desde GitHub Releases.
- Migración desde Krea 1.x: trae etiquetas, favoritos, notas y colecciones sin modificar el catálogo antiguo, y puede convertir sus carpetas virtuales en carpetas reales.

### Cambiado
- «Quitar de la biblioteca» ahora envía a la Papelera de reciclaje (en Krea 2 la biblioteca es el disco).
- Las copias de seguridad automáticas guardan el catálogo de Krea 2 en `Documentos\Krea\Copias de seguridad`.

### Pendiente (todavía no está en 2.0)
- Análisis de música por ambiente y de efectos por tipo (los resultados de 1.x se conservan).
- Editar etiquetas dentro del archivo (título, artista, portada).
- Personalizar logotipo, avatar y banner.

## [1.5.0] — 2026-11-26
- Última versión con Electron. Sincronización con carpetas del disco, árbol de carpetas ordenable.

# Compilar, instalar y publicar Krea 2

## Opción fácil: dejar que GitHub lo compile (sin terminal)

El repositorio trae dos flujos de GitHub Actions:

| Flujo | Cuándo se ejecuta | Qué hace |
|---|---|---|
| **Pruebas y compilación** (`ci.yml`) | Con cada cambio subido a `main` o `krea-v2-rust` | Ejecuta las pruebas en Windows y Linux, mide el rendimiento y genera un instalador de prueba. Descárgalo en *Actions › (ejecución) › Artifacts › Krea-Windows*. |
| **Publicar versión** (`release.yml`) | Al publicar una versión `vX.Y.Z` en *Releases* | Ejecuta las pruebas, compila, **firma** y publica el instalador y la versión portable en *Releases*. Las copias de Krea 2 ya instaladas avisan solas. |

### 1. Secretos para firmar las actualizaciones (una sola vez)

Las actualizaciones automáticas van firmadas. Krea trae dentro la **clave pública** (`src-tauri/tauri.conf.json` › `plugins.updater.pubkey`) y comprueba la firma antes de instalar. La **clave privada** nunca va en el código: se guarda como secreto de GitHub.

1. En GitHub, abre el repositorio › **Settings** › **Secrets and variables** › **Actions** › **New repository secret**.
2. Crea `TAURI_SIGNING_PRIVATE_KEY` y pega el contenido completo del archivo de clave privada (`krea-updater.key`).
3. Crea `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` con su contraseña.
4. Guarda una copia del archivo de clave privada en un lugar seguro, fuera del repositorio (un gestor de contraseñas o una memoria USB). **Si la pierdes, las copias ya instaladas no podrán actualizarse.** Tendrías que publicar una versión con una clave nueva, y cada persona tendría que instalarla a mano.

Sin estos secretos todo se compila igual, pero sin paquetes de actualización (el flujo lo avisa).

> ¿Generar una clave nueva? En un PC con Node.js: `npx tauri signer generate -w krea-updater.key`. Después copia la clave pública (`krea-updater.key.pub`) en `plugins.updater.pubkey` y actualiza los dos secretos.

### 2. Las actualizaciones requieren que las publicaciones sean públicas

Krea descarga `latest.json` y el instalador desde `https://github.com/<usuario>/<repo>/releases/latest/download/latest.json`. Si el repositorio es **privado**, quien no tenga acceso no podrá descargar ni actualizar. Hay dos opciones:
- Hacer público el repositorio (*Settings › General › Danger Zone › Change visibility*).
- O tener un segundo repositorio público solo para publicaciones (ver «Publicar en otro repositorio» al final).

### 3. Publicar una versión nueva

1. Cambia la versión en `src-tauri/tauri.conf.json` (`"version"`), en `package.json` y en `Cargo.toml` (`[workspace.package] version`). Usa [versionado semántico](https://semver.org/lang/es/): `2.0.1` para arreglos, `2.1.0` para funciones nuevas y `3.0.0` para cambios que rompen algo.
2. Añade lo nuevo a `CHANGELOG.md`.
3. Crea la etiqueta. Sin terminal: GitHub › **Releases** › **Draft a new release** › *Choose a tag* › escribe `v2.0.1` › *Create new tag* › **Publish**. El flujo comprueba que la etiqueta coincida con la versión, compila, firma y completa esa publicación.

## Compilar en tu PC (opcional)

Requisitos (Windows 10/11 x64):
- [Rust](https://rustup.rs) (stable) con las *Microsoft C++ Build Tools*.
- [Node.js 22](https://nodejs.org).
- WebView2 (ya viene en Windows 10/11 actualizados).

```powershell
git clone https://github.com/<usuario>/<repo>
cd <repo>
npm ci
./scripts/ffmpeg-windows.ps1      # descarga FFmpeg y ffprobe (se incluyen con Krea)
npm run tauri build               # → target/release/bundle/nsis/Krea_<versión>_x64-setup.exe
```

- `npm run tauri dev`: abre Krea en modo desarrollo, con recarga en caliente de la interfaz.
- `cargo test --workspace`: todas las pruebas del núcleo, en carpetas temporales.
- `cargo run --release -p krea-core --example bench`: rendimiento con 1.000, 10.000 y 50.000 archivos.
- `./scripts/measure-idle.ps1 -Exe target/release/krea.exe`: memoria y CPU en reposo.

### Instalador y versión portable

- **Instalador NSIS** por usuario: no pide permisos de administrador. Se instala en `%LOCALAPPDATA%\Krea` y crea los accesos del menú Inicio y del escritorio. Si falta WebView2, lo descarga.
- **Portable**: `Krea.exe` junto a `ffmpeg.exe` y `ffprobe.exe` en una carpeta. Guarda los datos en el mismo sitio que la versión instalada.

### Dónde guarda Krea 2 sus datos

| Qué | Dónde |
|---|---|
| Catálogo (etiquetas, favoritos, notas, colecciones, ajustes) | `%APPDATA%\Krea\v2\krea2.sqlite` |
| Miniaturas, formas de onda y vistas previas (se pueden borrar) | `%LOCALAPPDATA%\Krea\cache2` |
| Registro de diagnóstico | `%LOCALAPPDATA%\Krea\logs\krea.log` |
| Copias de seguridad automáticas del catálogo | `Documentos\Krea\Copias de seguridad` |
| Catálogo de Krea 1.x (solo se lee, nunca se modifica) | `%APPDATA%\Krea\krea.sqlite` |

Actualizar o desinstalar Krea **no borra** esas carpetas ni, por supuesto, tus recursos.

## Licencia configurable

Por defecto, `LICENSE` reserva todos los derechos. Para hacer Krea de código abierto, sustituye ese archivo por la licencia que quieras (por ejemplo, MIT) y cambia `"license"` en `package.json` y `license` en `Cargo.toml`.

## Publicar en otro repositorio (si este sigue privado)

1. Crea un repositorio **público** vacío, por ejemplo `Krea-releases`.
2. Crea un *token* de GitHub con permiso `contents: write` sobre ese repositorio y guárdalo como secreto `RELEASES_TOKEN` en el repositorio del código.
3. En `release.yml`, añade a `tauri-action` las líneas `owner: <usuario>` y `repo: Krea-releases`, y usa `GITHUB_TOKEN: ${{ secrets.RELEASES_TOKEN }}`.
4. Cambia el endpoint en `scripts/ci-config.mjs` para que apunte a `Krea-releases`.

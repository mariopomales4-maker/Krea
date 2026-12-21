# Integración opcional con Claude

Krea funciona completa **sin Internet y sin cuenta**. La integración con Claude (API de Anthropic) es opcional, viene **desactivada** y no afecta al rendimiento: no se carga nada hasta que la usas.

## Qué hace

- **Panel «✦ Preguntar»** (abajo a la derecha): escribe frases como:
  - «Encuentra todos mis green screens de explosiones que duren menos de 10 segundos»
  - «Busca recursos que pueda utilizar para editar un vídeo de Minecraft»
  - «Organiza estos archivos según sean vídeos, imágenes o sonidos»
- **Sin Claude** (por defecto), Krea interpreta la frase **en local**: el tipo (vídeo, sonido, imagen, 3D), la duración («menos de 10 segundos», «más de 2 minutos»), los favoritos, la transparencia y las palabras clave. Después busca en el índice, sin conexión.
- **Con Claude**, Claude usa herramientas que se ejecutan en tu PC: buscar en la biblioteca, ver las carpetas, mostrar resultados, **proponer** movimientos y **proponer** etiquetas. **No puede mover, renombrar ni borrar nada.** Las propuestas aparecen como botones y Krea pide confirmación antes de tocar un archivo.

## Activarla

1. Crea una cuenta en <https://console.anthropic.com> y una clave en **API Keys**. La API se paga por uso, aparte de cualquier suscripción a Claude.
2. En Krea: **Ajustes › Carpetas, actualizaciones y Claude › Claude**.
3. Pega la clave y pulsa **Guardar clave**. Se guarda en el **Administrador de credenciales de Windows** (servicio «Krea»), nunca en el código, en la base de datos ni en los ajustes. Puedes borrarla desde el mismo panel.
4. Marca **Usar Claude** y **Acepto enviar nombres y metadatos a Anthropic**.

Para desactivarla del todo, desmarca «Usar Claude» o borra la clave.

## Privacidad: qué se envía

Solo se envía lo necesario para la búsqueda: **nombres de archivo, nombres de carpeta, etiquetas, tipo, duración, favorito y transparencia**. **Nunca se envía el contenido de los archivos** (ni imágenes, ni audio, ni vídeo, ni modelos). Sin el consentimiento marcado, Krea no se conecta.

## Coste

Precios oficiales (consultados el 21/12/2026 en <https://platform.claude.com/docs/en/models/overview>):

| Modelo | ID | Entrada | Salida |
|---|---|---|---|
| Claude Haiku 5.5 (por defecto) | `claude-haiku-5-5` | desde 0,10 $ / millón de tokens | desde 0,50 $ / millón de tokens |
| Claude Sonnet 5.5 | `claude-sonnet-5-5` | 2 $ / millón | 10 $ / millón |

Una búsqueda típica envía unos pocos miles de tokens (la frase, la definición de las herramientas y hasta 40 resultados resumidos), así que con Haiku cuesta una fracción de céntimo. El coste real lo ves en la consola de Anthropic.

## Detalles técnicos (verificados en la documentación oficial)

- Endpoint: `POST https://api.anthropic.com/v1/messages`.
- Cabeceras: `Authorization: Bearer <clave>`, `anthropic-version: 2026-10-21`, `content-type: application/json`.
- Herramientas (*tool use*): `search_library`, `list_folders`, `show_results`, `propose_moves` y `propose_tags`, con un máximo de 6 rondas por pregunta.
- Código: `src-tauri/src/ai.rs` (cliente y búsqueda local) y `ui/src/components/AiPanel.tsx` (panel).

## Ampliarla

- Nuevas herramientas: añádelas a `tools()` y a `run_tool()` en `ai.rs`. Cualquier herramienta que cambie archivos debe ser solo de **propuesta** y confirmarse en la interfaz.
- Nuevos modelos: añádelos a `MODELS` en `ui/src/components/Krea2Settings.tsx`, con el ID exacto de la documentación oficial.

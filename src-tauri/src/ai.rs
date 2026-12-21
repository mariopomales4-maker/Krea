//! Integración OPCIONAL con Claude (API de Anthropic). Reglas:
//! - Desactivada por defecto. Krea funciona igual sin internet y sin cuenta.
//! - La clave se guarda en el Administrador de credenciales de Windows (nunca en el código ni en la base de datos).
//! - Primero se busca en local (sin IA). A Claude solo se le envían nombres, carpetas, etiquetas y duraciones,
//!   nunca el contenido de los archivos, y solo si el usuario dio su consentimiento.
//! - Claude no puede mover ni renombrar nada: solo PROPONE; la interfaz pide confirmación.
//!
//! Endpoint, cabeceras y modelos según la documentación oficial (platform.claude.com, consultada en dic. 2026):
//! `POST https://api.anthropic.com/v1/messages`, `Authorization: Bearer <clave>`, `anthropic-version: 2026-10-21`.

use crate::commands::{categories, R};
use crate::AppState;
use krea_core::query::{Query, Sort};
use krea_core::{classify, Error, Library};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::State;

const API_URL: &str = "https://api.anthropic.com/v1/messages";
const API_VERSION: &str = "2026-10-21";
pub const DEFAULT_MODEL: &str = "claude-haiku-5-5";
const KEYRING_SERVICE: &str = "Krea";
const KEYRING_USER: &str = "anthropic-api-key";

fn entry() -> R<keyring::Entry> {
    keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER).map_err(|e| Error::Invalid(format!("Almacén de credenciales no disponible: {e}")))
}

fn api_key() -> Option<String> {
    entry().ok()?.get_password().ok().filter(|k| !k.trim().is_empty())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiStatus {
    enabled: bool,
    has_key: bool,
    consent: bool,
    model: String,
}

#[tauri::command]
pub fn ai_status(st: State<'_, AppState>) -> AiStatus {
    let get = |k: &str| st.lib.get_setting(k).ok().flatten();
    AiStatus {
        enabled: get("ai.enabled").as_deref() == Some("1"),
        has_key: api_key().is_some(),
        consent: get("ai.consent").as_deref() == Some("1"),
        model: get("ai.model").unwrap_or_else(|| DEFAULT_MODEL.into()),
    }
}

#[tauri::command]
pub fn ai_set_key(key: String) -> R<()> {
    let k = key.trim();
    if k.len() < 20 {
        return Err(Error::Invalid("Esa clave parece incompleta. Cópiala entera desde la consola de Anthropic.".into()));
    }
    entry()?.set_password(k).map_err(|e| Error::Invalid(format!("No se pudo guardar la clave: {e}")))
}

#[tauri::command]
pub fn ai_clear_key() -> R<()> {
    match entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(Error::Invalid(e.to_string())),
    }
}

/// Búsqueda en lenguaje natural SIN IA: tipo, duración y palabras clave.
/// «green screens de explosiones que duren menos de 10 segundos» → vídeo/imagen, ≤10 s, «explosion».
pub fn parse_natural(text: &str) -> Query {
    let t = classify::normalize_for_search(text);
    let mut q = Query { sort: Sort::Name, ..Default::default() };
    let words: Vec<&str> = t.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect();
    let num_after = |i: usize| -> Option<f64> { words.get(i + 1).and_then(|w| w.parse::<f64>().ok()) };
    let mut skip = std::collections::HashSet::new();
    for (i, w) in words.iter().enumerate() {
        let unit = |j: usize| -> f64 {
            match words.get(j).copied() {
                Some("minuto") | Some("minutos") | Some("min") => 60.0,
                _ => 1.0,
            }
        };
        match *w {
            "menos" | "maximo" | "hasta" | "under" => {
                if let Some(n) = num_after(i + usize::from(words.get(i + 1) == Some(&"de"))) {
                    let off = usize::from(words.get(i + 1) == Some(&"de"));
                    q.max_duration = Some(n * unit(i + 2 + off));
                    skip.extend([i, i + 1, i + 1 + off, i + 2 + off]);
                }
            }
            "mas" | "minimo" | "over" => {
                let off = usize::from(words.get(i + 1) == Some(&"de"));
                if let Some(n) = num_after(i + off) {
                    q.min_duration = Some(n * unit(i + 2 + off));
                    skip.extend([i, i + 1, i + 1 + off, i + 2 + off]);
                }
            }
            "video" | "videos" | "clip" | "clips" => q.kinds.push("video".into()),
            "sonido" | "sonidos" | "efecto" | "efectos" | "sfx" | "audio" | "audios" | "musica" | "cancion" | "canciones" => q.kinds.push("audio".into()),
            "imagen" | "imagenes" | "png" | "foto" | "fotos" | "sticker" | "stickers" => q.kinds.push("image".into()),
            "3d" | "modelo" | "modelos" => q.kinds.push("model".into()),
            "favorito" | "favoritos" => q.view = krea_core::query::View::Favorites,
            "transparente" | "transparencia" | "alfa" => q.has_alpha = Some(true),
            _ => {}
        }
    }
    const STOP: &[&str] = &[
        "encuentra", "busca", "buscame", "todos", "todas", "mis", "los", "las", "el", "la", "de", "del", "que", "duren", "dure", "con", "para", "un", "una",
        "unos", "unas", "y", "o", "en", "segundos", "segundo", "seg", "s", "minutos", "minuto", "min", "menos", "mas", "recursos", "archivos", "puedo",
        "pueda", "utilizar", "usar", "editar", "quiero", "dame", "muestrame", "por", "favor", "video", "videos", "sonido", "sonidos", "imagen", "imagenes",
        "favorito", "favoritos", "efectos", "efecto", "modelos", "modelo", "3d", "clips", "clip", "audio", "audios",
    ];
    let mut text_words: Vec<String> = Vec::new();
    for (i, w) in words.iter().enumerate() {
        if skip.contains(&i) || STOP.contains(w) || w.parse::<f64>().is_ok() {
            continue;
        }
        // «explosiones» → «explosion» (singular sencillo para el índice por prefijo)
        let stem = w.strip_suffix("es").filter(|s| s.len() > 4).or_else(|| w.strip_suffix('s').filter(|s| s.len() > 3)).unwrap_or(w);
        text_words.push(stem.to_string());
    }
    // «green screen» como carpeta/tipo: se busca la palabra, no se fuerza el tipo.
    q.text = text_words.join(" ");
    q.kinds.sort();
    q.kinds.dedup();
    q
}

#[derive(Deserialize)]
pub struct ChatMsg {
    role: String,
    content: String,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ChatResult {
    reply: String,
    /// Resultados encontrados (ids) para mostrarlos en la biblioteca.
    results: Vec<i64>,
    /// Movimientos propuestos (requieren confirmación del usuario).
    proposals: Vec<Value>,
    /// Etiquetas propuestas (requieren confirmación).
    tag_proposals: Vec<Value>,
    /// Si se respondió solo con la búsqueda local.
    local_only: bool,
}

fn summarize(lib: &Library, ids: &[i64]) -> Vec<Value> {
    lib.assets_full(ids)
        .unwrap_or_default()
        .into_iter()
        .map(|a| {
            json!({ "id": a.id, "name": a.display_name, "file": a.file_name, "kind": a.kind, "folder": a.path.rsplit(['/', '\\']).nth(1),
                    "duration": a.duration, "tags": a.tags, "favorite": a.favorite, "transparent": a.has_alpha })
        })
        .collect()
}

fn tools() -> Value {
    json!([
        {
            "name": "search_library",
            "description": "Busca recursos en la biblioteca local del usuario por palabras, tipo y duración. Devuelve hasta 40 resultados con id, nombre, carpeta, tipo, duración y etiquetas.",
            "input_schema": { "type": "object", "properties": {
                "text": { "type": "string", "description": "Palabras clave (nombre, carpeta, etiquetas)." },
                "kinds": { "type": "array", "items": { "type": "string", "enum": ["video", "audio", "image", "model", "other"] } },
                "min_duration": { "type": "number", "description": "Segundos" },
                "max_duration": { "type": "number", "description": "Segundos" },
                "favorites_only": { "type": "boolean" },
                "transparent_only": { "type": "boolean" }
            } }
        },
        {
            "name": "list_folders",
            "description": "Lista las carpetas reales de la biblioteca con su id y número de recursos.",
            "input_schema": { "type": "object", "properties": {} }
        },
        {
            "name": "propose_moves",
            "description": "PROPONE mover recursos a carpetas existentes. No mueve nada: el usuario lo revisa y confirma en Krea.",
            "input_schema": { "type": "object", "required": ["moves"], "properties": {
                "moves": { "type": "array", "items": { "type": "object", "required": ["ids", "folder_id"], "properties": {
                    "ids": { "type": "array", "items": { "type": "integer" } },
                    "folder_id": { "type": "integer" },
                    "reason": { "type": "string" } } } } } }
        },
        {
            "name": "propose_tags",
            "description": "PROPONE etiquetas para recursos. No se aplican hasta que el usuario las confirma.",
            "input_schema": { "type": "object", "required": ["items"], "properties": {
                "items": { "type": "array", "items": { "type": "object", "required": ["id", "tags"], "properties": {
                    "id": { "type": "integer" }, "tags": { "type": "array", "items": { "type": "string" } } } } } } }
        },
        {
            "name": "show_results",
            "description": "Muestra al usuario estos recursos en la biblioteca.",
            "input_schema": { "type": "object", "required": ["ids"], "properties": { "ids": { "type": "array", "items": { "type": "integer" } } } }
        }
    ])
}

fn run_tool(lib: &Library, name: &str, input: &Value, out: &mut ChatResult) -> Value {
    match name {
        "search_library" => {
            let q = Query {
                text: input["text"].as_str().unwrap_or("").to_string(),
                kinds: input["kinds"].as_array().map(|a| a.iter().filter_map(|k| k.as_str().map(String::from)).collect()).unwrap_or_default(),
                min_duration: input["min_duration"].as_f64(),
                max_duration: input["max_duration"].as_f64(),
                view: if input["favorites_only"].as_bool() == Some(true) { krea_core::query::View::Favorites } else { Default::default() },
                has_alpha: input["transparent_only"].as_bool().filter(|b| *b),
                sort: Sort::Name,
                ..Default::default()
            };
            let total = lib.count(&q).unwrap_or(0);
            let ids: Vec<i64> = lib.page(&q, 0, 40).unwrap_or_default().into_iter().map(|r| r.id).collect();
            json!({ "total": total, "items": summarize(lib, &ids) })
        }
        "list_folders" => {
            let cats = categories(lib).unwrap_or_default();
            json!(cats.iter().map(|c| json!({ "id": c.id, "name": c.name, "count": c.count, "parent_id": c.parent_id })).collect::<Vec<_>>())
        }
        "propose_moves" => {
            for m in input["moves"].as_array().cloned().unwrap_or_default() {
                out.proposals.push(m);
            }
            json!({ "ok": true, "note": "Propuesta registrada: el usuario debe confirmarla en Krea." })
        }
        "propose_tags" => {
            for m in input["items"].as_array().cloned().unwrap_or_default() {
                out.tag_proposals.push(m);
            }
            json!({ "ok": true, "note": "Propuesta registrada: el usuario debe confirmarla en Krea." })
        }
        "show_results" => {
            out.results = input["ids"].as_array().map(|a| a.iter().filter_map(|v| v.as_i64()).collect()).unwrap_or_default();
            json!({ "ok": true })
        }
        _ => json!({ "error": "herramienta desconocida" }),
    }
}

/// Chat con Claude. Si la integración está apagada o no hay clave, responde con la búsqueda local.
#[tauri::command]
pub async fn ai_chat(st: State<'_, AppState>, messages: Vec<ChatMsg>) -> R<ChatResult> {
    let lib = st.lib.clone();
    let last = messages.iter().rev().find(|m| m.role == "user").map(|m| m.content.clone()).unwrap_or_default();
    let status = ai_status(st);
    if !status.enabled || !status.has_key || !status.consent {
        // Solo búsqueda local, sin conexión.
        let q = parse_natural(&last);
        let lib2 = lib.clone();
        let ids = tauri::async_runtime::spawn_blocking(move || lib2.page(&q, 0, 500).map(|r| r.into_iter().map(|a| a.id).collect::<Vec<_>>()))
            .await
            .map_err(|e| Error::Invalid(e.to_string()))??;
        let reply = if ids.is_empty() { "No encontré recursos con esa descripción en tu biblioteca.".into() } else { format!("Encontré {} recurso(s) en tu biblioteca (búsqueda local, sin IA).", ids.len()) };
        return Ok(ChatResult { reply, results: ids, local_only: true, ..Default::default() });
    }
    let key = api_key().ok_or_else(|| Error::Invalid("Falta la clave de la API.".into()))?;
    let system = "Eres el asistente de Krea, un gestor de recursos de edición (green screens, efectos de sonido, música, imágenes, modelos 3D) \
                  de un creador de contenido hispanohablante. Responde en español, breve. Usa las herramientas para buscar en su biblioteca \
                  antes de responder y muestra los resultados con show_results. Nunca afirmes haber movido, renombrado ni borrado nada: \
                  solo puedes PROPONER movimientos o etiquetas, que el usuario confirma en Krea.";
    let mut msgs: Vec<Value> = messages.iter().map(|m| json!({ "role": if m.role == "assistant" { "assistant" } else { "user" }, "content": m.content })).collect();
    let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(60)).build().map_err(|e| Error::Invalid(e.to_string()))?;
    let mut out = ChatResult::default();
    for _ in 0..6 {
        let body = json!({ "model": status.model, "max_tokens": 1024, "system": system, "tools": tools(), "messages": msgs });
        let resp = client
            .post(API_URL)
            .header("Authorization", format!("Bearer {key}"))
            .header("anthropic-version", API_VERSION)
            .header("content-type", "application/json")
            .json(&body)
            .send()
            .await
            .map_err(|e| Error::Invalid(format!("Sin conexión con Claude: {e}. Krea sigue funcionando sin IA.")))?;
        let code = resp.status();
        let v: Value = resp.json().await.map_err(|e| Error::Invalid(format!("Respuesta no válida de Claude: {e}")))?;
        if !code.is_success() {
            let msg = v["error"]["message"].as_str().unwrap_or("error desconocido");
            return Err(Error::Invalid(match code.as_u16() {
                401 => "La clave de la API no es válida. Revísala en Ajustes › Claude.".into(),
                429 => "Claude está limitando las peticiones ahora mismo. Prueba en un momento.".into(),
                _ => format!("Claude respondió con un error ({code}): {msg}"),
            }));
        }
        let content = v["content"].as_array().cloned().unwrap_or_default();
        let mut tool_results = Vec::new();
        for block in &content {
            match block["type"].as_str() {
                Some("text") => {
                    if let Some(t) = block["text"].as_str() {
                        if !out.reply.is_empty() {
                            out.reply.push('\n');
                        }
                        out.reply.push_str(t);
                    }
                }
                Some("tool_use") => {
                    let name = block["name"].as_str().unwrap_or("");
                    let lib2 = lib.clone();
                    let input = block["input"].clone();
                    let name2 = name.to_string();
                    let mut partial = ChatResult::default();
                    let (result, partial) = tauri::async_runtime::spawn_blocking(move || {
                        let r = run_tool(&lib2, &name2, &input, &mut partial);
                        (r, partial)
                    })
                    .await
                    .map_err(|e| Error::Invalid(e.to_string()))?;
                    out.proposals.extend(partial.proposals);
                    out.tag_proposals.extend(partial.tag_proposals);
                    if !partial.results.is_empty() {
                        out.results = partial.results;
                    }
                    tool_results.push(json!({ "type": "tool_result", "tool_use_id": block["id"], "content": result.to_string() }));
                }
                _ => {}
            }
        }
        if v["stop_reason"].as_str() != Some("tool_use") || tool_results.is_empty() {
            break;
        }
        msgs.push(json!({ "role": "assistant", "content": content }));
        msgs.push(json!({ "role": "user", "content": tool_results }));
    }
    if out.reply.is_empty() {
        out.reply = "Listo.".into();
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    #[test]
    fn natural_queries() {
        let q = super::parse_natural("Encuentra todos mis green screens de explosiones que duren menos de 10 segundos");
        assert_eq!(q.max_duration, Some(10.0));
        assert!(q.text.contains("explosion"), "{}", q.text);
        assert!(q.text.contains("green"));
        let q = super::parse_natural("efectos de sonido de whoosh de más de 2 minutos");
        assert_eq!(q.kinds, vec!["audio".to_string()]);
        assert_eq!(q.min_duration, Some(120.0));
    }
}

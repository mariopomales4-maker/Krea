//! Tipos de archivo, nombres visibles, texto de búsqueda y carpeta sugerida al importar.
//! Portado de `src/core/files/classify.ts` de Krea 1.5 (mismas listas y reglas).

use unicode_normalization::UnicodeNormalization;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Video,
    Audio,
    Image,
    Model,
    Other,
}

impl Kind {
    pub fn as_str(self) -> &'static str {
        match self {
            Kind::Video => "video",
            Kind::Audio => "audio",
            Kind::Image => "image",
            Kind::Model => "model",
            Kind::Other => "other",
        }
    }
    pub fn parse(s: &str) -> Kind {
        match s {
            "video" => Kind::Video,
            "audio" => Kind::Audio,
            "image" => Kind::Image,
            "model" => Kind::Model,
            _ => Kind::Other,
        }
    }
}

const VIDEO: &[&str] = &["mp4", "mov", "m4v", "mkv", "webm", "avi", "wmv", "flv", "mts", "m2ts", "mxf", "mpg", "mpeg", "3gp", "ts", "ogv"];
const AUDIO: &[&str] = &["mp3", "wav", "aac", "m4a", "flac", "ogg", "oga", "opus", "wma", "aif", "aiff", "aifc"];
const IMAGE: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff", "svg", "avif", "heic", "psd", "tga", "ico", "exr", "hdr", "dds",
];
const MODEL: &[&str] = &[
    "glb", "gltf", "obj", "stl", "ply", "fbx", "blend", "dae", "3ds", "max", "c4d", "ma", "mb", "usd", "usda", "usdc", "usdz", "abc", "3mf",
    "x3d", "lwo", "lws", "skp", "vox",
];
const JUNK: &[&str] = &["thumbs.db", "desktop.ini", ".ds_store", "ehthumbs.db"];

/// Formatos que WebView2 reproduce directamente (el resto necesita una vista previa convertida).
pub const PLAYABLE_VIDEO: &[&str] = &["mp4", "m4v", "webm", "mov", "ogv"];
pub const PLAYABLE_AUDIO: &[&str] = &["mp3", "wav", "aac", "m4a", "flac", "ogg", "oga", "opus"];
/// Imágenes que el visor muestra sin convertir.
pub const VIEWABLE_IMAGE: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "avif", "ico"];
/// Modelos que el visor 3D sabe abrir.
pub const VIEWABLE_MODEL: &[&str] = &["glb", "gltf", "obj", "stl", "ply", "fbx"];

pub fn ext_of(name: &str) -> String {
    match name.rfind('.') {
        Some(i) if i > 0 => name[i + 1..].to_ascii_lowercase(),
        _ => String::new(),
    }
}

pub fn kind_for_ext(ext: &str) -> Kind {
    let e = ext.to_ascii_lowercase();
    let e = e.as_str();
    if VIDEO.contains(&e) {
        Kind::Video
    } else if AUDIO.contains(&e) {
        Kind::Audio
    } else if IMAGE.contains(&e) {
        Kind::Image
    } else if MODEL.contains(&e) {
        Kind::Model
    } else {
        Kind::Other
    }
}

/// Archivos que Krea ignora: basura del sistema, temporales y descargas a medias.
pub fn is_junk(file_name: &str) -> bool {
    let b = file_name.to_lowercase();
    JUNK.contains(&b.as_str())
        || b.starts_with("~$")
        || b.ends_with(".tmp")
        || b.ends_with(".crdownload")
        || b.ends_with(".part")
        || b.contains(".krea-meta-")
        || b.contains(".krea-partial")
}

/// Carpetas que Krea no recorre.
pub fn is_skipped_dir(name: &str) -> bool {
    name.starts_with('.')
        || name.eq_ignore_ascii_case("$RECYCLE.BIN")
        || name.eq_ignore_ascii_case("System Volume Information")
        || name.eq_ignore_ascii_case("node_modules")
}

/// Nombre visible a partir del nombre del archivo: sin extensión y con `_` como espacios.
pub fn display_name(file_name: &str) -> String {
    let base = match file_name.rfind('.') {
        Some(i) if i > 0 => &file_name[..i],
        _ => file_name,
    };
    let s = base.replace('_', " ");
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if s.is_empty() {
        file_name.to_string()
    } else {
        s
    }
}

/// Sin tildes y en minúsculas (para buscar «musica» y encontrar «Música»).
pub fn normalize_for_search(s: &str) -> String {
    s.nfd().filter(|c| !('\u{0300}'..='\u{036f}').contains(c)).collect::<String>().to_lowercase()
}

/// Palabras de un nombre para el índice de búsqueda: separa camelCase, números y símbolos.
pub fn search_words(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 8);
    let mut prev: Option<char> = None;
    for c in s.chars() {
        if let Some(p) = prev {
            let boundary = (p.is_lowercase() && c.is_uppercase()) || (p.is_alphabetic() && c.is_ascii_digit()) || (p.is_ascii_digit() && c.is_alphabetic());
            if boundary {
                out.push(' ');
            }
        }
        if c.is_alphanumeric() {
            out.push(c);
        } else {
            out.push(' ');
        }
        prev = Some(c);
    }
    normalize_for_search(&out)
}

/// Función de un mapa de textura (basecolor, normal…) y nombre base del material.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TextureInfo {
    pub role: &'static str,
    pub base: String,
    pub direct_x: bool,
}

fn role_word(w: &str) -> Option<&'static str> {
    Some(match w {
        "albedo" | "basecolor" | "diffuse" | "diff" | "color" | "col" | "colour" | "alb" | "bc" => "basecolor",
        "normal" | "nor" | "nrm" | "norm" | "normalgl" | "normaldx" | "norgl" | "nordx" | "normalmap" => "normal",
        "roughness" | "rough" | "rgh" => "roughness",
        "metallic" | "metalness" | "metal" | "met" => "metallic",
        "displacement" | "disp" | "height" | "heightmap" | "bump" => "displacement",
        "ao" | "ambientocclusion" | "occlusion" | "occ" => "ao",
        "opacity" | "alpha" | "mask" | "transparency" => "opacity",
        "emissive" | "emission" | "emit" => "emissive",
        "specular" | "spec" => "specular",
        "gloss" | "glossiness" => "gloss",
        "arm" | "orm" => "packed",
        _ => return None,
    })
}

pub fn texture_info(file_name: &str) -> Option<TextureInfo> {
    let stem = match file_name.rfind('.') {
        Some(i) if i > 0 => &file_name[..i],
        _ => file_name,
    };
    // camelCase → snake
    let mut spaced = String::new();
    let mut prev_lower = false;
    for c in stem.chars() {
        if prev_lower && c.is_ascii_uppercase() {
            spaced.push('_');
        }
        prev_lower = c.is_ascii_lowercase();
        spaced.push(c);
    }
    let lower = spaced.to_lowercase();
    let tokens: Vec<&str> = lower.split(|c: char| c.is_whitespace() || c == '_' || c == '-' || c == '.').filter(|t| !t.is_empty()).collect();
    let is_res = |t: &str| {
        let b = t.as_bytes();
        (t.ends_with('k') && t.len() > 1 && t[..t.len() - 1].bytes().all(|c| c.is_ascii_digit()))
            || t == "px"
            || {
                let mut parts = t.split('x');
                let a = parts.next().unwrap_or("");
                let rest: Vec<&str> = parts.collect();
                (3..=5).contains(&a.len())
                    && a.bytes().all(|c| c.is_ascii_digit())
                    && (rest.is_empty() || (rest.len() == 1 && (3..=5).contains(&rest[0].len()) && rest[0].bytes().all(|c| c.is_ascii_digit())))
                    && !b.is_empty()
            }
    };
    let mut work: Vec<String> = tokens.iter().map(|s| s.to_string()).collect();
    while work.len() > 1 && is_res(work.last().unwrap()) {
        work.pop();
    }
    let mut direct_x = false;
    if work.len() > 1 {
        let last = work.last().unwrap().clone();
        if last == "dx" || last == "gl" {
            direct_x = last == "dx";
            work.pop();
            let n = work.len();
            work[n - 1] = format!("{}{}", work[n - 1], last);
        }
    }
    if work.len() < 2 {
        return None;
    }
    let n = work.len();
    let two = format!("{}{}", work[n - 2], work[n - 1]);
    let (role, mut base_tokens) = match role_word(&two) {
        Some(r) => (r, work[..n - 2].to_vec()),
        None => (role_word(&work[n - 1])?, work[..n - 1].to_vec()),
    };
    if work[n - 1].ends_with("dx") {
        direct_x = true;
    }
    base_tokens.retain(|t| !is_res(t));
    if base_tokens.is_empty() {
        return None;
    }
    Some(TextureInfo { role, base: base_tokens.join("_"), direct_x })
}

const TEXTURE_FOLDERS: &[&str] = &["textures", "texture", "texturas", "textura", "materials", "material", "materiales", "pbr", "maps", "mapas"];

/// Carpetas que crea una biblioteca nueva (los mismos nombres que las categorías de Krea 1.5,
/// para que la conversión de 1.5 a carpetas reales sea directa). El usuario puede renombrarlas.
pub const DEFAULT_FOLDERS: &[(&str, &str, bool)] = &[
    ("Green Screen", "#22c55e", true),
    ("Efectos de sonido", "#f59e0b", false),
    ("Memes de audio", "#eab308", false),
    ("Música", "#a855f7", false),
    ("Transiciones", "#3b82f6", true),
    ("Overlays", "#06b6d4", true),
    ("Animaciones", "#ec4899", true),
    ("Imágenes y PNG", "#f97316", false),
    ("Stickers y GIF", "#84cc16", false),
    ("Clips", "#ef4444", false),
    ("Intros y outros", "#e11d2e", false),
    ("Modelos 3D", "#14b8a6", false),
    ("Texturas y materiales", "#d97706", false),
    ("Otros", "#9ca3af", false),
];

struct Rule {
    category: &'static str,
    words: &'static [&'static str],
    kinds: &'static [Kind],
}

const RULES: &[Rule] = &[
    Rule {
        category: "Green Screen",
        words: &["green screen", "greenscreen", "green-screen", "chroma", "pantalla verde", "greenscreens", "green screens"],
        kinds: &[Kind::Video, Kind::Image],
    },
    Rule { category: "Transiciones", words: &["transition", "transitions", "transicion", "transiciones", "swipe", "wipe"], kinds: &[] },
    Rule { category: "Intros y outros", words: &["intro", "intros", "outro", "outros", "endscreen", "end screen"], kinds: &[] },
    Rule { category: "Overlays", words: &["overlay", "overlays", "particles", "particulas", "light leak", "vhs", "dust"], kinds: &[] },
    Rule { category: "Animaciones", words: &["animation", "animations", "animacion", "animaciones", "anim"], kinds: &[] },
    Rule { category: "Stickers y GIF", words: &["sticker", "stickers", "emoji", "emojis", "gif", "gifs"], kinds: &[] },
    Rule { category: "Memes de audio", words: &["meme", "memes", "bruh", "vine boom"], kinds: &[Kind::Audio] },
    Rule {
        category: "Efectos de sonido",
        words: &["sfx", "sound effect", "efecto", "efectos", "whoosh", "swoosh", "clicks", "click", "pop", "sounds", "sonidos"],
        kinds: &[Kind::Audio],
    },
    Rule {
        category: "Música",
        words: &["music", "musica", "song", "cancion", "canciones", "songs", "beat", "beats", "bgm", "lofi", "soundtrack"],
        kinds: &[Kind::Audio],
    },
    Rule { category: "Clips", words: &["clip", "clips", "gameplay", "minecraft"], kinds: &[Kind::Video] },
];

/// Carpeta sugerida para un archivo nuevo (misma lógica que `guessCategory` de Krea 1.5).
pub fn guess_folder(path_text: &str, kind: Kind) -> Option<&'static str> {
    if kind == Kind::Model {
        return Some("Modelos 3D");
    }
    let norm = normalize_for_search(path_text);
    if kind == Kind::Image {
        let parts: Vec<&str> = norm.split(['/', '\\']).collect();
        let folders = &parts[..parts.len().saturating_sub(1)];
        let file = parts.last().copied().unwrap_or("");
        if texture_info(file).is_some() || folders.iter().any(|f| TEXTURE_FOLDERS.contains(f)) {
            return Some("Texturas y materiales");
        }
    }
    let hay: String = norm.chars().map(|c| if matches!(c, '\\' | '/' | '_' | '.' | '-') { ' ' } else { c }).collect();
    let hay = format!(" {} ", hay.split_whitespace().collect::<Vec<_>>().join(" "));
    for r in RULES {
        if !r.kinds.is_empty() && !r.kinds.contains(&kind) {
            continue;
        }
        if r.words.iter().any(|w| hay.contains(&format!(" {} ", normalize_for_search(w).trim()))) {
            return Some(r.category);
        }
    }
    match kind {
        Kind::Audio => Some("Efectos de sonido"),
        Kind::Image => Some("Imágenes y PNG"),
        Kind::Other => Some("Otros"),
        _ => None,
    }
}

pub fn mime_for(ext: &str) -> &'static str {
    match ext.to_ascii_lowercase().as_str() {
        "mp4" | "m4v" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "ogv" => "video/ogg",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "aac" => "audio/aac",
        "m4a" => "audio/mp4",
        "flac" => "audio/flac",
        "ogg" | "oga" | "opus" => "audio/ogg",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        "glb" => "model/gltf-binary",
        "gltf" => "model/gltf+json",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kinds_and_names() {
        assert_eq!(kind_for_ext("MP4"), Kind::Video);
        assert_eq!(kind_for_ext("glb"), Kind::Model);
        assert_eq!(kind_for_ext("xyz"), Kind::Other);
        assert_eq!(display_name("mi_explosion__final.mp4"), "mi explosion final");
        assert_eq!(normalize_for_search("Música Épica"), "musica epica");
        assert_eq!(search_words("ExplosionGrande_2k"), "explosion grande 2 k");
        assert!(is_junk("Thumbs.db") && is_junk("x.krea-partial-3") && !is_junk("a.png"));
    }

    #[test]
    fn textures() {
        let t = texture_info("roca_diff_1k.png").unwrap();
        assert_eq!((t.role, t.base.as_str()), ("basecolor", "roca"));
        let t = texture_info("Bricks_Normal_DX.png").unwrap();
        assert_eq!(t.role, "normal");
        assert!(t.direct_x);
        assert!(texture_info("vacaciones.png").is_none());
    }

    #[test]
    fn guesses() {
        assert_eq!(guess_folder("C:/Descargas/explosion green screen.mp4", Kind::Video), Some("Green Screen"));
        assert_eq!(guess_folder("C:/x/vine boom.mp3", Kind::Audio), Some("Memes de audio"));
        assert_eq!(guess_folder("C:/x/Texturas/roca.png", Kind::Image), Some("Texturas y materiales"));
        assert_eq!(guess_folder("C:/x/logo.png", Kind::Image), Some("Imágenes y PNG"));
        assert_eq!(guess_folder("C:/x/random.mp4", Kind::Video), None);
    }
}

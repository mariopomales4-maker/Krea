//! Rutas: Krea guarda las rutas relativas a cada carpeta raíz con separador `/`
//! y una «clave» normalizada para búsquedas (sin distinguir mayúsculas en Windows y macOS).

use std::path::{Path, PathBuf};
use unicode_normalization::UnicodeNormalization;

/// Windows (NTFS) y macOS (APFS por defecto) no distinguen mayúsculas en los nombres.
pub const CASE_INSENSITIVE: bool = cfg!(any(windows, target_os = "macos"));

/// Texto de una ruta con `/` como separador y en forma Unicode NFC.
pub fn slashed(p: &Path) -> String {
    let s = p.to_string_lossy();
    let s: String = s.nfc().collect();
    if cfg!(windows) {
        s.replace('\\', "/")
    } else {
        s
    }
}

/// Clave de comparación de una ruta (o fragmento de ruta) ya con `/`.
pub fn key(s: &str) -> String {
    let t = s.trim_end_matches('/');
    if CASE_INSENSITIVE {
        t.to_lowercase()
    } else {
        t.to_string()
    }
}

/// Clave de una ruta absoluta.
pub fn abs_key(p: &Path) -> String {
    key(&slashed(p))
}

/// Ruta relativa de `abs` dentro de `root` (ambas absolutas). `Some("")` si son la misma carpeta.
pub fn rel_of(root: &Path, abs: &Path) -> Option<String> {
    let r = slashed(root);
    let r = r.trim_end_matches('/');
    let a = slashed(abs);
    let (rk, ak) = (key(r), key(&a));
    if ak == rk {
        return Some(String::new());
    }
    let prefix = format!("{rk}/");
    if !ak.starts_with(&prefix) {
        return None;
    }
    // Se recorta por número de caracteres de la raíz para conservar las mayúsculas originales.
    let skip = r.chars().count() + 1;
    let rel: String = a.chars().skip(skip).collect();
    Some(rel.trim_end_matches('/').to_string())
}

/// Ruta absoluta a partir de la raíz y la ruta relativa con `/`.
pub fn abs_of(root: &Path, rel: &str) -> PathBuf {
    let mut p = root.to_path_buf();
    for part in rel.split('/').filter(|s| !s.is_empty()) {
        p.push(part);
    }
    p
}

/// Carpeta padre de una ruta relativa (`""` para elementos de la raíz).
pub fn parent_rel(rel: &str) -> &str {
    match rel.rfind('/') {
        Some(i) => &rel[..i],
        None => "",
    }
}

/// Último componente de una ruta relativa.
pub fn file_name(rel: &str) -> &str {
    match rel.rfind('/') {
        Some(i) => &rel[i + 1..],
        None => rel,
    }
}

/// Une una ruta relativa de carpeta con un nombre.
pub fn join_rel(dir: &str, name: &str) -> String {
    if dir.is_empty() {
        name.to_string()
    } else {
        format!("{dir}/{name}")
    }
}

/// ¿`k` es `dir_key` o está dentro de ella? (claves ya normalizadas)
pub fn is_under(k: &str, dir_key: &str) -> bool {
    dir_key.is_empty() || k == dir_key || (k.len() > dir_key.len() && k.starts_with(dir_key) && k.as_bytes()[dir_key.len()] == b'/')
}

/// Límites para consultar por rango «todo lo que está dentro de la carpeta» con el índice.
/// `'0'` es el carácter siguiente a `'/'` en ASCII.
pub fn subtree_bounds(dir_key: &str) -> (String, String) {
    (format!("{dir_key}/"), format!("{dir_key}0"))
}

/// Comprueba que un nombre de archivo o carpeta es válido en Windows (lo más restrictivo).
pub fn validate_name(name: &str) -> Result<(), String> {
    let n = name.trim();
    if n.is_empty() {
        return Err("El nombre no puede estar vacío.".into());
    }
    if n != name {
        return Err("El nombre no puede empezar ni terminar con espacios.".into());
    }
    if n.ends_with('.') {
        return Err("El nombre no puede terminar en punto.".into());
    }
    if n == "." || n == ".." {
        return Err("Ese nombre no está permitido.".into());
    }
    if let Some(c) = n.chars().find(|c| matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || (*c as u32) < 32) {
        return Err(format!("El nombre no puede contener «{c}»."));
    }
    let stem = n.split('.').next().unwrap_or("").to_ascii_uppercase();
    const RESERVED: [&str; 22] = [
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4",
        "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];
    if RESERVED.contains(&stem.as_str()) {
        return Err(format!("«{n}» es un nombre reservado de Windows."));
    }
    if n.chars().count() > 240 {
        return Err("El nombre es demasiado largo.".into());
    }
    Ok(())
}

/// Propone `Nombre (2).ext`, `Nombre (3).ext`… hasta encontrar uno libre en `dir`.
pub fn free_name(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if !exists_any(&first) {
        return first;
    }
    let (stem, ext) = split_ext(name);
    // Si ya termina en « (n)» se continúa la numeración.
    let (base, mut n) = match stem.rfind(" (") {
        Some(i) if stem.ends_with(')') => match stem[i + 2..stem.len() - 1].parse::<u32>() {
            Ok(v) => (&stem[..i], v + 1),
            Err(_) => (stem, 2),
        },
        _ => (stem, 2),
    };
    loop {
        let candidate = dir.join(format!("{base} ({n}){ext}"));
        if !exists_any(&candidate) {
            return candidate;
        }
        n += 1;
    }
}

/// Separa «nombre» y «.ext» (las carpetas o archivos sin punto no tienen extensión).
pub fn split_ext(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name, ""),
    }
}

/// Existe como archivo, carpeta o enlace (incluso roto).
pub fn exists_any(p: &Path) -> bool {
    std::fs::symlink_metadata(p).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn relative_paths() {
        let root = Path::new("/data/Krea");
        assert_eq!(rel_of(root, Path::new("/data/Krea/Música/a.mp3")).as_deref(), Some("Música/a.mp3"));
        assert_eq!(rel_of(root, Path::new("/data/Krea")).as_deref(), Some(""));
        assert_eq!(rel_of(root, Path::new("/data/Krea2/a.mp3")), None);
        assert_eq!(abs_of(root, "Música/a.mp3"), Path::new("/data/Krea/Música/a.mp3"));
        assert_eq!(parent_rel("a/b/c.png"), "a/b");
        assert_eq!(parent_rel("c.png"), "");
        assert!(is_under("a/b/c", "a/b"));
        assert!(!is_under("a/bc", "a/b"));
        assert!(is_under("x", ""));
    }

    #[test]
    fn names() {
        assert!(validate_name("Explosion.png").is_ok());
        assert!(validate_name("con.txt").is_err());
        assert!(validate_name("a:b").is_err());
        assert!(validate_name(" a").is_err());
        assert_eq!(split_ext("a.tar.gz"), ("a.tar", ".gz"));
        assert_eq!(split_ext(".gitignore"), (".gitignore", ""));
    }

    #[test]
    fn free_names() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join("x.png"), b"1").unwrap();
        assert_eq!(free_name(d.path(), "x.png"), d.path().join("x (2).png"));
        std::fs::write(d.path().join("x (2).png"), b"1").unwrap();
        assert_eq!(free_name(d.path(), "x (2).png"), d.path().join("x (3).png"));
        assert_eq!(free_name(d.path(), "y.png"), d.path().join("y.png"));
    }
}

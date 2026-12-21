//! Errores de Krea con mensajes en español pensados para mostrarse tal cual al usuario.

use std::path::{Path, PathBuf};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("Error de la base de datos: {0}")]
    Db(#[from] rusqlite::Error),

    #[error("No se encontró «{}».", show(.0))]
    NotFound(PathBuf),

    #[error("Ya existe un elemento llamado «{}» en el destino.", name(.0))]
    Exists(PathBuf),

    #[error("«{}» está abierto o bloqueado por otro programa (por ejemplo Premiere o el reproductor). Ciérralo y vuelve a intentarlo.", name(.0))]
    Locked(PathBuf),

    #[error("Windows no permite modificar «{}»: permiso denegado o el elemento está en uso.", show(.0))]
    Permission(PathBuf),

    #[error("No hay espacio suficiente en el disco para «{}».", name(.0))]
    DiskFull(PathBuf),

    #[error("{op} «{}»: {source}", show(.path))]
    Io {
        op: &'static str,
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },

    #[error("{0}")]
    Invalid(String),

    #[error("Operación cancelada.")]
    Cancelled,

    #[error("{0}")]
    Media(String),
}

pub type Result<T> = std::result::Result<T, Error>;

fn show(p: &Path) -> String {
    p.display().to_string()
}

fn name(p: &Path) -> String {
    p.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| p.display().to_string())
}

impl Error {
    /// Convierte un error de E/S en el error más útil para el usuario.
    pub fn io(op: &'static str, path: impl AsRef<Path>, e: std::io::Error) -> Error {
        let path = path.as_ref().to_path_buf();
        #[cfg(windows)]
        match e.raw_os_error() {
            // ERROR_SHARING_VIOLATION, ERROR_LOCK_VIOLATION, ERROR_USER_MAPPED_FILE
            Some(32) | Some(33) | Some(1224) => return Error::Locked(path),
            // ERROR_ACCESS_DENIED
            Some(5) => return Error::Permission(path),
            // ERROR_FILE_EXISTS, ERROR_ALREADY_EXISTS
            Some(80) | Some(183) => return Error::Exists(path),
            // ERROR_DISK_FULL, ERROR_HANDLE_DISK_FULL
            Some(112) | Some(39) => return Error::DiskFull(path),
            _ => {}
        }
        #[cfg(unix)]
        if e.raw_os_error() == Some(28) {
            return Error::DiskFull(path);
        }
        match e.kind() {
            std::io::ErrorKind::NotFound => Error::NotFound(path),
            std::io::ErrorKind::PermissionDenied => Error::Permission(path),
            std::io::ErrorKind::AlreadyExists => Error::Exists(path),
            _ => Error::Io { op, path, source: e },
        }
    }

    /// Código estable para que la interfaz decida qué ofrecer (reintentar, renombrar…).
    pub fn code(&self) -> &'static str {
        match self {
            Error::Db(_) => "db",
            Error::NotFound(_) => "not_found",
            Error::Exists(_) => "exists",
            Error::Locked(_) => "locked",
            Error::Permission(_) => "permission",
            Error::DiskFull(_) => "disk_full",
            Error::Io { .. } => "io",
            Error::Invalid(_) => "invalid",
            Error::Cancelled => "cancelled",
            Error::Media(_) => "media",
        }
    }

    /// ¿El error indica que el origen y el destino están en unidades distintas?
    pub fn is_cross_device(e: &std::io::Error) -> bool {
        #[cfg(windows)]
        {
            e.raw_os_error() == Some(17) // ERROR_NOT_SAME_DEVICE
        }
        #[cfg(unix)]
        {
            e.raw_os_error() == Some(18) // EXDEV
        }
        #[cfg(not(any(windows, unix)))]
        {
            let _ = e;
            false
        }
    }
}

impl serde::Serialize for Error {
    fn serialize<S: serde::Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut st = s.serialize_struct("Error", 2)?;
        st.serialize_field("code", self.code())?;
        st.serialize_field("message", &self.to_string())?;
        st.end()
    }
}

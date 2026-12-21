//! # krea-core
//!
//! Núcleo de Krea 2: biblioteca de recursos para creadores conectada a carpetas reales.
//!
//! - [`Library`]: raíces, carpetas, consultas paginadas, etiquetas, favoritos y colecciones.
//! - [`scan`]: escaneo completo e incremental (fecha y tamaño).
//! - [`watch::SyncEngine`]: sincronización en vivo con el Explorador de Windows.
//! - [`ops`]: mover, copiar, renombrar, carpetas, Papelera, diario y «Deshacer».
//! - [`worker::Worker`]: metadatos y miniaturas en segundo plano.
//! - [`legacy`]: migración desde Krea 1.x.

pub mod classify;
pub mod db;
pub mod error;
pub mod hash;
pub(crate) mod index;
pub mod legacy;
pub mod library;
pub mod media;
pub mod ops;
pub mod paths;
pub mod query;
pub mod scan;
pub mod watch;
pub mod worker;

pub use error::{Error, Result};
pub use library::{Change, ChangeSet, Library, RootInfo, RootRef};
pub use index::FileStat;

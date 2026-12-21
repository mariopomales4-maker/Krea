//! Añade una carpeta existente como raíz de una biblioteca de prueba.
//! Uso: cargo run -p krea-core --example addroot -- <carpeta-datos> <carpeta-cache> <carpeta>
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let (lib, _) = krea_core::Library::open(std::path::Path::new(&a[1]), std::path::Path::new(&a[2])).unwrap();
    lib.add_root(std::path::Path::new(&a[3])).unwrap();
}

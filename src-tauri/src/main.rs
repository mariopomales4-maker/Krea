// Sin ventana de consola en Windows (versión publicada).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    krea_app::run()
}

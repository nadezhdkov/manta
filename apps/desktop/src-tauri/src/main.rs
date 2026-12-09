// Manta's own window. All the logic is in lib.rs so it can be tested without a window.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    manta_desktop_lib::run()
}

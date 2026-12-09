#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod hid;

use tauri::{webview::PageLoadEvent, Manager};

fn main() {
    tauri::Builder::default()
        .setup(hid::setup)
        .on_page_load(|webview, payload| {
            if payload.event() == PageLoadEvent::Started {
                hid::close_readers(webview.app_handle());
            }
        })
        .invoke_handler(tauri::generate_handler![
            hid::hid_list,
            hid::hid_open,
            hid::hid_write,
            hid::hid_send_feature,
            hid::hid_get_feature,
            hid::hid_listen,
            hid::hid_close
        ])
        .run(tauri::generate_context!())
        .expect("could not run Lodestone");
}

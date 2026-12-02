use hidapi::{HidApi, HidDevice};
use serde::Serialize;
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    ffi::CString,
    sync::{mpsc, Mutex},
    thread,
    time::Duration,
};
use tauri::{App, AppHandle, Emitter, Manager, State};
use tokio::sync::oneshot;

const REPORT_SIZE: usize = 32;
const DISCONNECTED: &str = "hid://disconnected";
const NOT_OPEN: &str = "keyboard is not open";

#[derive(Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo {
    id: String,
    vendor_id: u16,
    product_id: u16,
    product_name: String,
}

#[derive(Clone, Serialize)]
struct Report<'a> {
    id: &'a str,
    bytes: &'a [u8],
}

struct Write {
    bytes: [u8; REPORT_SIZE],
    done: oneshot::Sender<Result<(), String>>,
}

struct Reader {
    session: u64,
    writes: mpsc::Sender<Write>,
}

pub struct Registry {
    api: HidApi,
    devices: BTreeMap<String, DeviceInfo>,
    readers: HashMap<String, Reader>,
    read_failures: HashSet<String>,
    next_session: u64,
}

type HidState = Mutex<Registry>;

pub fn setup(app: &mut App) -> Result<(), Box<dyn std::error::Error>> {
    let api = HidApi::new()?;
    app.manage(Mutex::new(Registry {
        devices: enumerate(&api),
        api,
        readers: HashMap::new(),
        read_failures: HashSet::new(),
        next_session: 0,
    }));
    let handle = app.handle().clone();
    thread::Builder::new()
        .name("hid-hotplug".into())
        .spawn(move || loop {
            thread::sleep(Duration::from_secs(1));
            poll(&handle);
        })?;
    Ok(())
}

fn enumerate(api: &HidApi) -> BTreeMap<String, DeviceInfo> {
    api.device_list()
        .filter(|device| device.usage_page() == 0xff60 && device.usage() == 0x61)
        .filter_map(|device| {
            let id = device.path().to_str().ok()?.to_owned();
            let info = DeviceInfo {
                id: id.clone(),
                vendor_id: device.vendor_id(),
                product_id: device.product_id(),
                product_name: device.product_string().unwrap_or_default().to_owned(),
            };
            Some((id, info))
        })
        .collect()
}

fn poll(app: &AppHandle) {
    let state = app.state::<HidState>();
    let mut registry = state.lock().unwrap();
    let Registry {
        api,
        devices,
        readers,
        read_failures,
        ..
    } = &mut *registry;
    if api.refresh_devices().is_err() {
        return;
    }
    let next = enumerate(api);
    for (id, info) in devices.iter() {
        if next.get(id) != Some(info) {
            readers.remove(id);
            if !read_failures.remove(id) {
                let _ = app.emit(DISCONNECTED, info);
            }
        }
    }
    for (id, info) in &next {
        if devices.get(id) != Some(info) {
            let _ = app.emit("hid://connected", info);
        }
    }
    *devices = next;
}

fn open_error(id: &str, error: hidapi::HidError) -> String {
    #[cfg(target_os = "linux")]
    if std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(id)
        .is_err_and(|error| error.kind() == std::io::ErrorKind::PermissionDenied)
    {
        return format!("permission denied for {id}; install the Lodestone udev rule (70-lodestone.rules) for this keyboard and reconnect it");
    }
    error.to_string()
}

fn read_loop(
    app: AppHandle,
    id: String,
    session: u64,
    dev: HidDevice,
    writes: mpsc::Receiver<Write>,
) {
    let state = app.state::<HidState>();
    let mut bytes = [0; REPORT_SIZE + 1];
    let mut just_reported = false;
    loop {
        // A reply is usually followed by the next VIA request. Wait on the write queue
        // briefly instead of starting another HID poll that would delay that request.
        let wait = if just_reported {
            Duration::from_millis(4)
        } else {
            Duration::ZERO
        };
        match writes.recv_timeout(wait) {
            Ok(Write { bytes, done }) => {
                // hidapi needs a leading zero report ID for unnumbered VIA reports.
                let mut packet = [0; REPORT_SIZE + 1];
                packet[1..].copy_from_slice(&bytes);
                let result = match dev.write(&packet) {
                    Ok(size) if size == packet.len() => Ok(()),
                    Ok(size) => Err(format!("short HID write: {size} bytes")),
                    Err(error) => Err(error.to_string()),
                };
                let _ = done.send(result);
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => return,
        }
        // The reader owns the HID handle. A short timeout lets queued writes use it promptly.
        let result = dev.read_timeout(&mut bytes, 8);
        just_reported = matches!(result, Ok(REPORT_SIZE));
        if !just_reported && result.is_ok() {
            continue;
        }
        let mut registry = state.lock().unwrap();
        // A newer open of the same device replaced this reader; let it own the handle.
        if registry
            .readers
            .get(&id)
            .is_none_or(|reader| reader.session != session)
        {
            return;
        }
        if result.is_ok() {
            let _ = app.emit(
                "hid://report",
                Report {
                    id: &id,
                    bytes: &bytes[..REPORT_SIZE],
                },
            );
        } else {
            registry.readers.remove(&id);
            registry.read_failures.insert(id.clone());
            if let Some(info) = registry.devices.get(&id) {
                let _ = app.emit(DISCONNECTED, info);
            }
            return;
        }
    }
}

#[tauri::command]
pub fn hid_list(state: State<'_, HidState>) -> Vec<DeviceInfo> {
    state.lock().unwrap().devices.values().cloned().collect()
}

#[tauri::command]
pub fn hid_open(app: AppHandle, state: State<'_, HidState>, id: String) -> Result<(), String> {
    let mut registry = state.lock().unwrap();
    if !registry.devices.contains_key(&id) {
        return Err("keyboard is no longer available".into());
    }
    if registry.readers.contains_key(&id) {
        return Err("keyboard is already open".into());
    }
    let path = CString::new(id.as_str()).map_err(|error| error.to_string())?;
    let device = registry
        .api
        .open_path(&path)
        .map_err(|error| open_error(&id, error))?;
    let session = registry.next_session;
    registry.next_session += 1;
    let (writes, receiver) = mpsc::channel();
    let reader_id = id.clone();
    thread::Builder::new()
        .name(format!("hid:{id}"))
        .spawn(move || read_loop(app, reader_id, session, device, receiver))
        .map_err(|error| error.to_string())?;
    registry.read_failures.remove(&id);
    registry.readers.insert(id, Reader { session, writes });
    Ok(())
}

#[tauri::command]
pub async fn hid_write(
    state: State<'_, HidState>,
    id: String,
    bytes: [u8; REPORT_SIZE],
) -> Result<(), String> {
    let (done, result) = oneshot::channel();
    {
        let registry = state.lock().unwrap();
        let reader = registry.readers.get(&id).ok_or(NOT_OPEN)?;
        reader
            .writes
            .send(Write { bytes, done })
            .map_err(|_| NOT_OPEN)?;
    }
    result.await.map_err(|_| NOT_OPEN)?
}

#[tauri::command]
pub fn hid_close(state: State<'_, HidState>, id: String) {
    state.lock().unwrap().readers.remove(&id);
}

pub fn close_readers(app: &AppHandle) {
    if let Some(state) = app.try_state::<HidState>() {
        state.lock().unwrap().readers.clear();
    }
}

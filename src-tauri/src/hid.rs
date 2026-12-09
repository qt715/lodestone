use hidapi::{HidApi, HidDevice};
use serde::Serialize;
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    ffi::CString,
    sync::{mpsc, Arc, Mutex},
    thread,
    time::Duration,
};
use tauri::{App, AppHandle, Emitter, Manager, State};
use tokio::sync::oneshot;

const REPORT_SIZE: usize = 32;
/// RongYuan settings reports: 64-byte feature reports with report ID 0.
const FEATURE_SIZE: usize = 64;
const VIA_USAGE: (u16, u16) = (0xff60, 0x61);
/// RongYuan boards: settings on usage 2 of the vendor page, live travel input reports on usage 1.
const ROYUAN_SETTINGS_USAGE: (u16, u16) = (0xffff, 0x02);
const ROYUAN_STREAM_USAGE: (u16, u16) = (0xffff, 0x01);
/// The vendor page is shared by unrelated devices, so only known RongYuan vendors are listed.
const ROYUAN_VENDOR_IDS: [u16; 1] = [0x3151];
const DISCONNECTED: &str = "hid://disconnected";
const NOT_OPEN: &str = "keyboard is not open";

#[derive(Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo {
    id: String,
    vendor_id: u16,
    product_id: u16,
    product_name: String,
    /// "via" (raw HID output/input reports) or "royuan" (feature reports).
    protocol: &'static str,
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

/// An open RongYuan board. Feature reports are synchronous ioctls, so the handle is shared, not owned by a thread.
struct Feature {
    session: u64,
    dev: Arc<Mutex<HidDevice>>,
    /// Readers of the stream interface run until the session ends.
    streaming: bool,
}

pub struct Registry {
    api: HidApi,
    devices: BTreeMap<String, DeviceInfo>,
    readers: HashMap<String, Reader>,
    features: HashMap<String, Feature>,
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
        features: HashMap::new(),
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
        .filter_map(|device| {
            let usage = (device.usage_page(), device.usage());
            let protocol = if usage == VIA_USAGE {
                "via"
            } else if usage == ROYUAN_SETTINGS_USAGE
                && ROYUAN_VENDOR_IDS.contains(&device.vendor_id())
            {
                "royuan"
            } else {
                return None;
            };
            let id = device.path().to_str().ok()?.to_owned();
            let info = DeviceInfo {
                id: id.clone(),
                vendor_id: device.vendor_id(),
                product_id: device.product_id(),
                product_name: device
                    .product_string()
                    .unwrap_or_default()
                    .trim()
                    .to_owned(),
                protocol,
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
        features,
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
            features.remove(id);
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
    let Some(info) = registry.devices.get(&id) else {
        return Err("keyboard is no longer available".into());
    };
    let royuan = info.protocol == "royuan";
    if registry.readers.contains_key(&id) || registry.features.contains_key(&id) {
        return Err("keyboard is already open".into());
    }
    let path = CString::new(id.as_str()).map_err(|error| error.to_string())?;
    let device = registry
        .api
        .open_path(&path)
        .map_err(|error| open_error(&id, error))?;
    let session = registry.next_session;
    registry.next_session += 1;
    registry.read_failures.remove(&id);
    if royuan {
        let dev = Arc::new(Mutex::new(device));
        let feature = Feature {
            session,
            dev,
            streaming: false,
        };
        registry.features.insert(id, feature);
        return Ok(());
    }
    let (writes, receiver) = mpsc::channel();
    let reader_id = id.clone();
    thread::Builder::new()
        .name(format!("hid:{id}"))
        .spawn(move || read_loop(app, reader_id, session, device, receiver))
        .map_err(|error| error.to_string())?;
    registry.readers.insert(id, Reader { session, writes });
    Ok(())
}

fn feature_device(state: &State<'_, HidState>, id: &str) -> Result<Arc<Mutex<HidDevice>>, String> {
    let registry = state.lock().unwrap();
    Ok(registry.features.get(id).ok_or(NOT_OPEN)?.dev.clone())
}

#[tauri::command(async)]
pub fn hid_send_feature(
    state: State<'_, HidState>,
    id: String,
    bytes: Vec<u8>,
) -> Result<(), String> {
    if bytes.len() != FEATURE_SIZE {
        return Err(format!("feature report must be {FEATURE_SIZE} bytes"));
    }
    let dev = feature_device(&state, &id)?;
    let mut packet = [0; FEATURE_SIZE + 1];
    packet[1..].copy_from_slice(&bytes);
    let result = dev.lock().unwrap().send_feature_report(&packet);
    result.map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub fn hid_get_feature(state: State<'_, HidState>, id: String) -> Result<Vec<u8>, String> {
    let dev = feature_device(&state, &id)?;
    let mut packet = [0; FEATURE_SIZE + 1];
    let size = dev
        .lock()
        .unwrap()
        .get_feature_report(&mut packet)
        .map_err(|error| error.to_string())?;
    Ok(packet[..size].to_vec())
}

/// Start forwarding input reports from the board's stream interface (another USB interface of the same board,
/// usage 0xFFFF:1) as `hid://input` events. Readers stop when the board is closed.
#[tauri::command(async)]
pub fn hid_listen(app: AppHandle, state: State<'_, HidState>, id: String) -> Result<(), String> {
    let mut registry = state.lock().unwrap();
    let (vendor, product) = {
        let info = registry.devices.get(&id).ok_or(NOT_OPEN)?;
        (info.vendor_id, info.product_id)
    };
    let session = match registry.features.get(&id) {
        Some(feature) if feature.streaming => return Ok(()),
        Some(feature) => feature.session,
        None => return Err(NOT_OPEN.into()),
    };
    // hidapi lists one entry per top-level collection; an interface with several shares one path.
    let mut paths: Vec<CString> = registry
        .api
        .device_list()
        .filter(|d| {
            (d.vendor_id(), d.product_id()) == (vendor, product)
                && (d.usage_page(), d.usage()) == ROYUAN_STREAM_USAGE
        })
        .map(|d| d.path().to_owned())
        .collect();
    paths.sort();
    paths.dedup();
    let mut opened = 0;
    for path in paths {
        let Ok(dev) = registry.api.open_path(&path) else {
            continue;
        };
        let (app, id) = (app.clone(), id.clone());
        thread::Builder::new()
            .name(format!("hid-stream:{id}"))
            .spawn(move || stream_loop(app, id, session, dev))
            .map_err(|error| error.to_string())?;
        opened += 1;
    }
    if opened == 0 {
        return Err("the keyboard's travel interface could not be opened".into());
    }
    if let Some(feature) = registry.features.get_mut(&id) {
        feature.streaming = true;
    }
    Ok(())
}

fn stream_loop(app: AppHandle, id: String, session: u64, dev: HidDevice) {
    let state = app.state::<HidState>();
    let mut bytes = [0; FEATURE_SIZE + 1];
    loop {
        // Short timeout so a closed board ends the thread promptly.
        let Ok(size) = dev.read_timeout(&mut bytes, 50) else {
            return;
        };
        let current = state
            .lock()
            .unwrap()
            .features
            .get(&id)
            .is_some_and(|feature| feature.session == session);
        if !current {
            return;
        }
        if size > 0 {
            let _ = app.emit(
                "hid://input",
                Report {
                    id: &id,
                    bytes: &bytes[..size],
                },
            );
        }
    }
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
    let mut registry = state.lock().unwrap();
    registry.readers.remove(&id);
    registry.features.remove(&id);
}

pub fn close_readers(app: &AppHandle) {
    if let Some(state) = app.try_state::<HidState>() {
        let mut registry = state.lock().unwrap();
        registry.readers.clear();
        registry.features.clear();
    }
}

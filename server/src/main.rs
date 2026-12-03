//! Serves the built web app (`dist/`) on loopback port 80 as http://webhid.localhost. Browsers
//! treat *.localhost as a secure context, which WebHID requires, so plain HTTP is enough.
//!
//! Every *.localhost name resolves to loopback, so port 80 receives requests meant for other local
//! sites too (e.g. a browser trying http:// first for a service that only listens on 443). Those are
//! refused by Host header instead of being answered with this app.
//!
//! Standard library only: this binary carries `cap_net_bind_service` (set once with sudo), and
//! `setcap` is lost whenever the file is rewritten, so it should rarely need rebuilding. Front-end
//! deploys only replace files under the served directory.

use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Component, Path, PathBuf};
use std::time::Duration;
use std::{env, fs, thread};

const USAGE: &str = "usage: webhid-serve <root-dir> [--host NAME] [listen-addr ...]   (default host webhid.localhost, addrs 127.0.0.1:80 [::1]:80)";
const DEFAULT_HOST: &str = "webhid.localhost";

fn main() {
    let mut args = env::args().skip(1);
    let root = args.next().unwrap_or_else(|| exit(USAGE));
    let root = fs::canonicalize(&root).unwrap_or_else(|e| exit(&format!("{root}: {e}")));
    let mut host = DEFAULT_HOST.to_string();
    let mut addrs: Vec<String> = Vec::new();
    while let Some(arg) = args.next() {
        if arg == "--host" {
            host = args
                .next()
                .unwrap_or_else(|| exit(USAGE))
                .to_ascii_lowercase();
        } else {
            addrs.push(arg);
        }
    }
    let host: &'static str = host.leak();
    if addrs.is_empty() {
        // *.localhost resolves to ::1 first in Chromium, so both loopback families are needed.
        addrs = vec!["127.0.0.1:80".into(), "[::1]:80".into()];
    }

    let mut handles = Vec::new();
    for addr in addrs {
        let listener =
            TcpListener::bind(&addr).unwrap_or_else(|e| exit(&format!("bind {addr}: {e}")));
        eprintln!("serving {} as http://{host} on {addr}", root.display());
        let root = root.clone();
        handles.push(thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let root = root.clone();
                thread::spawn(move || {
                    if let Err(e) = handle(stream, &root, host) {
                        eprintln!("request failed: {e}");
                    }
                });
            }
        }));
    }
    for h in handles {
        let _ = h.join();
    }
}

fn exit(msg: &str) -> ! {
    eprintln!("{msg}");
    std::process::exit(2)
}

fn handle(stream: TcpStream, root: &Path, host: &str) -> std::io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(10)))?;
    let mut reader = BufReader::new(stream.try_clone()?);
    let mut out = stream;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line)? == 0 {
            return Ok(());
        }
        let mut parts = line.split_whitespace();
        let (method, target) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
        let mut keep_alive = parts.next() == Some("HTTP/1.1");
        let mut request_host = None;
        // Drain headers; only Connection and Host matter here.
        loop {
            let mut h = String::new();
            if reader.read_line(&mut h)? == 0 || h.trim().is_empty() {
                break;
            }
            if let Some((name, value)) = h.split_once(':') {
                if name.eq_ignore_ascii_case("connection") {
                    keep_alive = !value.trim().eq_ignore_ascii_case("close");
                } else if name.eq_ignore_ascii_case("host") {
                    request_host = Some(value.trim().to_string());
                }
            }
        }

        if !host_matches(request_host.as_deref(), host) {
            let body = format!("this server only answers http://{host}\n");
            respond(
                &mut out,
                421,
                "text/plain; charset=utf-8",
                body.as_bytes(),
                method == "HEAD",
                false,
                "no-store",
            )?;
            return Ok(());
        }
        if method != "GET" && method != "HEAD" {
            respond(
                &mut out,
                405,
                "text/plain",
                b"method not allowed",
                method == "HEAD",
                false,
                "",
            )?;
            return Ok(());
        }
        match resolve(root, target) {
            Some((path, body)) => {
                let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
                // Vite fingerprints everything under assets/; index.html must always be revalidated.
                let cache = if target.starts_with("/assets/") {
                    "public, max-age=31536000, immutable"
                } else {
                    "no-cache"
                };
                respond(
                    &mut out,
                    200,
                    content_type(ext),
                    &body,
                    method == "HEAD",
                    keep_alive,
                    cache,
                )?;
            }
            None => respond(
                &mut out,
                404,
                "text/plain",
                b"not found",
                method == "HEAD",
                keep_alive,
                "no-cache",
            )?,
        }
        if !keep_alive {
            return Ok(());
        }
    }
}

/// Whether a Host header names `expected`, ignoring case, a port and a trailing root dot.
/// A missing header never matches: HTTP/1.1 requires it, and guessing would reopen the catch-all.
fn host_matches(header: Option<&str>, expected: &str) -> bool {
    let Some(header) = header else { return false };
    let name = match header.rsplit_once(':') {
        Some((name, port)) if port.bytes().all(|b| b.is_ascii_digit()) => name,
        _ => header,
    };
    name.strip_suffix('.')
        .unwrap_or(name)
        .eq_ignore_ascii_case(expected)
}

/// Map a request target to a file under `root`, refusing anything that escapes it.
fn resolve(root: &Path, target: &str) -> Option<(PathBuf, Vec<u8>)> {
    let path = target.split(['?', '#']).next()?;
    let decoded = percent_decode(path)?;
    let mut full = root.to_path_buf();
    for comp in Path::new(decoded.trim_start_matches('/')).components() {
        match comp {
            Component::Normal(c) => full.push(c),
            Component::CurDir => {}
            _ => return None,
        }
    }
    if full.is_dir() {
        full.push("index.html");
    }
    let canonical = fs::canonicalize(&full).ok()?;
    if !canonical.starts_with(root) {
        return None;
    }
    fs::read(&canonical).ok().map(|body| (canonical, body))
}

fn percent_decode(s: &str) -> Option<String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = std::str::from_utf8(bytes.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn content_type(ext: &str) -> &'static str {
    match ext {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}

fn respond(
    out: &mut TcpStream,
    status: u16,
    ctype: &str,
    body: &[u8],
    head: bool,
    keep_alive: bool,
    cache: &str,
) -> std::io::Result<()> {
    let reason = match status {
        200 => "OK",
        404 => "Not Found",
        421 => "Misdirected Request",
        _ => "Method Not Allowed",
    };
    let mut msg = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nX-Content-Type-Options: nosniff\r\nConnection: {}\r\n",
        body.len(),
        if keep_alive { "keep-alive" } else { "close" }
    );
    if !cache.is_empty() {
        msg.push_str(&format!("Cache-Control: {cache}\r\n"));
    }
    msg.push_str("\r\n");
    out.write_all(msg.as_bytes())?;
    if !head {
        out.write_all(body)?;
    }
    out.flush()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn site() -> (PathBuf, PathBuf) {
        let base = env::temp_dir().join(format!(
            "webhid-serve-test-{}-{:?}",
            std::process::id(),
            thread::current().id()
        ));
        let root = base.join("site");
        fs::create_dir_all(root.join("assets")).unwrap();
        fs::write(root.join("index.html"), "index").unwrap();
        fs::write(root.join("assets/app.js"), "js").unwrap();
        fs::write(base.join("secret.txt"), "secret").unwrap();
        (base, fs::canonicalize(&root).unwrap())
    }

    #[test]
    fn serves_files_and_directory_index() {
        let (_base, root) = site();
        assert_eq!(resolve(&root, "/").unwrap().1, b"index");
        assert_eq!(resolve(&root, "/assets/app.js?v=1#x").unwrap().1, b"js");
        assert_eq!(resolve(&root, "/assets/%61pp.js").unwrap().1, b"js");
    }

    #[test]
    fn refuses_paths_outside_the_root() {
        let (_base, root) = site();
        for target in [
            "/../secret.txt",
            "/assets/../../secret.txt",
            "/%2e%2e/secret.txt",
            "/%2E%2E%2Fsecret.txt",
            "/..%2fsecret.txt",
        ] {
            assert!(
                resolve(&root, target).is_none(),
                "{target} escaped the root"
            );
        }
    }

    #[test]
    fn refuses_symlinks_out_of_the_root() {
        let (base, root) = site();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(base.join("secret.txt"), root.join("link.txt")).unwrap();
            assert!(resolve(&root, "/link.txt").is_none());
        }
    }

    #[test]
    fn rejects_malformed_percent_escapes() {
        assert_eq!(percent_decode("/a%2"), None);
        assert_eq!(percent_decode("/a%zz"), None);
        assert_eq!(percent_decode("/a%20b").as_deref(), Some("/a b"));
    }

    #[test]
    fn answers_only_its_own_host_name() {
        for ok in [
            "webhid.localhost",
            "WebHID.localhost",
            "webhid.localhost:80",
            "webhid.localhost.",
            "webhid.localhost.:80",
        ] {
            assert!(host_matches(Some(ok), "webhid.localhost"), "{ok} refused");
        }
        for bad in [
            "shrine.localhost",
            "localhost",
            "127.0.0.1",
            "[::1]:80",
            "x.webhid.localhost",
            "webhid.localhost.evil",
            "",
        ] {
            assert!(
                !host_matches(Some(bad), "webhid.localhost"),
                "{bad} accepted"
            );
        }
        assert!(!host_matches(None, "webhid.localhost"));
    }
}

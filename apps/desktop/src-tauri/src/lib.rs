//! Manta's own window (ADR 0010): starts `mantad` as a child process (or reuses one already running), waits until it
//! says where it listens, then loads the daemon's web app in the window already signed in. Signing in uses the same
//! mechanism as `make start` (apps/mantad/src/launch.ts): the owner token goes in the URL's #fragment, which no server
//! ever receives, and the web app removes it from the address at once. The token is read from `<home>/token` and is
//! never logged or printed.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const DEFAULT_PORT: u16 = 7777;
const START_TIMEOUT: Duration = Duration::from_secs(60);

/// The address a started daemon says it listens on, from its log (`mantad listening on http://127.0.0.1:7777 ...`).
pub fn parse_listening(text: &str) -> Option<String> {
    let rest = text.split("mantad listening on ").nth(1)?;
    let url = rest.split_whitespace().next()?;
    (url.starts_with("http://") || url.starts_with("https://")).then(|| url.to_string())
}

/// JavaScript's `encodeURIComponent`: what the web app's `decodeURIComponent` undoes.
pub fn percent_encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// A link that signs the window in as the owner; the token is in the fragment.
pub fn login_link(url: &str, token: &str) -> String {
    format!("{}/sign-in#token={}", url.trim_end_matches('/'), percent_encode(token.trim()))
}

/// Whether a URL points at this computer only (the window must never load anything else).
pub fn is_loopback_url(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("http://") else { return false };
    let host_port = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host = if let Some(v6) = host_port.strip_prefix('[') { v6.split(']').next().unwrap_or("") } else { host_port.split(':').next().unwrap_or("") };
    matches!(host, "127.0.0.1" | "localhost" | "::1")
}

/// The port in an `http://host:port` address.
pub fn port_of(url: &str) -> Option<u16> {
    let rest = url.strip_prefix("http://")?;
    let host_port = rest.split(['/', '?', '#']).next()?;
    host_port.rsplit(':').next()?.parse().ok()
}

/// Manta's home: `MANTA_HOME` (absolute) or `~/.manta`, as the daemon resolves it.
pub fn resolve_home(manta_home: Option<&str>, user_home: Option<&str>) -> Result<PathBuf, String> {
    if let Some(h) = manta_home.map(str::trim).filter(|h| !h.is_empty()) {
        let p = PathBuf::from(h);
        return if p.is_absolute() { Ok(p) } else { Err(format!("MANTA_HOME must be an absolute path, got \"{h}\"")) };
    }
    user_home.map(|u| Path::new(u).join(".manta")).ok_or_else(|| "cannot find the home directory".to_string())
}

fn user_home() -> Option<String> {
    std::env::var("HOME").ok().or_else(|| std::env::var("USERPROFILE").ok())
}

pub fn read_token(home: &Path) -> Option<String> {
    std::fs::read_to_string(home.join("token")).ok().map(|t| t.trim().to_string()).filter(|t| !t.is_empty())
}

/// A raw `GET /health` against loopback (no HTTP client crate for one request).
pub fn alive(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut s) = TcpStream::connect_timeout(&addr, Duration::from_millis(800)) else { return false };
    let _ = s.set_read_timeout(Some(Duration::from_millis(1500)));
    if s.write_all(b"GET /health HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n").is_err() {
        return false;
    }
    let mut head = [0u8; 16];
    let n = s.read(&mut head).unwrap_or(0);
    String::from_utf8_lossy(&head[..n]).starts_with("HTTP/1.") && String::from_utf8_lossy(&head[..n]).contains(" 200")
}

/// The default port when it is free, otherwise any free port the system gives.
pub fn pick_port() -> u16 {
    if TcpListener::bind(("127.0.0.1", DEFAULT_PORT)).is_ok() {
        return DEFAULT_PORT;
    }
    TcpListener::bind(("127.0.0.1", 0)).ok().and_then(|l| l.local_addr().ok()).map(|a| a.port()).unwrap_or(DEFAULT_PORT)
}

/// Where the daemon's code and the Node that runs it are.
pub struct Locations {
    pub node: PathBuf,
    pub main_ts: PathBuf,
    pub cwd: PathBuf,
    pub web_dir: Option<PathBuf>,
}

/// Development: `MANTA_REPO` (the checkout) and the system `node`. Packaged: the bundled `manta-node` beside the app and the
/// daemon under the resource directory. `MANTA_NODE` overrides the Node binary in both.
pub fn locate(resource_dir: Option<&Path>, exe_dir: Option<&Path>) -> Result<Locations, String> {
    let exe = if cfg!(windows) { "manta-node.exe" } else { "manta-node" };
    let node = if let Ok(n) = std::env::var("MANTA_NODE") {
        PathBuf::from(n)
    } else if let Some(sibling) = exe_dir.map(|d| d.join(exe)).filter(|p| p.exists()) {
        sibling
    } else {
        PathBuf::from("node")
    };
    if let Ok(repo) = std::env::var("MANTA_REPO") {
        let repo = PathBuf::from(repo);
        let main_ts = repo.join("apps/mantad/src/main.ts");
        if !main_ts.exists() {
            return Err(format!("MANTA_REPO is set but {} does not exist", main_ts.display()));
        }
        let web = repo.join("apps/web/dist");
        return Ok(Locations { node, main_ts, cwd: repo, web_dir: web.join("index.html").exists().then_some(web) });
    }
    let res = resource_dir.ok_or("no resource directory")?;
    let daemon = res.join("daemon");
    let main_ts = daemon.join("apps/mantad/src/main.ts");
    if !main_ts.exists() {
        return Err(format!("the daemon is not bundled in this build ({} is missing); run with MANTA_REPO=<checkout> to use a checkout", main_ts.display()));
    }
    let web = daemon.join("apps/web/dist");
    Ok(Locations { node, main_ts, cwd: daemon.clone(), web_dir: web.join("index.html").exists().then_some(web) })
}

/// A running daemon the app started (and so must stop), or none when it reused one that was already running.
#[derive(Default)]
pub struct Daemon(pub Mutex<Option<Child>>);

impl Daemon {
    /// SIGTERM first so the daemon stops its editors and terminals, then a kill after a few seconds.
    pub fn stop(&self) {
        let Some(mut child) = self.0.lock().ok().and_then(|mut g| g.take()) else { return };
        #[cfg(unix)]
        {
            let _ = Command::new("kill").args(["-TERM", &child.id().to_string()]).status();
            let until = Instant::now() + Duration::from_secs(8);
            while Instant::now() < until {
                if matches!(child.try_wait(), Ok(Some(_))) {
                    return;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
        }
        let _ = child.kill();
        let _ = child.wait();
    }
}

/// The address to load: a running daemon's, or one started here (stored in `daemon`).
pub fn start_daemon(daemon: &Daemon, loc: &Locations) -> Result<String, String> {
    let wanted = std::env::var("MANTA_URL").ok().unwrap_or_else(|| format!("http://127.0.0.1:{DEFAULT_PORT}"));
    if !is_loopback_url(&wanted) {
        return Err(format!("MANTA_URL must be a loopback address, got {wanted}"));
    }
    if port_of(&wanted).is_some_and(alive) {
        return Ok(wanted);
    }
    let mut cmd = Command::new(&loc.node);
    cmd.arg(&loc.main_ts).current_dir(&loc.cwd).stdout(Stdio::piped()).stderr(Stdio::inherit()).stdin(Stdio::null());
    if std::env::var_os("MANTA_PORT").is_none() {
        cmd.env("MANTA_PORT", pick_port().to_string());
    }
    cmd.env("MANTA_PARENT_PID", std::process::id().to_string()); // the daemon stops by itself if this app dies without saying goodbye
    if std::env::var_os("MANTA_NGINX").is_none() {
        cmd.env("MANTA_NGINX", "off"); // the app is self-contained: the daemon serves the UI itself
    }
    if let Some(web) = &loc.web_dir {
        if std::env::var_os("MANTA_WEB_DIR").is_none() {
            cmd.env("MANTA_WEB_DIR", web);
        }
    }
    let mut child = cmd.spawn().map_err(|e| format!("could not start the daemon ({}): {e}", loc.node.display()))?;
    let stdout = child.stdout.take().ok_or("no daemon output")?;
    *daemon.0.lock().map_err(|_| "daemon lock")? = Some(child);
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            println!("{line}");
            if let Some(url) = parse_listening(&line) {
                let _ = tx.send(url);
            }
        }
    });
    rx.recv_timeout(START_TIMEOUT).map_err(|_| "the daemon did not start in time (see the terminal)".to_string())
}

fn show(window: &WebviewWindow, message: &str, error: bool) {
    let js = format!("(()=>{{const m=document.getElementById('msg');if(m){{m.textContent={};m.className={};}}}})()", js_string(message), if error { "'error'" } else { "''" });
    let _ = window.eval(&js);
}

fn js_string(s: &str) -> String {
    let mut out = String::from("\"");
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// Whether the window may go to a URL: its own splash page and the daemon's loopback address, nothing else.
pub fn navigation_allowed(scheme: &str, host: Option<&str>, url: &str) -> bool {
    scheme == "tauri" || host == Some("tauri.localhost") || url == "about:blank" || is_loopback_url(url)
}

pub fn run() {
    let daemon = Arc::new(Daemon::default());
    let for_exit = daemon.clone();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .setup(move |app| {
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Manta")
                .inner_size(1360.0, 860.0)
                .min_inner_size(900.0, 600.0)
                .initialization_script("window.__MANTA_DESKTOP__ = true;")
                .on_navigation(|url| navigation_allowed(url.scheme(), url.host_str(), url.as_str()))
                .build()?;
            let resource_dir = app.path().resource_dir().ok();
            let exe_dir = std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf));
            let daemon = daemon.clone();
            std::thread::spawn(move || {
                let result = (|| -> Result<String, String> {
                    let home = resolve_home(std::env::var("MANTA_HOME").ok().as_deref(), user_home().as_deref())?;
                    let loc = locate(resource_dir.as_deref(), exe_dir.as_deref())?;
                    show(&window, "Starting Manta…", false);
                    let url = start_daemon(&daemon, &loc)?;
                    let token = read_token(&home).ok_or_else(|| format!("the daemon is running but {} has no token", home.join("token").display()))?;
                    Ok(login_link(&url, &token))
                })();
                match result {
                    Ok(link) => match link.parse() {
                        Ok(u) => {
                            let _ = window.navigate(u);
                        }
                        Err(_) => show(&window, "The daemon's address is not valid.", true),
                    },
                    Err(e) => show(&window, &e, true),
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building the Manta window");
    app.run(move |_handle, event| {
        if let RunEvent::Exit = event {
            for_exit.stop();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_address_in_the_daemons_log() {
        assert_eq!(parse_listening("mantad listening on http://127.0.0.1:7777 (home /h, token in /h/token)").as_deref(), Some("http://127.0.0.1:7777"));
        assert_eq!(parse_listening("mantad listening on http://127.0.0.1:8080 behind nginx (/usr/bin/nginx)").as_deref(), Some("http://127.0.0.1:8080"));
        assert_eq!(parse_listening("mantad listening on ftp://x"), None);
        assert_eq!(parse_listening("mantad: nginx not found"), None);
    }

    #[test]
    fn the_token_goes_in_the_fragment_encoded_like_encode_uri_component() {
        assert_eq!(login_link("http://127.0.0.1:7777/", " ab+c/d\n"), "http://127.0.0.1:7777/sign-in#token=ab%2Bc%2Fd");
        assert_eq!(percent_encode("a b~!*'()-_.é"), "a%20b~!*'()-_.%C3%A9");
        let link = login_link("http://127.0.0.1:1", "t");
        assert!(link.split('#').next().unwrap().find("token").is_none(), "nothing before the # may carry the token");
    }

    #[test]
    fn only_loopback_addresses_are_loopback() {
        for ok in ["http://127.0.0.1:7777", "http://localhost:1/x", "http://[::1]:7777/"] {
            assert!(is_loopback_url(ok), "{ok}");
        }
        for bad in ["https://127.0.0.1:7777", "http://example.com", "http://127.0.0.1.evil.com", "http://evil.com/127.0.0.1", "http://localhost.evil.com:1", "file:///etc/passwd", ""] {
            assert!(!is_loopback_url(bad), "{bad}");
        }
    }

    #[test]
    fn the_window_may_only_go_to_its_splash_or_loopback() {
        assert!(navigation_allowed("tauri", Some("localhost"), "tauri://localhost/index.html"));
        assert!(navigation_allowed("http", Some("tauri.localhost"), "http://tauri.localhost/"));
        assert!(navigation_allowed("http", Some("127.0.0.1"), "http://127.0.0.1:7777/sign-in#token=x"));
        assert!(!navigation_allowed("https", Some("github.com"), "https://github.com/"));
        assert!(!navigation_allowed("http", Some("evil.com"), "http://evil.com/"));
    }

    #[test]
    fn reads_the_port_and_the_home() {
        assert_eq!(port_of("http://127.0.0.1:7795/x"), Some(7795));
        assert_eq!(port_of("http://[::1]:9/"), Some(9));
        assert_eq!(port_of("http://localhost"), None);
        // An absolute path looks different per OS ("/tmp/m" has no drive letter, so it is relative on Windows).
        let (abs, user) = if cfg!(windows) { ("C:\\tmp\\m", "C:\\Users\\u") } else { ("/tmp/m", "/home/u") };
        let dot_manta = PathBuf::from(user).join(".manta");
        assert_eq!(resolve_home(Some(abs), Some(user)).unwrap(), PathBuf::from(abs));
        assert_eq!(resolve_home(None, Some(user)).unwrap(), dot_manta);
        assert_eq!(resolve_home(Some("  "), Some(user)).unwrap(), dot_manta);
        assert!(resolve_home(Some("relative"), Some(user)).is_err());
    }

    #[test]
    fn reads_the_token_trimmed_and_ignores_an_empty_file() {
        let dir = std::env::temp_dir().join(format!("manta-desktop-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(read_token(&dir), None);
        std::fs::write(dir.join("token"), "  secret\n").unwrap();
        assert_eq!(read_token(&dir).as_deref(), Some("secret"));
        std::fs::write(dir.join("token"), "\n").unwrap();
        assert_eq!(read_token(&dir), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn js_strings_are_escaped() {
        assert_eq!(js_string("a\"b\\c\nd"), "\"a\\\"b\\\\c\\nd\"");
    }
}

import pathlib
g = pathlib.Path("third_party/gpui")
def swap(path, *pairs):
    text = (g / path).read_text(encoding="utf-8")
    for old, new in pairs:
        assert text.count(old) == 1, (path, old, text.count(old))
        text = text.replace(old, new)
    (g / path).write_text(text, encoding="utf-8")
(g / "gpui/src/turn_log.rs").write_text('''#![allow(missing_docs)]
use std::{fs::File, io::Write as _, sync::{Mutex, OnceLock}, time::{Duration, SystemTime, UNIX_EPOCH}};
fn file() -> Option<&'static Mutex<File>> {
    static FILE: OnceLock<Option<Mutex<File>>> = OnceLock::new();
    FILE.get_or_init(|| File::create(std::env::var_os("ARDIA_TURNS")?).ok().map(Mutex::new)).as_ref()
}
pub fn now() -> u128 { SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_micros() }
pub fn note(what: &str, from: u128) {
    if let Some(Ok(mut file)) = file().map(|file| file.lock()) { let _ = writeln!(file, "{what} {from} {}", now()); }
}
pub struct Span(&'static str, u128);
pub fn span(what: &'static str) -> Span { Span(what, now()) }
impl Drop for Span { fn drop(&mut self) { note(self.0, self.1); } }
pub struct Frame(u128);
pub fn frame() -> Frame { Frame(now()) }
impl Drop for Frame {
    fn drop(&mut self) {
        if let Some(extra) = std::env::var_os("ARDIA_FRAME_EXTRA").and_then(|path| std::fs::read_to_string(path).ok()).and_then(|text| text.trim().parse::<u64>().ok()) {
            std::thread::sleep(Duration::from_millis(extra));
        }
        note("D", self.0);
    }
}
''', encoding="utf-8")
swap("gpui/src/gpui.rs", ("pub mod queue;\n", "pub mod queue;\npub mod turn_log;\n"))
swap("gpui/src/window.rs",
    ("        let draw_start = self.measures_frames().then(Instant::now);\n        self.draw_phases = None;\n", "        let _logged = crate::turn_log::frame();\n        let draw_start = self.measures_frames().then(Instant::now);\n        self.draw_phases = None;\n"),
    ("    fn present(&mut self) -> bool {\n", "    fn present(&mut self) -> bool {\n        let _logged = crate::turn_log::span(\"P\");\n"),
    ("    pub fn dispatch_event(&mut self, event: PlatformInput, cx: &mut App) -> DispatchEventResult {\n", "    pub fn dispatch_event(&mut self, event: PlatformInput, cx: &mut App) -> DispatchEventResult {\n        match &event {\n            PlatformInput::KeyDown(_) => crate::turn_log::note(\"K\", crate::turn_log::now()),\n            PlatformInput::MouseDown(_) => crate::turn_log::note(\"C\", crate::turn_log::now()),\n            _ => {}\n        }\n"))
swap("gpui_linux/src/linux/platform.rs",
    ("        let _turn = gpui::main_loop::main_loop_turn();\n", "        let _turn = gpui::main_loop::main_loop_turn();\n        let _logged = gpui::turn_log::span(\"T\");\n"),
    ("    fn begin_host_turn(&self, attached: &AttachedLoop) {\n", "    fn begin_host_turn(&self, attached: &AttachedLoop) {\n        if std::env::var_os(\"ARDIA_NO_HOST_TURN\").is_some() {\n            return;\n        }\n        gpui::turn_log::note(\"H\", gpui::turn_log::now());\n"))

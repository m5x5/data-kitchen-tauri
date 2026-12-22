//! Small native helpers for the tool pages: saving an export, the RDF copy of the settings, page
//! zoom (text size) and the window's position for the settings file.
use crate::AppCtx;
use serde::{Deserialize, Serialize};

pub const MAX_TEXT: usize = 64 * 1024 * 1024;

pub fn export_name(name: &str) -> String {
    let n: String = name.chars().map(|c| if c.is_control() || matches!(c, '/' | ':' | '\\') { '-' } else { c }).take(120).collect();
    let n = n.trim_start_matches('.').trim().to_string();
    if n.is_empty() { "export.txt".into() } else { n }
}

/// Save text where the user chooses in the system's save panel. Returns the path, or null if
/// cancelled. The page only suggests a name; it cannot choose a place.
#[tauri::command]
pub async fn save_text(_ctx: tauri::State<'_, AppCtx>, name: String, text: String) -> Result<Option<String>, String> {
    if text.len() > MAX_TEXT {
        return Err("The export is too large".into());
    }
    let name = export_name(&name);
    #[cfg(feature = "e2e")]
    if let Some(e) = &_ctx.e2e {
        let p = e.shots_dir.join(&name);
        std::fs::create_dir_all(&e.shots_dir).map_err(|e| e.to_string())?;
        std::fs::write(&p, text).map_err(|e| e.to_string())?;
        return Ok(Some(p.display().to_string()));
    }
    let Some(f) = rfd::AsyncFileDialog::new().set_file_name(&name).save_file().await else { return Ok(None) };
    std::fs::write(f.path(), text).map_err(|e| format!("Could not save {}: {e}", f.path().display()))?;
    Ok(Some(f.path().display().to_string()))
}

/// The settings as Turtle next to config.json (config.ttl, as in the original Data Kitchen).
#[tauri::command]
pub fn settings_ttl_write(ctx: tauri::State<'_, AppCtx>, text: String) -> Result<String, String> {
    if text.len() > crate::store::MAX_DOC_BYTES {
        return Err("The settings are too large".into());
    }
    let dir = ctx.store.dir();
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let (p, tmp) = (dir.join("config.ttl"), dir.join("config.ttl.tmp"));
    std::fs::write(&tmp, text).and_then(|_| std::fs::rename(&tmp, &p)).map_err(|e| format!("write {}: {e}", p.display()))?;
    Ok(p.display().to_string())
}

pub fn clamp_zoom(f: f64) -> f64 {
    if f.is_finite() { f.clamp(0.5, 3.0) } else { 1.0 }
}

#[tauri::command]
pub fn set_zoom(window: crate::MainWindow, factor: f64) -> Result<(), String> {
    window.set_zoom(clamp_zoom(factor)).map_err(|e| e.to_string())
}

/// Window frame in points: position of the frame, size of the content.
#[derive(Serialize, Deserialize, Debug, Clone, Copy)]
pub struct Geometry {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[tauri::command]
pub fn window_geometry(window: crate::MainWindow) -> Result<Geometry, String> {
    let e = |e: tauri::Error| e.to_string();
    let s = window.scale_factor().map_err(e)?;
    let p = window.outer_position().map_err(e)?.to_logical::<f64>(s);
    let z = window.outer_size().map_err(e)?.to_logical::<f64>(s);
    Ok(Geometry { x: p.x, y: p.y, width: z.width, height: z.height })
}

/// Does a window at this place show enough of its title bar on some screen to be grabbed?
pub fn reachable(g: &Geometry, screens: &[Geometry]) -> bool {
    screens.iter().any(|m| g.x + g.width > m.x + 100.0 && g.x < m.x + m.width - 100.0 && g.y >= m.y - 1.0 && g.y < m.y + m.height - 40.0)
}

/// Resize and place the window; a position outside every screen centres it instead. Without a
/// position (the original's negative numbers) it is centred too.
#[tauri::command]
pub fn window_geometry_set(window: crate::MainWindow, width: f64, height: f64, x: Option<f64>, y: Option<f64>) -> Result<(), String> {
    let e = |e: tauri::Error| e.to_string();
    if !(width.is_finite() && height.is_finite()) {
        return Err("bad window size".into());
    }
    let (width, height) = (width.clamp(720.0, 10000.0), height.clamp(480.0, 10000.0));
    // set_size takes the content size without the title bar, which is drawn over the page.
    let s = window.scale_factor().map_err(e)?;
    let bar = (window.inner_position().map_err(e)?.y - window.outer_position().map_err(e)?.y).max(0) as f64 / s;
    #[cfg(target_os = "macos")]
    let (side, bar) = (0.0, bar);
    // Elsewhere the window manager's frame has borders too; without them the window would grow each time.
    #[cfg(not(target_os = "macos"))]
    let (side, bar) = {
        let (o, i) = (window.outer_size().map_err(e)?, window.inner_size().map_err(e)?);
        (o.width.saturating_sub(i.width) as f64 / s, bar.max(o.height.saturating_sub(i.height) as f64 / s))
    };
    window.set_size(tauri::LogicalSize::new(width - side, height - bar)).map_err(e)?;
    let screens: Vec<Geometry> = window
        .available_monitors()
        .map_err(e)?
        .iter()
        .map(|m| {
            let (p, z) = (m.position().to_logical::<f64>(m.scale_factor()), m.size().to_logical::<f64>(m.scale_factor()));
            Geometry { x: p.x, y: p.y, width: z.width, height: z.height }
        })
        .collect();
    match (x, y) {
        (Some(x), Some(y)) if reachable(&Geometry { x, y, width, height }, &screens) => window.set_position(tauri::LogicalPosition::new(x, y)).map_err(e),
        _ => window.center().map_err(e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn names_and_zoom() {
        assert_eq!(export_name("../../x/y.csv"), "-..-x-y.csv");
        assert_eq!(export_name(".."), "export.txt");
        assert_eq!(export_name("results.csv"), "results.csv");
        assert_eq!(clamp_zoom(f64::NAN), 1.0);
        assert_eq!(clamp_zoom(9.0), 3.0);
    }
    #[test]
    fn windows_stay_reachable() {
        let m = [Geometry { x: 0.0, y: 0.0, width: 1440.0, height: 900.0 }];
        let g = |x, y| Geometry { x, y, width: 800.0, height: 600.0 };
        assert!(reachable(&g(10.0, 30.0), &m));
        assert!(!reachable(&g(5000.0, 30.0), &m));
        assert!(!reachable(&g(10.0, -200.0), &m));
        assert!(!reachable(&g(-790.0, 30.0), &m));
    }
}

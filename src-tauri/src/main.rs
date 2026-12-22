// Prevents an extra console window on Windows in release.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() == 4 && args[1] == "--dk-pod-watchdog" {
        let app: u32 = args[2].parse().unwrap_or(0);
        let pod: u32 = args[3].parse().unwrap_or(0);
        data_kitchen_lib::pod::run_watchdog(app, pod);
    }
    data_kitchen_lib::platform::prepare();
    data_kitchen_lib::run()
}

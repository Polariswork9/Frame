fn main() {
    println!("cargo:rerun-if-changed=icons/board.ico");
    let resources =
        tauri_build::WindowsAttributes::new().append_rc_content(r#"32513 ICON "icons/board.ico""#);
    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(resources))
        .expect("Could not build Frame application resources");
}

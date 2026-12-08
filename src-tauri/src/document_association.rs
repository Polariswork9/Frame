use std::{env, ffi::OsString, io, path::Path, ptr};
use windows_sys::Win32::UI::Shell::{SHCNE_ASSOCCHANGED, SHCNF_IDLIST, SHChangeNotify};
use winreg::{RegKey, enums::*};

const PROG_ID: &str = "Studio.Frame.Board";
const EXTENSION: &str = ".frame";
const CAPABILITIES: &str = r"Software\Studio.Frame\Capabilities";

fn register(classes: &RegKey, user: &RegKey, exe: &Path, set_default: bool) -> io::Result<()> {
    let mut quoted_exe = OsString::from("\"");
    quoted_exe.push(exe);
    quoted_exe.push("\"");
    let mut icon = quoted_exe.clone();
    icon.push(",-32513");
    let mut command = quoted_exe;
    command.push(r#" --frame-open-board "%1""#);

    let (board, _) = classes.create_subkey(PROG_ID)?;
    board.set_value("", &"Frame board")?;
    board.create_subkey("DefaultIcon")?.0.set_value("", &icon)?;
    board
        .create_subkey(r"shell\open\command")?
        .0
        .set_value("", &command)?;

    let (extension, _) = classes.create_subkey(EXTENSION)?;
    extension
        .create_subkey("OpenWithProgids")?
        .0
        .set_value(PROG_ID, &"")?;

    let (capabilities, _) = user.create_subkey(CAPABILITIES)?;
    capabilities.set_value("ApplicationName", &"Frame")?;
    capabilities.set_value("ApplicationDescription", &"Open Frame reference boards.")?;
    capabilities
        .create_subkey("FileAssociations")?
        .0
        .set_value(EXTENSION, &PROG_ID)?;
    user.create_subkey(r"Software\RegisteredApplications")?
        .0
        .set_value("Frame", &CAPABILITIES)?;

    if set_default {
        extension.set_value("", &PROG_ID)?;
    }
    Ok(())
}

pub fn associate() -> Result<bool, String> {
    let user = RegKey::predef(HKEY_CURRENT_USER);
    let classes = RegKey::predef(HKEY_CLASSES_ROOT);
    let preference = user
        .open_subkey(
            r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.frame\UserChoice",
        )
        .and_then(|choice| choice.get_value::<String, _>("ProgId"))
        .ok()
        .filter(|value| !value.is_empty());
    let handler = preference.or_else(|| {
        classes
            .open_subkey(EXTENSION)
            .and_then(|extension| extension.get_value::<String, _>(""))
            .ok()
            .filter(|value| !value.is_empty())
    });
    let already_owned = handler
        .as_ref()
        .is_some_and(|value| value.eq_ignore_ascii_case(PROG_ID));
    let set_default = handler.is_none();
    let (user_classes, _) = user
        .create_subkey(r"Software\Classes")
        .map_err(crate::err)?;
    register(
        &user_classes,
        &user,
        &env::current_exe().map_err(crate::err)?,
        set_default,
    )
    .map_err(crate::err)?;
    unsafe {
        SHChangeNotify(
            SHCNE_ASSOCCHANGED as i32,
            SHCNF_IDLIST,
            ptr::null(),
            ptr::null(),
        )
    };
    if !set_default && !already_owned {
        open::that_detached("ms-settings:defaultapps?registeredAppUser=Frame")
            .map_err(crate::err)?;
    }
    Ok(set_default || already_owned)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn association_uses_resource_id_and_preserves_an_existing_default() {
        let user = RegKey::predef(HKEY_CURRENT_USER);
        let sandbox = format!(r"Software\Frame-QA-{}", uuid::Uuid::new_v4());
        let result = std::panic::catch_unwind(|| {
            let (profile, _) = user.create_subkey(&sandbox).unwrap();
            let (classes, _) = profile.create_subkey(r"Software\Classes").unwrap();
            let (extension, _) = classes.create_subkey(EXTENSION).unwrap();
            let exe = Path::new(r"C:\Test, Việt\Frame.exe");
            extension.set_value("", &"Other.Board").unwrap();
            register(&classes, &profile, exe, false).unwrap();
            assert_eq!(extension.get_value::<String, _>("").unwrap(), "Other.Board");
            let frame = classes.open_subkey(PROG_ID).unwrap();
            let icon = frame.open_subkey("DefaultIcon").unwrap();
            assert_eq!(
                icon.get_value::<String, _>("").unwrap(),
                r#""C:\Test, Việt\Frame.exe",-32513"#
            );
            let command = frame.open_subkey(r"shell\open\command").unwrap();
            assert_eq!(
                command.get_value::<String, _>("").unwrap(),
                r#""C:\Test, Việt\Frame.exe" --frame-open-board "%1""#
            );
            register(&classes, &profile, exe, true).unwrap();
            assert_eq!(extension.get_value::<String, _>("").unwrap(), PROG_ID);
        });
        user.delete_subkey_all(&sandbox).unwrap();
        if let Err(error) = result {
            std::panic::resume_unwind(error);
        }
    }
}

use std::{env, ffi::OsString, io, path::Path, ptr};
use windows_sys::Win32::UI::Shell::{SHCNE_ASSOCCHANGED, SHCNF_IDLIST, SHChangeNotify};
use winreg::{RegKey, enums::*};

const PROG_ID: &str = "Studio.Frame.Board";
const EXTENSION: &str = ".frame";
const CAPABILITIES: &str = r"Software\Studio.Frame\Capabilities";
const OPEN_COMMAND: &str = r"Studio.Frame.Board\shell\open\command";

fn quoted_path(exe: &Path) -> OsString {
    let mut quoted_exe = OsString::from("\"");
    quoted_exe.push(exe);
    quoted_exe.push("\"");
    quoted_exe
}

fn open_command(exe: &Path) -> OsString {
    let mut command = quoted_path(exe);
    command.push(r#" --frame-open-board "%1""#);
    command
}

fn register(classes: &RegKey, user: &RegKey, exe: &Path, set_default: bool) -> io::Result<()> {
    let mut icon = quoted_path(exe);
    icon.push(",-32513");

    let (board, _) = classes.create_subkey(PROG_ID)?;
    board.set_value("", &"Frame board")?;
    board.create_subkey("DefaultIcon")?.0.set_value("", &icon)?;
    classes
        .create_subkey(OPEN_COMMAND)?
        .0
        .set_value("", &open_command(exe))?;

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

fn notify_shell() {
    unsafe {
        SHChangeNotify(
            SHCNE_ASSOCCHANGED as i32,
            SHCNF_IDLIST,
            ptr::null(),
            ptr::null(),
        )
    };
}

fn register_current_user() -> io::Result<bool> {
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
    let (user_classes, _) = user.create_subkey(r"Software\Classes")?;
    register(&user_classes, &user, &env::current_exe()?, set_default)?;
    notify_shell();
    Ok(set_default || already_owned)
}

pub fn associate() -> Result<bool, String> {
    let associated = register_current_user().map_err(crate::err)?;
    if !associated {
        open::that_detached("ms-settings:defaultapps?registeredAppUser=Frame")
            .map_err(crate::err)?;
    }
    Ok(associated)
}

fn unregister(classes: &RegKey, user: &RegKey, exe: &Path) -> io::Result<()> {
    let command = match classes
        .open_subkey(OPEN_COMMAND)
        .and_then(|key| key.get_value::<OsString, _>(""))
    {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        result => result?,
    };
    if !command.eq_ignore_ascii_case(&open_command(exe)) {
        return Ok(());
    }

    let read_write = KEY_READ | KEY_WRITE;
    if let Ok(extension) = classes.open_subkey_with_flags(EXTENSION, read_write) {
        if extension
            .get_value::<String, _>("")
            .is_ok_and(|value| value.eq_ignore_ascii_case(PROG_ID))
        {
            extension.delete_value("")?;
        }
        if let Ok(open_with) = extension.open_subkey_with_flags("OpenWithProgids", read_write) {
            if open_with.get_raw_value(PROG_ID).is_ok() {
                open_with.delete_value(PROG_ID)?;
            }
        }
    }
    if let Ok(applications) =
        user.open_subkey_with_flags(r"Software\RegisteredApplications", read_write)
    {
        if applications
            .get_value::<String, _>("Frame")
            .is_ok_and(|value| value.eq_ignore_ascii_case(CAPABILITIES))
        {
            applications.delete_value("Frame")?;
            if user.open_subkey(CAPABILITIES).is_ok() {
                user.delete_subkey_all(CAPABILITIES)?;
            }
        }
    }
    classes.delete_subkey_all(PROG_ID)
}

pub fn installer_command() -> Option<io::Result<()>> {
    let command = env::args_os().nth(1)?;
    if command == "--frame-register-boards" {
        return Some(register_current_user().map(|_| ()));
    }
    if command != "--frame-unregister-boards" {
        return None;
    }
    let user = RegKey::predef(HKEY_CURRENT_USER);
    Some((|| {
        let classes = user.open_subkey_with_flags(r"Software\Classes", KEY_READ | KEY_WRITE)?;
        unregister(&classes, &user, &env::current_exe()?)?;
        notify_shell();
        Ok(())
    })())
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
            unregister(&classes, &profile, Path::new(r"C:\Another Frame\Frame.exe")).unwrap();
            assert!(classes.open_subkey(PROG_ID).is_ok());
            extension.set_value("", &"Other.Board").unwrap();
            unregister(&classes, &profile, exe).unwrap();
            assert!(classes.open_subkey(PROG_ID).is_err());
            assert_eq!(extension.get_value::<String, _>("").unwrap(), "Other.Board");
            assert!(
                extension
                    .open_subkey("OpenWithProgids")
                    .unwrap()
                    .get_raw_value(PROG_ID)
                    .is_err()
            );
            register(&classes, &profile, exe, true).unwrap();
            unregister(&classes, &profile, exe).unwrap();
            assert!(extension.get_value::<String, _>("").is_err());
            unregister(&classes, &profile, exe).unwrap();
        });
        user.delete_subkey_all(&sandbox).unwrap();
        if let Err(error) = result {
            std::panic::resume_unwind(error);
        }
    }
}

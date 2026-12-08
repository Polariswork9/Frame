use std::{env, ffi::OsString, fs, io, path::Path, ptr};
use windows_sys::Win32::UI::Shell::{
    SHCNE_ASSOCCHANGED, SHCNF_FLUSHNOWAIT, SHCNF_IDLIST, SHChangeNotify,
};
use winreg::{RegKey, enums::*};

const PROG_ID: &str = "Studio.Frame.Board";
const EXTENSION: &str = ".frame";
const CAPABILITIES: &str = r"Software\Studio.Frame\Capabilities";
const OPEN_COMMAND: &str = r"Studio.Frame.Board\shell\open\command";
const ALIAS_ICON_OWNER: &str = "Studio.Frame.ManagedIcon";
const ALIAS_ICON_BACKUP: &str = "Studio.Frame.PreviousIcon";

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

fn document_icon(exe: &Path) -> OsString {
    let mut icon = quoted_path(exe);
    icon.push(",-32513");
    icon
}

fn register(classes: &RegKey, user: &RegKey, exe: &Path, set_default: bool) -> io::Result<()> {
    let (board, _) = classes.create_subkey(PROG_ID)?;
    board.set_value("", &"Frame board")?;
    board
        .create_subkey("DefaultIcon")?
        .0
        .set_value("", &document_icon(exe))?;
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
            SHCNF_IDLIST | SHCNF_FLUSHNOWAIT,
            ptr::null(),
            ptr::null(),
        )
    };
}

fn current_handler(user: &RegKey) -> Option<String> {
    let preference = user
        .open_subkey(
            r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.frame\UserChoice",
        )
        .and_then(|choice| choice.get_value::<String, _>("ProgId"))
        .ok()
        .filter(|value| !value.is_empty());
    preference.or_else(|| {
        RegKey::predef(HKEY_CLASSES_ROOT)
            .open_subkey(EXTENSION)
            .and_then(|extension| extension.get_value::<String, _>(""))
            .ok()
            .filter(|value| !value.is_empty())
    })
}

fn command_executable(command: &str) -> Option<&Path> {
    let command = command.trim_start();
    let executable = if let Some(quoted) = command.strip_prefix('"') {
        quoted.split_once('"')?.0
    } else {
        command.split_whitespace().next()?
    };
    let executable = Path::new(executable);
    executable.is_absolute().then_some(executable)
}

fn application_alias(exe: &Path) -> Option<String> {
    Some(format!(r"Applications\{}", exe.file_name()?.to_str()?))
}

fn owned_alias(handler: Option<&str>, exe: &Path) -> Option<String> {
    let alias = application_alias(exe)?;
    if !handler?.eq_ignore_ascii_case(&alias) {
        return None;
    }
    let command = RegKey::predef(HKEY_CLASSES_ROOT)
        .open_subkey(format!(r"{alias}\shell\open\command"))
        .and_then(|key| key.get_value::<String, _>(""))
        .ok()?;
    let actual = fs::canonicalize(command_executable(&command)?).ok()?;
    let current = fs::canonicalize(exe).ok()?;
    (actual == current).then_some(alias)
}

fn repair_alias_icon(classes: &RegKey, alias: &str, exe: &Path) -> io::Result<bool> {
    let (key, _) = classes.create_subkey(format!(r"{alias}\DefaultIcon"))?;
    let icon = document_icon(exe);
    let current = key.get_value::<OsString, _>("").ok();
    if current
        .as_ref()
        .is_some_and(|value| value.eq_ignore_ascii_case(&icon))
    {
        return Ok(false);
    }
    let owner = key.get_value::<OsString, _>(ALIAS_ICON_OWNER).ok();
    if current
        .as_ref()
        .zip(owner.as_ref())
        .is_none_or(|(current, owner)| !current.eq_ignore_ascii_case(owner))
    {
        if let Ok(previous) = key.get_raw_value("") {
            key.set_raw_value(ALIAS_ICON_BACKUP, &previous)?;
        } else if key.get_raw_value(ALIAS_ICON_BACKUP).is_ok() {
            key.delete_value(ALIAS_ICON_BACKUP)?;
        }
    }
    key.set_value(ALIAS_ICON_OWNER, &icon)?;
    key.set_value("", &icon)?;
    Ok(true)
}

fn restore_alias_icon(classes: &RegKey, exe: &Path) -> io::Result<()> {
    let Some(alias) = application_alias(exe) else {
        return Ok(());
    };
    let Ok(key) =
        classes.open_subkey_with_flags(format!(r"{alias}\DefaultIcon"), KEY_READ | KEY_WRITE)
    else {
        return Ok(());
    };
    let icon = document_icon(exe);
    if !key
        .get_value::<OsString, _>(ALIAS_ICON_OWNER)
        .is_ok_and(|value| value.eq_ignore_ascii_case(&icon))
    {
        return Ok(());
    }
    let backup = key.get_raw_value(ALIAS_ICON_BACKUP).ok();
    if key
        .get_value::<OsString, _>("")
        .is_ok_and(|value| value.eq_ignore_ascii_case(&icon))
    {
        if let Some(previous) = &backup {
            key.set_raw_value("", previous)?;
        } else {
            key.delete_value("")?;
        }
    }
    if backup.is_some() {
        key.delete_value(ALIAS_ICON_BACKUP)?;
    }
    key.delete_value(ALIAS_ICON_OWNER)
}

fn register_current_user() -> io::Result<bool> {
    let user = RegKey::predef(HKEY_CURRENT_USER);
    let handler = current_handler(&user);
    let exe = env::current_exe()?;
    let alias = owned_alias(handler.as_deref(), &exe);
    let already_owned = handler
        .as_ref()
        .is_some_and(|value| value.eq_ignore_ascii_case(PROG_ID));
    let set_default = handler.is_none();
    let (user_classes, _) = user.create_subkey(r"Software\Classes")?;
    register(&user_classes, &user, &exe, set_default)?;
    if let Some(alias) = &alias {
        repair_alias_icon(&user_classes, alias, &exe)?;
    }
    notify_shell();
    Ok(set_default || already_owned || alias.is_some())
}

pub fn repair_default_icon() {
    let Ok(exe) = env::current_exe() else { return };
    let user = RegKey::predef(HKEY_CURRENT_USER);
    let Some(alias) = owned_alias(current_handler(&user).as_deref(), &exe) else {
        return;
    };
    if user
        .create_subkey(r"Software\Classes")
        .and_then(|(classes, _)| repair_alias_icon(&classes, &alias, &exe))
        .unwrap_or(false)
    {
        notify_shell();
    }
}

pub fn register_missing_for_installed_update(exe: &Path) {
    let user = RegKey::predef(HKEY_CURRENT_USER);
    if current_handler(&user).is_none()
        && user
            .create_subkey(r"Software\Classes")
            .and_then(|(classes, _)| register(&classes, &user, exe, true))
            .is_ok()
    {
        notify_shell();
    }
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
    restore_alias_icon(classes, exe)?;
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

    #[test]
    fn repair_open_with_icon_preserves_the_existing_command_and_restores_its_icon() {
        let user = RegKey::predef(HKEY_CURRENT_USER);
        let sandbox = format!(r"Software\Frame-QA-{}", uuid::Uuid::new_v4());
        let result = std::panic::catch_unwind(|| {
            let (classes, _) = user.create_subkey(&sandbox).unwrap();
            let exe = Path::new(r"C:\Test Frame\Frame.exe");
            let alias = application_alias(exe).unwrap();
            let shell = format!(r"{alias}\shell\open\command");
            let icons = format!(r"{alias}\DefaultIcon");
            let old_open = r#""C:\Test Frame\Frame.exe" "%1""#;
            let old_icon = r#""C:\Test Frame\Frame.exe",0"#;
            classes
                .create_subkey(&shell)
                .unwrap()
                .0
                .set_value("", &old_open)
                .unwrap();
            classes
                .create_subkey(&icons)
                .unwrap()
                .0
                .set_value("", &old_icon)
                .unwrap();
            assert!(repair_alias_icon(&classes, &alias, exe).unwrap());
            assert!(!repair_alias_icon(&classes, &alias, exe).unwrap());
            assert_eq!(
                classes
                    .open_subkey(&shell)
                    .unwrap()
                    .get_value::<String, _>("")
                    .unwrap(),
                old_open
            );
            assert_eq!(
                classes
                    .open_subkey(&icons)
                    .unwrap()
                    .get_value::<OsString, _>("")
                    .unwrap(),
                document_icon(exe)
            );
            restore_alias_icon(&classes, Path::new(r"C:\Other\Frame.exe")).unwrap();
            assert!(
                classes
                    .open_subkey(&icons)
                    .unwrap()
                    .get_value::<String, _>(ALIAS_ICON_OWNER)
                    .is_ok()
            );
            restore_alias_icon(&classes, exe).unwrap();
            let icon_key = classes.open_subkey(&icons).unwrap();
            assert_eq!(icon_key.get_value::<String, _>("").unwrap(), old_icon);
            assert!(icon_key.get_raw_value(ALIAS_ICON_OWNER).is_err());
            assert!(icon_key.get_raw_value(ALIAS_ICON_BACKUP).is_err());
        });
        user.delete_subkey_all(&sandbox).unwrap();
        if let Err(error) = result {
            std::panic::resume_unwind(error);
        }
    }
}

use semver::Version;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    env,
    ffi::OsStr,
    fs::{self, File, OpenOptions},
    io::{self, Read, Seek, SeekFrom, Write},
    os::windows::{fs::MetadataExt, process::CommandExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};
use tempfile::{NamedTempFile, TempPath};
use uuid::Uuid;
use winreg::{RegKey, enums::*};

use crate::{err, scene::is_board};

const REPO: &str = "youngmin2k/Frame";
const API: &str = "https://api.github.com";
const WINDOWS_ASSET: &str = "Frame-win32-x64-";
const PREVIOUS: &str = ".frame-previous-";
const MAX_DOWNLOAD: u64 = 128 * 1024 * 1024;
const MAX_EXE: u64 = 256 * 1024 * 1024;
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const REPARSE_POINT: u32 = 0x400;
const CURRENT: &str = env!("CARGO_PKG_VERSION");

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    id: u64,
    name: String,
    size: u64,
    digest: Option<String>,
}

#[derive(Debug)]
enum UpdateError {
    SignIn,
    Failed(String),
}

impl From<String> for UpdateError {
    fn from(message: String) -> Self {
        Self::Failed(message)
    }
}

impl UpdateError {
    fn message(self) -> String {
        match self {
            Self::SignIn => "Sign in to GitHub with read access to Frame and check again.".into(),
            Self::Failed(message) => message,
        }
    }
}

enum Source<'a> {
    Cli(PathBuf),
    Https {
        client: reqwest::Client,
        token: &'a str,
    },
}

fn github_cli() -> Option<PathBuf> {
    [
        "ProgramW6432",
        "ProgramFiles",
        "ProgramFiles(x86)",
        "LOCALAPPDATA",
    ]
    .iter()
    .filter_map(|key| {
        let dir = PathBuf::from(env::var_os(key)?);
        if !dir.is_absolute() {
            return None;
        }
        let path = if *key == "LOCALAPPDATA" {
            dir.join("Programs")
        } else {
            dir
        };
        Some(path.join("GitHub CLI").join("gh.exe"))
    })
    .find(|path| path.is_file())
}

fn github_command(exe: &Path, endpoint: &str) -> Command {
    let mut command = Command::new(exe);
    command
        .args(["api", "--hostname", "github.com", endpoint])
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        .env("NO_COLOR", "1")
        .env_remove("GH_DEBUG")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW);
    command
}

fn run_cli(mut command: Command, output: File, timeout: Duration) -> io::Result<bool> {
    let mut child = command.stdout(output).spawn()?;
    let deadline = Instant::now() + timeout;
    loop {
        if let Some(status) = child.try_wait()? {
            return Ok(status.success());
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Ok(false);
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn github_https(token: &str) -> Result<Source<'_>, UpdateError> {
    if token.len() > 512 || !token.bytes().all(|byte| byte.is_ascii_graphic()) {
        return Err(UpdateError::SignIn);
    }
    let client = reqwest::Client::builder()
        .user_agent(concat!("Frame/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(12))
        .timeout(Duration::from_secs(90))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(err)?;
    Ok(Source::Https { client, token })
}

fn github_request(
    client: &reqwest::Client,
    endpoint: &str,
    token: &str,
    accept: &str,
) -> reqwest::RequestBuilder {
    let request = client
        .get(format!("{API}/{endpoint}"))
        .header(reqwest::header::ACCEPT, accept)
        .header("X-GitHub-Api-Version", "2022-11-28");
    if token.is_empty() {
        request
    } else {
        request.bearer_auth(token)
    }
}

fn response_ok(response: reqwest::Response) -> Result<reqwest::Response, UpdateError> {
    use reqwest::StatusCode;
    match response.status() {
        status if status.is_success() => Ok(response),
        StatusCode::UNAUTHORIZED | StatusCode::NOT_FOUND => Err(UpdateError::SignIn),
        StatusCode::FORBIDDEN
            if response
                .headers()
                .get("x-ratelimit-remaining")
                .is_some_and(|limit| limit == "0") =>
        {
            Err("GitHub's API rate limit was reached. Try again later."
                .to_owned()
                .into())
        }
        StatusCode::FORBIDDEN => Err(UpdateError::SignIn),
        status => Err(format!("GitHub returned HTTP {}. Try again later.", status.as_u16()).into()),
    }
}

async fn releases(token: &str) -> Result<(Source<'_>, Vec<Release>), UpdateError> {
    let endpoint = format!("repos/{REPO}/releases?per_page=30");
    if token.is_empty() {
        if let Some(exe) = github_cli() {
            let cli = exe.clone();
            let route = endpoint.clone();
            let result = tauri::async_runtime::spawn_blocking(move || {
                let mut output = tempfile::tempfile().ok()?;
                if !run_cli(
                    github_command(&cli, &route),
                    output.try_clone().ok()?,
                    Duration::from_secs(15),
                )
                .ok()?
                {
                    return None;
                }
                output.seek(SeekFrom::Start(0)).ok()?;
                serde_json::from_reader(output).ok()
            })
            .await
            .map_err(err)?;
            if let Some(list) = result {
                return Ok((Source::Cli(exe), list));
            }
        }
    }
    let source = github_https(token)?;
    let Source::Https { ref client, token } = source else {
        unreachable!()
    };
    let response = github_request(client, &endpoint, token, "application/vnd.github+json")
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|_| "Could not check GitHub. Check your connection and try again.".to_owned())?;
    let data = response_ok(response)?
        .bytes()
        .await
        .map_err(|_| "Could not read the GitHub release list.".to_owned())?;
    let list = serde_json::from_slice(&data)
        .map_err(|_| "GitHub returned an unreadable release list.".to_owned())?;
    Ok((source, list))
}

fn choose_update<'a>(releases: &'a [Release], current: &Version) -> Option<(Version, &'a Asset)> {
    releases
        .iter()
        .filter_map(|release| {
            if release.draft || release.prerelease {
                return None;
            }
            let version = Version::parse(release.tag_name.strip_prefix('v')?).ok()?;
            if !version.pre.is_empty() || !version.build.is_empty() || &version <= current {
                return None;
            }
            let expected = format!("{WINDOWS_ASSET}{version}.zip");
            let asset = release.assets.iter().find(|asset| {
                asset.name == expected
                    && asset.size > 0
                    && asset.size <= MAX_DOWNLOAD
                    && valid_digest(asset).is_some()
            })?;
            Some((version, asset))
        })
        .max_by(|(a, _), (b, _)| a.cmp(b))
}

fn valid_digest(asset: &Asset) -> Option<&str> {
    let value = asset.digest.as_deref()?.strip_prefix("sha256:")?;
    (value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())).then_some(value)
}

pub async fn check(token: &str) -> Result<Value, String> {
    let releases = match releases(token).await {
        Ok((_, list)) => list,
        Err(UpdateError::SignIn) => return Ok(json!({"current": CURRENT, "status": "sign-in"})),
        Err(error) => return Err(error.message()),
    };
    let current = Version::parse(CURRENT).map_err(err)?;
    let update = choose_update(&releases, &current)
        .map(|(version, asset)| json!({"version":version.to_string(),"bytes":asset.size}));
    Ok(
        json!({"current":CURRENT,"status":if update.is_some(){"ready"}else{"current"},"update":update}),
    )
}

async fn download(
    source: Source<'_>,
    asset: &Asset,
    file: &mut NamedTempFile,
) -> Result<(), UpdateError> {
    let endpoint = format!("repos/{REPO}/releases/assets/{}", asset.id);
    match source {
        Source::Cli(exe) => {
            let output = file.reopen().map_err(err)?;
            let success = tauri::async_runtime::spawn_blocking(move || {
                let mut command = github_command(&exe, &endpoint);
                command.args(["--header", "Accept: application/octet-stream"]);
                run_cli(command, output, Duration::from_secs(90)).unwrap_or(false)
            })
            .await
            .map_err(err)?;
            if !success {
                return Err(
                    "GitHub CLI could not download the release. Check your GitHub sign-in."
                        .to_owned()
                        .into(),
                );
            }
        }
        Source::Https { client, token } => {
            let response = github_request(&client, &endpoint, token, "application/octet-stream")
                .send()
                .await
                .map_err(|_| "Could not start the GitHub download.".to_owned())?;
            let mut response = if response.status().is_redirection() {
                let url = response
                    .headers()
                    .get(reqwest::header::LOCATION)
                    .and_then(|value| value.to_str().ok())
                    .and_then(|value| url::Url::parse(value).ok())
                    .filter(github_download_url)
                    .ok_or_else(|| "GitHub returned an unexpected download location.".to_owned())?;
                response_ok(
                    client
                        .get(url)
                        .send()
                        .await
                        .map_err(|_| "Could not open the GitHub download.".to_owned())?,
                )?
            } else {
                response_ok(response)?
            };
            let mut count = 0;
            while let Some(chunk) = response
                .chunk()
                .await
                .map_err(|_| "The download was interrupted.".to_owned())?
            {
                count += chunk.len() as u64;
                if count > asset.size {
                    return Err("The download is larger than GitHub reported."
                        .to_owned()
                        .into());
                }
                file.write_all(&chunk).map_err(err)?;
            }
        }
    }
    Ok(())
}

fn github_download_url(url: &url::Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && matches!(
            url.host_str(),
            Some(
                "release-assets.githubusercontent.com"
                    | "objects.githubusercontent.com"
                    | "github-releases.githubusercontent.com"
            )
        )
}

fn verify_and_extract(
    file: NamedTempFile,
    asset: &Asset,
    directory: &Path,
) -> Result<TempPath, String> {
    let mut archive = file.reopen().map_err(err)?;
    if archive.metadata().map_err(err)?.len() != asset.size {
        return Err("GitHub returned an incomplete update.".into());
    }
    let digest = file_digest(&mut archive).map_err(err)?;
    if !valid_digest(asset).is_some_and(|expected| digest.eq_ignore_ascii_case(expected)) {
        return Err("The update failed its SHA-256 integrity check.".into());
    }
    archive.seek(SeekFrom::Start(0)).map_err(err)?;
    let mut archive = zip::ZipArchive::new(archive).map_err(err)?;
    let mut exe = archive
        .by_name("Frame.exe")
        .map_err(|_| "Frame.exe is missing from the update ZIP.".to_owned())?;
    if !exe.is_file() || exe.size() == 0 || exe.size() > MAX_EXE {
        return Err("The update ZIP contains an invalid executable.".into());
    }
    let mut staged = tempfile::Builder::new()
        .prefix(".frame-update-")
        .suffix(".exe")
        .tempfile_in(directory)
        .map_err(err)?;
    let copied = io::copy(&mut exe.by_ref().take(MAX_EXE + 1), &mut staged).map_err(err)?;
    if copied != exe.size() || !windows_x64(staged.as_file_mut()).map_err(err)? {
        return Err("The update is not a Windows x64 executable.".into());
    }
    staged.as_file().sync_all().map_err(err)?;
    Ok(staged.into_temp_path())
}

fn file_digest(reader: &mut impl Read) -> io::Result<String> {
    let mut hash = Sha256::new();
    let mut block = [0u8; 32 * 1024];
    loop {
        let count = reader.read(&mut block)?;
        if count == 0 {
            break;
        }
        hash.update(&block[..count]);
    }
    Ok(hash
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect())
}

fn windows_x64(file: &mut File) -> io::Result<bool> {
    let mut dos_header = [0u8; 64];
    file.seek(SeekFrom::Start(0))?;
    file.read_exact(&mut dos_header)?;
    if &dos_header[..2] != b"MZ" {
        return Ok(false);
    }
    let offset = u32::from_le_bytes(dos_header[60..64].try_into().unwrap());
    file.seek(SeekFrom::Start(offset.into()))?;
    let mut header = [0u8; 6];
    file.read_exact(&mut header)?;
    Ok(&header == b"PE\0\0\x64\x86")
}

pub struct PreparedUpdate {
    target: PathBuf,
    staged: TempPath,
    lock: File,
}

pub async fn prepare(profile: &Path, version: &str, token: &str) -> Result<PreparedUpdate, String> {
    fs::create_dir_all(profile).map_err(err)?;
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(profile.join("update.lock"))
        .map_err(err)?;
    lock.try_lock()
        .map_err(|_| "Frame is already updating in another window.".to_owned())?;
    let target = env::current_exe().and_then(fs::canonicalize).map_err(err)?;
    let directory = target
        .parent()
        .ok_or("Frame's folder is unavailable.")?
        .to_path_buf();
    let (source, list) = releases(token).await.map_err(UpdateError::message)?;
    let current = Version::parse(CURRENT).map_err(err)?;
    let (_, asset) = choose_update(&list, &current)
        .filter(|(next, _)| next.to_string() == version)
        .ok_or("The release has changed. Check for updates again.")?;
    let mut file = tempfile::Builder::new()
        .prefix("frame-release-")
        .tempfile()
        .map_err(err)?;
    download(source, asset, &mut file)
        .await
        .map_err(UpdateError::message)?;
    let asset = Asset {
        id: asset.id,
        name: asset.name.clone(),
        size: asset.size,
        digest: asset.digest.clone(),
    };
    let staged =
        tauri::async_runtime::spawn_blocking(move || verify_and_extract(file, &asset, &directory))
            .await
            .map_err(err)??;
    Ok(PreparedUpdate {
        target,
        staged,
        lock,
    })
}

pub struct Restart {
    target: PathBuf,
    backup: PathBuf,
    board: Option<PathBuf>,
    _lock: File,
}

impl PreparedUpdate {
    pub fn install(self, board: Option<PathBuf>) -> Result<Restart, String> {
        let backup = self
            .target
            .with_file_name(format!("{PREVIOUS}{}.exe", Uuid::new_v4()));
        fs::rename(&self.target, &backup)
            .map_err(|error| format!("Could not replace Frame.exe in this folder: {error}"))?;
        if let Err(error) = self.staged.persist_noclobber(&self.target) {
            if let Err(rollback) = fs::rename(&backup, &self.target) {
                return Err(format!(
                    "Could not install the update. The previous executable is at {} ({rollback}).",
                    backup.display()
                ));
            }
            return Err(format!("Could not install the update: {error}"));
        }
        Ok(Restart {
            target: self.target,
            backup,
            board,
            _lock: self.lock,
        })
    }
}

impl Restart {
    pub fn launch(self) -> Result<(), String> {
        let mut command = Command::new(&self.target);
        command.arg("--frame-update-backup").arg(
            self.backup
                .file_name()
                .ok_or("Update backup is unavailable.")?,
        );
        if let Some(board) = self.board {
            command.arg("--frame-open-board").arg(board);
        }
        command.spawn().map(|_| ()).map_err(|error| {
            format!(
                "Frame was updated. Reopen {} to continue. ({error})",
                self.target.display()
            )
        })
    }
}

pub fn startup() -> Option<PathBuf> {
    let mut args = env::args_os().skip(1);
    let mut board = None;
    while let Some(arg) = args.next() {
        if arg == "--frame-update-backup" {
            if let Some(backup) = args.next() {
                clean_backup(&backup);
            }
        } else if arg == "--frame-open-board" {
            board = args
                .next()
                .map(PathBuf::from)
                .filter(|path| path.is_file() && is_board(path));
        } else if board.is_none() {
            let path = PathBuf::from(arg);
            if is_board(&path) && path.is_file() {
                board = Some(path);
            }
        }
    }
    board
}

fn clean_backup(name: &OsStr) {
    let valid = name
        .to_str()
        .and_then(|name| name.strip_prefix(PREVIOUS))
        .and_then(|name| name.strip_suffix(".exe"))
        .and_then(|name| Uuid::parse_str(name).ok());
    if valid.is_none() {
        return;
    }
    let Ok(exe) = env::current_exe() else {
        return;
    };
    refresh_installed_version(&exe);
    let path = exe.with_file_name(name);
    std::thread::spawn(move || {
        for _ in 0..20 {
            let regular = fs::symlink_metadata(&path)
                .is_ok_and(|info| info.is_file() && info.file_attributes() & REPARSE_POINT == 0);
            if !regular || fs::remove_file(&path).is_ok() {
                break;
            }
            std::thread::sleep(Duration::from_millis(250));
        }
    });
}

fn refresh_installed_version(exe: &Path) {
    let user = RegKey::predef(HKEY_CURRENT_USER);
    let Ok(entry) = user.open_subkey_with_flags(
        r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Frame",
        KEY_QUERY_VALUE | KEY_SET_VALUE,
    ) else {
        return;
    };
    let Ok(location) = entry.get_value::<String, _>("InstallLocation") else {
        return;
    };
    let Ok(binary) = entry.get_value::<String, _>("MainBinaryName") else {
        return;
    };
    let installed = Path::new(location.trim_matches('"')).join(binary);
    if let (Ok(installed), Ok(current)) = (fs::canonicalize(installed), fs::canonicalize(exe)) {
        if installed == current {
            let _ = entry.set_value("DisplayVersion", &CURRENT);
            crate::document_association::register_missing_for_installed_update(exe);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

    fn release(version: &str, digest: Option<String>) -> Release {
        Release {
            tag_name: format!("v{version}"),
            draft: false,
            prerelease: false,
            assets: vec![Asset {
                id: 123,
                name: format!("{WINDOWS_ASSET}{version}.zip"),
                size: 48,
                digest,
            }],
        }
    }

    #[test]
    fn selects_only_a_newer_verified_stable_windows_package() {
        let digest = Some(format!("sha256:{}", "a".repeat(64)));
        let mut draft = release("3.0.0", digest.clone());
        draft.draft = true;
        let mut obsolete_extension = release("2.9.0", digest.clone());
        obsolete_extension.assets[0].name = "FrameInstaller.exe".into();
        let releases = [
            release("2.10.0", digest.clone()),
            release("4.0.0-rc.1", digest.clone()),
            draft,
            obsolete_extension,
            release("2.11.0", None),
            release("2.7.9", digest),
        ];
        let current = Version::parse("2.7.0").unwrap();
        assert_eq!(
            choose_update(&releases, &current).unwrap().0,
            Version::parse("2.10.0").unwrap()
        );
        assert!(choose_update(&releases, &Version::parse("2.10.0").unwrap()).is_none());
    }

    #[test]
    fn verifies_bytes_before_extracting_only_the_amd64_executable() {
        let directory = tempfile::tempdir().unwrap();
        let mut file = NamedTempFile::new().unwrap();
        let mut exe = [0u8; 80];
        exe[..2].copy_from_slice(b"MZ");
        exe[60] = 64;
        exe[64..70].copy_from_slice(b"PE\0\0\x64\x86");
        {
            let mut zip = ZipWriter::new(file.as_file_mut());
            let options =
                SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            zip.start_file("Frame.exe", options).unwrap();
            zip.write_all(&exe).unwrap();
            zip.start_file("extra.txt", options).unwrap();
            zip.write_all(b"not used by updater").unwrap();
            zip.finish().unwrap();
        }
        let mut copy = file.reopen().unwrap();
        let size = copy.metadata().unwrap().len();
        let digest = file_digest(&mut copy).unwrap();
        let mut corrupted = NamedTempFile::new().unwrap();
        file.as_file_mut().rewind().unwrap();
        io::copy(file.as_file_mut(), &mut corrupted).unwrap();
        corrupted.as_file_mut().rewind().unwrap();
        corrupted.write_all(b"ZZ").unwrap();
        let asset = Asset {
            id: 1,
            name: "test.zip".into(),
            size,
            digest: Some(format!("sha256:{digest}")),
        };
        assert!(
            verify_and_extract(corrupted, &asset, directory.path())
                .unwrap_err()
                .contains("SHA-256")
        );
        let staged = verify_and_extract(file, &asset, directory.path()).unwrap();
        assert_eq!(fs::read(staged.as_ref() as &Path).unwrap(), exe);
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    }

    #[test]
    fn accepts_only_github_https_asset_redirects() {
        assert!(github_download_url(
            &url::Url::parse("https://release-assets.githubusercontent.com/blob?sig=a").unwrap()
        ));
        for url in [
            "http://release-assets.githubusercontent.com",
            "https://release-assets.githubusercontent.com.example.org",
            "https://release-assets.githubusercontent.com:444",
            "https://login@release-assets.githubusercontent.com",
        ] {
            assert!(!github_download_url(&url::Url::parse(url).unwrap()));
        }
    }
}

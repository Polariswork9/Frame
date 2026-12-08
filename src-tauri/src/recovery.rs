use crate::{board_bundle, err};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File, OpenOptions},
    io::{self, BufReader},
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{SystemTime, UNIX_EPOCH},
};
use tempfile::{Builder, NamedTempFile};
use uuid::Uuid;

const SNAPSHOT: &str = "snapshot.json";
const OWNER: &str = "owner.lock";

#[derive(PartialEq)]
struct SourceFile {
    path: PathBuf,
    name: String,
    bytes: u64,
    modified: Option<SystemTime>,
}

struct Retained {
    directory: Uuid,
    name: String,
    files: Vec<SourceFile>,
}

pub struct Recovery {
    root: PathBuf,
    current: PathBuf,
    _owner: File,
    retained: Mutex<HashMap<PathBuf, Retained>>,
    closed: AtomicBool,
}

fn remove_tree(parent: &Path, path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Ok(());
    }
    let parent = parent.canonicalize().map_err(err)?;
    let resolved = path.canonicalize().map_err(err)?;
    if resolved.parent() != Some(parent.as_path()) || resolved.file_name() != path.file_name() {
        return Err("Invalid recovery directory.".into());
    }
    fs::remove_dir_all(resolved).map_err(err)
}

fn layout(path: &Path) -> Result<Vec<SourceFile>, String> {
    board_bundle::media_layout(path)?
        .into_iter()
        .map(|(path, name)| {
            let meta = fs::metadata(&path).map_err(err)?;
            Ok(SourceFile {
                path,
                name,
                bytes: meta.len(),
                modified: meta.modified().ok(),
            })
        })
        .collect()
}

fn copy_file(source: &Path, target: &Path, bytes: u64) -> Result<(), String> {
    fs::create_dir_all(target.parent().ok_or("Invalid recovery file.")?).map_err(err)?;
    let mut source = File::open(source).map_err(err)?;
    let mut dest = File::create_new(target).map_err(err)?;
    if io::copy(&mut source, &mut dest).map_err(err)? != bytes {
        return Err("A media file changed while creating recovery data.".into());
    }
    dest.sync_all().map_err(err)
}

fn copy_assets(source: &Path, target: &Path) -> Result<(), String> {
    if !fs::symlink_metadata(source)
        .map_err(err)?
        .file_type()
        .is_dir()
        || source.canonicalize().map_err(err)? != source
    {
        return Err("Invalid retained media directory.".into());
    }
    for entry in fs::read_dir(source).map_err(err)? {
        let entry = entry.map_err(err)?;
        let kind = entry.file_type().map_err(err)?;
        let dest = target.join(entry.file_name());
        if kind.is_dir() {
            copy_assets(&entry.path(), &dest)?;
        } else if kind.is_file() {
            copy_file(&entry.path(), &dest, entry.metadata().map_err(err)?.len())?;
        } else {
            return Err("Invalid retained media.".into());
        }
    }
    Ok(())
}

fn manifest(directory: &Path) -> Result<Value, String> {
    let input = File::open(directory.join(SNAPSHOT)).map_err(err)?;
    serde_json::from_reader(BufReader::new(input)).map_err(err)
}

impl Recovery {
    pub fn new(profile: &Path) -> Result<Self, String> {
        let root = profile.join("recovery");
        fs::create_dir_all(&root).map_err(err)?;
        let root = root.canonicalize().map_err(err)?;
        let current = root.join(Uuid::new_v4().to_string());
        fs::create_dir(&current).map_err(err)?;
        let owner = OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .open(current.join(OWNER))
            .map_err(err)?;
        owner.lock().map_err(err)?;
        Ok(Self {
            root,
            current,
            _owner: owner,
            retained: Mutex::default(),
            closed: AtomicBool::new(false),
        })
    }

    pub fn write(
        &self,
        mut data: Value,
        title: &str,
        allowed: &HashSet<PathBuf>,
    ) -> Result<(), String> {
        let mut cache = self.retained.lock().map_err(err)?;
        if self.closed.load(Ordering::Relaxed) {
            return Ok(());
        }
        let elements = data
            .get_mut("elements")
            .and_then(Value::as_array_mut)
            .ok_or("Invalid board.")?;
        let mut used = HashSet::new();
        let mut paths = HashMap::<PathBuf, Option<String>>::new();
        for element in elements {
            if board_bundle::external_reference(element) {
                continue;
            }
            let source = PathBuf::from(element["path"].as_str().ok_or("Invalid media path.")?);
            let retained = if let Some(existing) = paths.get(&source) {
                existing.clone()
            } else {
                if allowed.contains(&source) {
                    if let Ok(files) = layout(&source) {
                        if !cache.get(&source).is_some_and(|asset| asset.files == files) {
                            let id = Uuid::new_v4();
                            let prefix = format!("assets/{id}");
                            for file in &files {
                                let name =
                                    board_bundle::asset_name(&format!("{prefix}/{}", file.name))?;
                                copy_file(&file.path, &self.current.join(name), file.bytes)?;
                            }
                            let name =
                                format!("{prefix}/{}", files.first().ok_or("Missing media.")?.name);
                            cache.insert(
                                source.clone(),
                                Retained {
                                    directory: id,
                                    name,
                                    files,
                                },
                            );
                        }
                    }
                }
                let result = cache.get(&source).map(|asset| asset.name.clone());
                paths.insert(source.clone(), result.clone());
                result
            };
            if let Some(retained) = retained {
                element["path"] = json!(retained);
                used.insert(source);
            }
        }
        let mut temp = NamedTempFile::new_in(&self.current).map_err(err)?;
        serde_json::to_writer(
            &mut temp,
            &json!({"title": title.chars().take(100).collect::<String>(), "scene":data}),
        )
        .map_err(err)?;
        temp.as_file().sync_all().map_err(err)?;
        temp.persist(self.current.join(SNAPSHOT)).map_err(err)?;
        cache.retain(|source, _| used.contains(source));
        let live: HashSet<_> = cache
            .values()
            .map(|asset| asset.directory.to_string())
            .collect();
        let assets = self.current.join("assets");
        if let Ok(children) = fs::read_dir(&assets) {
            for child in children.flatten() {
                if !live.contains(&child.file_name().to_string_lossy().into_owned()) {
                    let _ = remove_tree(&assets, &child.path());
                }
            }
        }
        Ok(())
    }

    pub fn clear(&self) -> Result<(), String> {
        let mut cache = self.retained.lock().map_err(err)?;
        match fs::remove_file(self.current.join(SNAPSHOT)) {
            Ok(()) => (),
            Err(error) if error.kind() == io::ErrorKind::NotFound => (),
            Err(error) => return Err(err(error)),
        }
        cache.clear();
        remove_tree(&self.current, &self.current.join("assets"))
    }

    pub fn close(&self) -> Result<(), String> {
        self.closed.store(true, Ordering::Relaxed);
        self.clear()
    }

    fn closed_session(&self, id: Uuid) -> Result<(PathBuf, File), String> {
        let path = self.root.join(id.to_string());
        if path == self.current || path.canonicalize().map_err(err)? != path {
            return Err("This recovery belongs to an active or invalid session.".into());
        }
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .open(path.join(OWNER))
            .map_err(err)?;
        lock.try_lock()
            .map_err(|_| "This recovery belongs to an active session.".to_owned())?;
        Ok((path, lock))
    }

    pub fn list(&self) -> Result<Vec<Value>, String> {
        let mut drafts = Vec::new();
        for child in fs::read_dir(&self.root).map_err(err)?.flatten() {
            let Ok(id) = Uuid::parse_str(&child.file_name().to_string_lossy()) else {
                continue;
            };
            let Ok((folder, lock)) = self.closed_session(id) else {
                continue;
            };
            if !folder.join(SNAPSHOT).is_file() {
                drop(lock);
                let _ = remove_tree(&self.root, &folder);
                continue;
            }
            let Ok(data) = manifest(&folder) else {
                continue;
            };
            let modified = fs::metadata(folder.join(SNAPSHOT))
                .and_then(|m| m.modified())
                .ok()
                .and_then(|date| date.duration_since(UNIX_EPOCH).ok())
                .map(|date| date.as_millis() as u64)
                .unwrap_or(0);
            drafts.push(
                json!({ "id": id.to_string(), "title": data["title"], "modified": modified,
                "references": data["scene"]["elements"].as_array().map_or(0, Vec::len) }),
            );
        }
        drafts.sort_by_key(|entry| std::cmp::Reverse(entry["modified"].as_u64()));
        Ok(drafts)
    }

    pub fn restore(&self, id: Uuid, workspace: &Path) -> Result<(Value, PathBuf), String> {
        let (source, _lock) = self.closed_session(id)?;
        let mut snapshot = manifest(&source)?;
        let data = snapshot["scene"].take();
        let output = Builder::new()
            .prefix("recovered-")
            .tempdir_in(workspace)
            .map_err(err)?;
        let mut copied = HashSet::new();
        for element in data["elements"]
            .as_array()
            .ok_or("Invalid recovery board.")?
        {
            if board_bundle::external_reference(element) {
                continue;
            }
            let path = element["path"]
                .as_str()
                .ok_or("Invalid recovery reference.")?;
            if !path.starts_with("assets/") {
                continue;
            }
            let rel = board_bundle::asset_name(path)?;
            let id = rel.components().nth(1).ok_or("Invalid retained asset.")?;
            let relative = Path::new("assets").join(id);
            if copied.insert(relative.clone()) {
                copy_assets(&source.join(&relative), &output.path().join(relative))?;
            }
        }
        Ok((data, output.keep()))
    }

    pub fn discard(&self, id: Uuid) -> Result<(), String> {
        let (folder, lock) = self.closed_session(id)?;
        fs::remove_file(folder.join(SNAPSHOT)).map_err(err)?;
        drop(lock);
        remove_tree(&self.root, &folder)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snapshots_reuse_assets_and_restore_after_the_original_disappears() {
        let profile = tempfile::tempdir().unwrap();
        let workspace = tempfile::tempdir().unwrap();
        let clip = workspace.path().join("reference.webm");
        fs::write(&clip, b"original video").unwrap();
        let writer = Recovery::new(profile.path()).unwrap();
        let observer = Recovery::new(profile.path()).unwrap();
        let id = Uuid::parse_str(&writer.current.file_name().unwrap().to_string_lossy()).unwrap();
        let allowed = HashSet::from([clip.clone()]);
        let mut scene = json!({"elements": [
            {"type":"video", "path":clip},
            {"type":"video", "path":clip},
            {"type":"website", "path":"https://example.com"},
            {"type":"text", "path":"Before"}
        ]});
        writer.write(scene.clone(), "Draft", &allowed).unwrap();
        assert!(observer.list().unwrap().is_empty());
        assert!(observer.restore(id, workspace.path()).is_err());
        let first = manifest(&writer.current).unwrap();
        scene["elements"][3]["path"] = "After".into();
        writer.write(scene, "Draft", &allowed).unwrap();
        let second = manifest(&writer.current).unwrap();
        assert_eq!(
            first["scene"]["elements"][0]["path"],
            second["scene"]["elements"][0]["path"]
        );
        assert_eq!(
            fs::read_dir(writer.current.join("assets")).unwrap().count(),
            1
        );
        drop(writer);
        fs::remove_file(&clip).unwrap();
        assert_eq!(observer.list().unwrap()[0]["id"], id.to_string());
        let (scene, folder) = observer.restore(id, workspace.path()).unwrap();
        assert_eq!(scene["elements"][3]["path"], "After");
        assert_eq!(scene["elements"][0]["path"], scene["elements"][1]["path"]);
        assert_eq!(
            fs::read(folder.join(scene["elements"][0]["path"].as_str().unwrap())).unwrap(),
            b"original video"
        );
        observer.discard(id).unwrap();
        assert!(observer.list().unwrap().is_empty());
    }

    #[test]
    fn direct_save_health_deduplicates_media_and_reports_unavailable_sources() {
        let folder = tempfile::tempdir().unwrap();
        let clip = folder.path().join("clip.mp4");
        let missing = folder.path().join("missing.png");
        fs::write(&clip, b"12345").unwrap();
        let report = board_bundle::health(
            &json!({"elements": [
                {"type":"video", "path":clip}, {"type":"video", "path":clip},
                {"type":"image", "path":missing}, {"type":"website", "path":"https://example.com"}
            ]}),
            &HashSet::from([clip]),
        )
        .unwrap();
        assert_eq!(report["estimatedBytes"], 5);
        assert_eq!(report["local"].as_array().unwrap().len(), 1);
        assert_eq!(report["missing"].as_array().unwrap().len(), 1);
        assert_eq!(report["online"][0], "https://example.com");
    }

    #[test]
    fn listing_prunes_empty_closed_sessions_and_preserves_live_sessions() {
        let profile = tempfile::tempdir().unwrap();
        let orphan = Recovery::new(profile.path()).unwrap();
        let abandoned = orphan.current.clone();
        drop(orphan);
        let observer = Recovery::new(profile.path()).unwrap();
        let other = Recovery::new(profile.path()).unwrap();
        assert!(observer.list().unwrap().is_empty());
        assert!(!abandoned.exists());
        assert!(other.current.is_dir());
    }
}

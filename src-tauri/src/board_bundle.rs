use crate::{err, model_assets, scene};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::{self, BufRead, BufReader, Seek},
    path::{Path, PathBuf},
};
use tempfile::{Builder, NamedTempFile};
use uuid::Uuid;
use zip::{CompressionMethod, ZipArchive, ZipWriter, write::SimpleFileOptions};

const MANIFEST: &str = "scene.json";

fn elements_mut(data: &mut Value) -> Result<&mut Vec<Value>, String> {
    data.get_mut("elements")
        .and_then(Value::as_array_mut)
        .ok_or_else(|| "This file is not a Frame board.".into())
}

pub(crate) fn external_reference(element: &Value) -> bool {
    let path = element["path"].as_str().unwrap_or_default();
    matches!(element["type"].as_str(), Some("text" | "drawing"))
        || path.starts_with("data:image/")
        || scene::web_url(path).is_some()
}

pub(crate) fn asset_name(name: &str) -> Result<PathBuf, String> {
    let mut segments = name.split('/');
    if segments.next() != Some("assets") {
        return Err(format!("Invalid packaged asset path: {name}"));
    }
    let mut path = PathBuf::from("assets");
    let mut count = 0;
    for part in segments {
        let reserved = part
            .split('.')
            .next()
            .unwrap_or_default()
            .to_ascii_uppercase();
        if part.is_empty()
            || part == "."
            || part == ".."
            || part.ends_with(['.', ' '])
            || part.contains(['\\', ':', '*', '?', '"', '<', '>', '|'])
            || part.chars().any(char::is_control)
            || matches!(
                reserved.as_str(),
                "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
            )
            || (reserved.starts_with("COM") || reserved.starts_with("LPT"))
                && matches!(
                    reserved.get(3..),
                    Some("1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³")
                )
        {
            return Err(format!("Invalid packaged asset path: {name}"));
        }
        path.push(part);
        count += 1;
    }
    if count < 2 {
        return Err(format!("Invalid packaged asset path: {name}"));
    }
    Ok(path)
}

fn write_asset(zip: &mut ZipWriter<&mut File>, source: &Path, name: &str) -> Result<(), String> {
    asset_name(name)?;
    let mut file = File::open(source)
        .map_err(|error| format!("Could not include {}: {error}", source.display()))?;
    let size = file.metadata().map_err(err)?.len();
    zip.start_file(
        name,
        SimpleFileOptions::default()
            .compression_method(CompressionMethod::Stored)
            .large_file(size >= u32::MAX as u64),
    )
    .map_err(err)?;
    if io::copy(&mut file, zip).map_err(err)? != size {
        return Err(format!("Media changed while saving: {}", source.display()));
    }
    Ok(())
}

pub(crate) fn media_layout(path: &Path) -> Result<Vec<(PathBuf, String)>, String> {
    let mut files = vec![(path.to_path_buf(), path.to_path_buf())];
    files.extend(model_assets::dependencies(path)?);

    // Preserve model-relative paths, including resources in a sibling directory.
    let mut root = path
        .parent()
        .ok_or("The media path has no parent folder.")?;
    while files
        .iter()
        .any(|(_, location)| !location.starts_with(root))
    {
        root = root
            .parent()
            .ok_or("Linked model files must be on the same drive.")?;
    }
    let mut locations = HashMap::new();
    let mut layout = Vec::new();
    for (source, location) in files {
        let relative = location.strip_prefix(root).map_err(err)?;
        let name = relative.to_string_lossy().replace('\\', "/");
        if let Some(existing) = locations.insert(name.to_lowercase(), source.clone()) {
            if fs::canonicalize(existing).map_err(err)? != fs::canonicalize(&source).map_err(err)? {
                return Err(format!(
                    "Two model resources have the same path: {}",
                    relative.display()
                ));
            }
        } else {
            layout.push((source, name));
        }
    }
    Ok(layout)
}

fn add_media(zip: &mut ZipWriter<&mut File>, path: &Path) -> Result<String, String> {
    let prefix = format!("assets/{}", Uuid::new_v4());
    let layout = media_layout(path)?;
    let main = format!("{prefix}/{}", layout.first().ok_or("Missing media.")?.1);
    for (source, name) in layout {
        write_asset(zip, &source, &format!("{prefix}/{name}"))?;
    }
    Ok(main)
}

pub(crate) fn health(data: &Value, allowed: &HashSet<PathBuf>) -> Result<Value, String> {
    let elements = data["elements"].as_array().ok_or("Invalid board.")?;
    let mut inspected = HashSet::new();
    let mut local = Vec::new();
    let mut online = Vec::new();
    let mut offline = Vec::new();
    let mut missing = Vec::new();
    let mut bytes = 0_u64;
    for element in elements {
        if matches!(element["type"].as_str(), Some("text" | "drawing")) {
            continue;
        }
        let path = element["path"].as_str().unwrap_or_default();
        let preview = scene::offline_preview(&element["offlinePreview"]);
        if let Some(preview) = preview {
            bytes = bytes.saturating_add(preview.len() as u64);
            offline.push(serde_json::json!({"path": path, "bytes": preview.len()}));
        }
        if scene::web_url(path).is_some() {
            if preview.is_none() || element["type"] != "image" {
                online.push(path);
            }
            continue;
        }
        if path.starts_with("data:image/") {
            bytes = bytes.saturating_add(path.len() as u64);
            local.push(serde_json::json!({ "path": "Clipboard image", "bytes": path.len() }));
            continue;
        }
        let source = Path::new(path);
        if !inspected.insert(source) {
            continue;
        }
        let result = (|| {
            if !allowed.contains(source) || !source.is_file() {
                return Err("File is missing or unavailable.".to_owned());
            }
            media_layout(source)?
                .into_iter()
                .try_fold(0_u64, |size, (file, _)| {
                    Ok(size.saturating_add(fs::metadata(file).map_err(err)?.len()))
                })
        })();
        match result {
            Ok(size) => {
                bytes = bytes.saturating_add(size);
                local.push(serde_json::json!({ "path":path, "bytes":size }));
            }
            Err(reason) => {
                missing.push(serde_json::json!({ "path":path, "reason":reason }));
            }
        }
    }
    Ok(
        serde_json::json!({ "local":local, "online":online, "offline":offline, "missing":missing, "estimatedBytes":bytes }),
    )
}

pub fn save(path: &Path, mut data: Value, allowed: &HashSet<PathBuf>) -> Result<(), String> {
    let parent = path
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let mut temp = NamedTempFile::new_in(parent).map_err(err)?;
    let mut zip = ZipWriter::new(temp.as_file_mut());
    let mut assets = HashMap::<PathBuf, String>::new();
    for element in elements_mut(&mut data)? {
        if external_reference(element) {
            continue;
        }
        let raw = element["path"]
            .as_str()
            .ok_or("A board item is missing its source.")?;
        let source = Path::new(raw);
        if !source.is_file() {
            return Err(format!(
                "Cannot package missing media: {}",
                source.display()
            ));
        }
        if !allowed.contains(source) {
            return Err(format!(
                "Open or import the media before saving: {}",
                source.display()
            ));
        }
        let key = source.to_path_buf();
        let name = match assets.get(&key) {
            Some(name) => name.clone(),
            None => {
                let name = add_media(&mut zip, source)?;
                assets.insert(key, name.clone());
                name
            }
        };
        element["path"] = name.into();
    }
    data["packageVersion"] = 1.into();
    zip.start_file(
        MANIFEST,
        SimpleFileOptions::default()
            .compression_method(CompressionMethod::Stored)
            .large_file(true),
    )
    .map_err(err)?;
    serde_json::to_writer(&mut zip, &data).map_err(err)?;
    zip.finish().map_err(err)?.sync_all().map_err(err)?;
    temp.persist(path).map_err(|error| err(error.error))?;
    Ok(())
}

pub fn open(path: &Path, cache: &Path) -> Result<(Value, Option<PathBuf>), String> {
    let mut input = BufReader::new(File::open(path).map_err(err)?);
    if !input.fill_buf().map_err(err)?.starts_with(b"PK\x03\x04") {
        return Ok((serde_json::from_reader(input).map_err(err)?, None));
    }
    input.rewind().map_err(err)?;
    let mut zip = ZipArchive::new(input).map_err(err)?;
    let mut data: Value =
        serde_json::from_reader(zip.by_name(MANIFEST).map_err(err)?).map_err(err)?;
    if data["packageVersion"].as_u64() != Some(1) {
        return Err("This packaged board requires a compatible version of Frame.".into());
    }

    let folder = Builder::new()
        .prefix("board-")
        .tempdir_in(cache)
        .map_err(err)?;
    let mut seen = HashSet::new();
    for index in 0..zip.len() {
        let mut entry = zip.by_index(index).map_err(err)?;
        if !seen.insert(entry.name().to_lowercase()) {
            return Err(format!("Duplicate packaged path: {}", entry.name()));
        }
        if entry.name() == MANIFEST {
            continue;
        }
        if !entry.is_file()
            || entry.is_symlink()
            || entry.compression() != CompressionMethod::Stored
        {
            return Err(format!("Invalid packaged asset: {}", entry.name()));
        }
        let output = folder.path().join(asset_name(entry.name())?);
        fs::create_dir_all(output.parent().ok_or("Invalid asset directory.")?).map_err(err)?;
        let mut file = File::create_new(output).map_err(err)?;
        io::copy(&mut entry, &mut file).map_err(err)?;
    }
    for element in elements_mut(&mut data)? {
        if external_reference(element) {
            continue;
        }
        let name = element["path"]
            .as_str()
            .ok_or("A board item is missing its packaged path.")?;
        let asset = asset_name(name)?;
        if !folder.path().join(asset).is_file() {
            return Err(format!("The board is missing its packaged media: {name}"));
        }
    }
    Ok((data, Some(folder.keep())))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::Write;

    #[test]
    fn package_reopens_without_originals_and_deduplicates_references() {
        let source = tempfile::tempdir().unwrap();
        let destination = tempfile::tempdir().unwrap();
        let video = source.path().join("clip.mp4");
        let model = source.path().join("model/Example.gltf");
        let texture = source.path().join("textures/Blue tile.png");
        fs::create_dir_all(model.parent().unwrap()).unwrap();
        fs::create_dir_all(texture.parent().unwrap()).unwrap();
        fs::write(&video, b"video bytes").unwrap();
        fs::write(&texture, b"texture bytes").unwrap();
        fs::write(
            &model,
            r#"{"images":[{"uri":"../textures/Blue%20tile.png"}]}"#,
        )
        .unwrap();
        let board = destination.path().join("Portable.frame");
        let link = "https://www.youtube.com/watch?v=M7lc1UVf-VE";
        let original = "https://x.com/example/status/1234567890123456789";
        save(
            &board,
            json!({"elements":[
                {"type":"video","path":video,"sourceUrl":original,"videoNotes":[{"id":"1","time":0.25,"text":"Pose"}]},
                {"type":"video","path":video,"sourceUrl":"file:///private.txt"}, {"type":"model","path":model},
                {"type":"youtube","path":link}, {"type":"text","path":"Reference note"}
            ]}),
            &HashSet::from([video, model]),
        )
        .unwrap();
        drop(source);

        let (manifest, unpacked) = open(&board, destination.path()).unwrap();
        let unpacked = unpacked.unwrap();
        let elements = manifest["elements"].as_array().unwrap();
        assert_eq!(elements[0]["path"], elements[1]["path"]);
        assert_eq!(elements[0]["videoNotes"][0]["text"], "Pose");
        let clip = unpacked.join(elements[0]["path"].as_str().unwrap());
        let mesh = unpacked.join(elements[2]["path"].as_str().unwrap());
        assert_eq!(fs::read(&clip).unwrap(), b"video bytes");
        assert_eq!(
            fs::read(mesh.parent().unwrap().join("../textures/Blue tile.png")).unwrap(),
            b"texture bytes"
        );
        assert_eq!(elements[3]["path"], link);
        assert_eq!(elements[4]["path"], "Reference note");
        let reopened = crate::scene::items(&manifest, Some(&unpacked)).unwrap();
        assert_eq!(reopened[0].0["sourceUrl"], original);
        assert!(reopened[1].0.get("sourceUrl").is_none());
    }

    #[test]
    fn package_preserves_reference_metadata_and_offline_previews() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("References.frame");
        let section_id = "4ea0ea22-6bb3-46e4-8813-a10000000001";
        let source_image = "https://example.org/study.png";
        let source_website = "https://example.org/study";
        let preview = "data:image/webp;base64,UklGRjgAAABXRUJQVlA4ICwAAACwAQCdASoQAAkAAUAmJaACdLoABGaAAP7vdtfxbSOhU6v/npn9bfx/4yAAAA==";
        let legacy = "https://example.org/legacy.png";
        let allowed = HashSet::new();
        save(
            &path,
            json!({"elements":[
                {"type":"image","path":source_image,"sourceUrl":source_website,
                 "offlinePreview":preview,"tags":["  Color   study ","color study","Warm"],
                 "locked":true,"sectionId":section_id,"sectionScale":0.65},
                {"type":"website","path":source_website,"offlinePreview":preview},
                {"type":"image","path":legacy}
            ],"sections":[{"id":section_id,"name":"Studies","locked":true}]}),
            &allowed,
        )
        .unwrap();

        let (manifest, unpacked) = open(&path, folder.path()).unwrap();
        let reopened = scene::items(&manifest, unpacked.as_deref()).unwrap();
        assert_eq!(reopened[0].0["sourceUrl"], source_website);
        assert_eq!(reopened[0].0["offlinePreview"], preview);
        assert_eq!(reopened[0].0["tags"], json!(["Color study", "Warm"]));
        assert_eq!(reopened[0].0["locked"], true);
        assert_eq!(reopened[0].0["sectionId"], section_id);
        assert_eq!(reopened[0].0["sectionScale"], 0.65);
        assert_eq!(reopened[1].0["offlinePreview"], preview);
        assert!(reopened[2].0.get("offlinePreview").is_none());
        assert!(reopened[2].0.get("sectionScale").is_none());
        assert_eq!(
            scene::board_organization(&manifest, "sections")[0]["locked"],
            true
        );
        let details = health(&manifest, &allowed).unwrap();
        assert_eq!(details["offline"].as_array().unwrap().len(), 2);
        assert_eq!(details["online"], json!([source_website, legacy]));
        assert_eq!(details["estimatedBytes"], preview.len() * 2);
        assert!(scene::offline_preview(&json!("data:image/webp;base64,====")).is_none());
    }

    #[test]
    fn failed_save_leaves_previous_board_intact() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("Board.frame");
        let missing = folder.path().join("missing.mp4");
        fs::write(&path, b"previous board").unwrap();
        let result = save(
            &path,
            json!({"elements":[{"type":"video","path":missing}]}),
            &HashSet::from([missing]),
        );
        assert!(result.unwrap_err().contains("missing media"));
        assert_eq!(fs::read(path).unwrap(), b"previous board");
    }

    #[test]
    fn rejects_paths_that_leave_the_asset_directory() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("Bad.frame");
        let mut archive = ZipWriter::new(File::create(&path).unwrap());
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        archive.start_file(MANIFEST, options).unwrap();
        archive
            .write_all(br#"{"packageVersion":1,"elements":[]}"#)
            .unwrap();
        archive
            .start_file("assets/test/../../../escaped.txt", options)
            .unwrap();
        archive.write_all(b"must stay in archive").unwrap();
        drop(archive.finish().unwrap());
        assert!(
            open(&path, folder.path())
                .unwrap_err()
                .contains("Invalid packaged asset path")
        );
        assert!(!folder.path().join("escaped.txt").exists());
        assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 1);
    }
}

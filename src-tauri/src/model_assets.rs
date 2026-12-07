use crate::{err, scene};
use fbxcel::pull_parser::{
    any::AnyParser,
    v7400::{
        Event,
        attribute::{LoadAttribute, loaders::StringLoader},
    },
};
use percent_encoding::percent_decode_str;
use serde::Deserialize;
use std::{
    fs::File,
    io::{self, BufRead, BufReader, Read},
    path::{Component, Path, PathBuf},
};

type Resource = (PathBuf, PathBuf);

pub fn dependencies(path: &Path) -> Result<Vec<Resource>, String> {
    match scene::extension(&path.to_string_lossy()).as_str() {
        "gltf" => gltf_assets(path, false),
        "glb" => gltf_assets(path, true),
        "obj" => obj_assets(path),
        "fbx" => fbx_assets(path),
        _ => Ok(Vec::new()),
    }
    .map_err(|error| format!("{}: {error}", path.display()))
}

fn relative_resource(owner: &Path, reference: &str, uri: bool) -> Result<Option<PathBuf>, String> {
    let reference = reference.trim().trim_matches('"');
    if scene::web_url(reference).is_some() || reference.starts_with("data:") {
        return Ok(None);
    }
    let value = if uri {
        percent_decode_str(reference.split(['?', '#']).next().unwrap_or_default())
            .decode_utf8()
            .map_err(err)?
            .into_owned()
    } else {
        reference.to_owned()
    };
    let normalized = value.replace('\\', "/");
    if normalized.is_empty() || normalized.starts_with('/') || normalized.contains(':') {
        return Err(format!(
            "Use a relative path for linked model resource {reference}."
        ));
    }
    let mut resolved = owner
        .parent()
        .ok_or("Missing model directory.")?
        .to_path_buf();
    for part in Path::new(&normalized).components() {
        match part {
            Component::Normal(name) => resolved.push(name),
            Component::CurDir => {}
            Component::ParentDir if resolved.pop() => {}
            _ => return Err(format!("Invalid linked model path: {reference}")),
        }
    }
    Ok(Some(resolved))
}

fn require_file(path: &Path) -> Result<(), String> {
    if path.is_file() {
        Ok(())
    } else {
        Err(format!("Missing linked model resource: {}", path.display()))
    }
}

#[derive(Deserialize)]
struct Gltf {
    #[serde(default)]
    buffers: Vec<GltfResource>,
    #[serde(default)]
    images: Vec<GltfResource>,
}

#[derive(Deserialize)]
struct GltfResource {
    uri: Option<String>,
}

fn gltf_assets(path: &Path, binary: bool) -> Result<Vec<Resource>, String> {
    let mut file = BufReader::new(File::open(path).map_err(err)?);
    let model: Gltf = if binary {
        let mut header = [0u8; 20];
        file.read_exact(&mut header).map_err(err)?;
        if &header[..8] != b"glTF\x02\0\0\0" || &header[16..20] != b"JSON" {
            return Err("Invalid GLB container.".into());
        }
        let length = u32::from_le_bytes(header[12..16].try_into().unwrap());
        serde_json::from_reader(file.take(u64::from(length))).map_err(err)?
    } else {
        serde_json::from_reader(file).map_err(err)?
    };
    let mut resources = Vec::new();
    for uri in model
        .buffers
        .into_iter()
        .chain(model.images)
        .filter_map(|item| item.uri)
    {
        if let Some(resource) = relative_resource(path, &uri, true)? {
            require_file(&resource)?;
            resources.push((resource.clone(), resource));
        }
    }
    Ok(resources)
}

fn content_lines(path: &Path) -> Result<impl Iterator<Item = Result<String, io::Error>>, String> {
    let file = File::open(path).map_err(err)?;
    Ok(BufReader::new(file)
        .split(b'\n')
        .map(|line| line.map(|line| String::from_utf8_lossy(&line).into_owned())))
}

fn obj_assets(path: &Path) -> Result<Vec<Resource>, String> {
    let mut resources = Vec::new();
    for line in content_lines(path)? {
        let line = line.map_err(err)?;
        let Some(("mtllib", material)) = line.trim().split_once(char::is_whitespace) else {
            continue;
        };
        let Some(material) = relative_resource(path, material, false)? else {
            continue;
        };
        require_file(&material)?;
        for line in content_lines(&material)? {
            let line = line.map_err(err)?;
            let Some((key, options)) = line.trim().split_once(char::is_whitespace) else {
                continue;
            };
            let key = key.to_ascii_lowercase();
            if !key.starts_with("map_")
                && !matches!(key.as_str(), "bump" | "disp" | "norm" | "refl")
            {
                continue;
            }
            let mut tokens = options.split_whitespace().peekable();
            while let Some(flag) = tokens.peek().copied().filter(|flag| flag.starts_with('-')) {
                tokens.next();
                match flag {
                    "-s" | "-o" | "-t" => {
                        for _ in 0..3 {
                            if tokens
                                .peek()
                                .is_some_and(|value| value.parse::<f64>().is_ok())
                            {
                                tokens.next();
                            } else {
                                break;
                            }
                        }
                    }
                    "-mm" => {
                        tokens.next();
                        tokens.next();
                    }
                    _ => {
                        tokens.next();
                    }
                }
            }
            let name = tokens.collect::<Vec<_>>().join(" ");
            if let Some(resource) = relative_resource(&material, &name, false)? {
                require_file(&resource)?;
                resources.push((resource.clone(), resource));
            }
        }
        resources.push((material.clone(), material));
    }
    Ok(resources)
}

#[derive(Default)]
struct FbxVideo {
    relative: String,
    filename: String,
    embedded: bool,
}

impl FbxVideo {
    fn external(self) -> Option<String> {
        if self.embedded {
            return None;
        }
        let name = if self.relative.is_empty() {
            self.filename
        } else {
            self.relative
        };
        (!name.is_empty()).then_some(name)
    }
}

#[derive(Debug)]
struct HasContent;

impl LoadAttribute for HasContent {
    type Output = bool;
    fn expecting(&self) -> String {
        "image content".into()
    }
    fn load_binary(self, _: impl Read, length: u64) -> fbxcel::pull_parser::Result<bool> {
        Ok(length != 0)
    }
    fn load_string(self, _: impl Read, length: u64) -> fbxcel::pull_parser::Result<bool> {
        Ok(length != 0)
    }
}

fn fbx_binary_images(file: BufReader<File>) -> Result<Vec<String>, String> {
    let AnyParser::V7400(mut parser) = AnyParser::from_seekable_reader(file).map_err(err)? else {
        return Err("Unsupported binary FBX version.".into());
    };
    let mut images = Vec::new();
    let mut in_objects = false;
    let mut video: Option<FbxVideo> = None;
    loop {
        match parser.next_event().map_err(err)? {
            Event::StartNode(node) => match (in_objects, video.as_mut(), node.name()) {
                (false, _, "Objects") => {
                    in_objects = true;
                }
                (true, None, "Video") => {
                    video = Some(FbxVideo::default());
                }
                (_, Some(video), name) => {
                    match name {
                        "RelativeFilename" => {
                            video.relative = node
                                .attributes()
                                .load_next(StringLoader)
                                .map_err(err)?
                                .unwrap_or_default()
                        }
                        "Filename" => {
                            video.filename = node
                                .attributes()
                                .load_next(StringLoader)
                                .map_err(err)?
                                .unwrap_or_default()
                        }
                        "Content" => {
                            video.embedded = node
                                .attributes()
                                .load_next(HasContent)
                                .map_err(err)?
                                .unwrap_or(false)
                        }
                        _ => {}
                    }
                    parser.skip_current_node().map_err(err)?;
                }
                _ => parser.skip_current_node().map_err(err)?,
            },
            Event::EndNode => {
                if let Some(node) = video.take() {
                    images.extend(node.external());
                } else if in_objects {
                    break;
                }
            }
            Event::EndFbx(_) => break,
        }
    }
    Ok(images)
}

fn fbx_text_images(path: &Path) -> Result<Vec<String>, String> {
    let mut images = Vec::new();
    let mut video: Option<FbxVideo> = None;
    let mut depth = 0i32;
    let mut content_follows = false;
    for line in content_lines(path)? {
        let line = line.map_err(err)?;
        let line = line.trim();
        if line.starts_with(';') {
            continue;
        }
        if line.starts_with("Video:") && line.ends_with('{') {
            video = Some(FbxVideo::default());
            depth = 1;
            continue;
        }
        let Some(node) = video.as_mut() else { continue };
        if content_follows {
            node.embedded = line.starts_with('"') && !line.trim_matches('"').is_empty();
            content_follows = false;
        }
        if depth == 1 {
            if let Some((key, value)) = line.split_once(':') {
                let value = value.trim().trim_matches('"');
                match key {
                    "RelativeFilename" => node.relative = value.to_owned(),
                    "Filename" => node.filename = value.to_owned(),
                    "Content" => {
                        content_follows = value == ",";
                        node.embedded = !value.is_empty() && !content_follows;
                    }
                    _ => {}
                }
            }
        }
        if line.ends_with('{') {
            depth += 1;
        }
        if line == "}" {
            depth -= 1;
            if depth == 0 {
                images.extend(video.take().and_then(FbxVideo::external));
                content_follows = false;
            }
        }
    }
    Ok(images)
}

fn fbx_assets(path: &Path) -> Result<Vec<Resource>, String> {
    let mut file = BufReader::new(File::open(path).map_err(err)?);
    let names = if file
        .fill_buf()
        .map_err(err)?
        .starts_with(b"Kaydara FBX Binary")
    {
        fbx_binary_images(file)?
    } else {
        fbx_text_images(path)?
    };
    let mut resources = Vec::new();
    for name in names {
        // FBXLoader resolves Windows texture references by basename.
        let relative = name.rsplit('\\').next().unwrap_or_default();
        let Some(location) = relative_resource(path, relative, false)? else {
            continue;
        };
        let source = if location.is_file() {
            location.clone()
        } else {
            relative_resource(path, &name, false)?.ok_or("Missing linked FBX texture.")?
        };
        require_file(&source)?;
        resources.push((source, location));
    }
    Ok(resources)
}

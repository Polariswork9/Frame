use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use url::Url;
use uuid::Uuid;

fn hex_color(value: &Value) -> Option<&str> {
    value.as_str().filter(|color| {
        color
            .strip_prefix('#')
            .is_some_and(|hex| hex.len() == 6 && hex.bytes().all(|ch| ch.is_ascii_hexdigit()))
    })
}

pub(crate) fn offline_preview(value: &Value) -> Option<&str> {
    let url = value.as_str()?;
    let payload = url.strip_prefix("data:image/webp;base64,")?;
    let code = payload.trim_end_matches('=');
    (url.len() <= 1024 * 1024
        && !code.is_empty()
        && payload.len() - code.len() <= 2
        && code.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/')))
        .then_some(url)
}

pub fn board_organization(data: &Value, key: &str) -> Vec<Value> {
    let Some(entries) = data[key].as_array() else {
        return Vec::new();
    };
    let mut ids = std::collections::HashSet::new();
    entries
        .iter()
        .filter_map(|entry| {
            let id = Uuid::parse_str(entry["id"].as_str()?).ok()?.to_string();
            let name: String = entry["name"].as_str()?.trim().chars().take(80).collect();
            if name.is_empty() || !ids.insert(id.clone()) {
                return None;
            }
            if key == "savedViews" {
                let x = entry["x"].as_f64()?;
                let y = entry["y"].as_f64()?;
                let scale = entry["scale"].as_f64()?.clamp(0.01, 8.0);
                Some(json!({ "id": id, "name": name, "x": x, "y": y, "scale": scale }))
            } else {
                let mut section = json!({ "id": id, "name": name });
                if let Some(color) = hex_color(&entry["color"]) {
                    section["color"] = json!(color);
                }
                if entry["locked"].as_bool() == Some(true) {
                    section["locked"] = json!(true);
                }
                if let (Some(x), Some(y), Some(width), Some(height)) = (
                    entry["box"]["x"].as_f64(),
                    entry["box"]["y"].as_f64(),
                    entry["box"]["width"].as_f64(),
                    entry["box"]["height"].as_f64(),
                ) {
                    if [x, y, width, height].iter().all(|value| value.is_finite())
                        && width > 0.0
                        && height > 0.0
                    {
                        section["box"] = json!({"x":x,"y":y,"width":width,"height":height});
                    }
                }
                Some(section)
            }
        })
        .collect()
}

const IMAGES: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "webp", "avif", "svg", "bmp", "ico", "apng", "jfif", "tif",
    "tiff", "psd", "heic", "heif", "heics",
];
const VIDEO: &[&str] = &["mp4", "webm", "mov", "m4v", "ogv", "ogg"];
const AUDIO: &[&str] = &[
    "mp3", "aac", "m4a", "wav", "flac", "aiff", "aif", "caf", "opus", "oga",
];
const MODELS: &[&str] = &["glb", "gltf", "fbx", "obj", "stl", "ply", "usdz", "3mf"];

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Media {
    #[serde(rename = "type")]
    pub kind: String,
    pub path: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub src: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub video_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumbnail: Option<String>,
}

impl Media {
    pub(crate) fn new(kind: &str, path: impl Into<String>, name: impl Into<String>) -> Self {
        Self {
            kind: kind.to_owned(),
            path: path.into(),
            name: name.into(),
            src: None,
            video_id: None,
            size: None,
            thumbnail: None,
        }
    }
    pub fn local_path(&self) -> Option<&Path> {
        (self.src.is_none()
            && !matches!(
                self.kind.as_str(),
                "text" | "youtube" | "tiktok" | "webvideo" | "website" | "drawing"
            ))
        .then(|| Path::new(&self.path))
    }
}

pub fn extension(path: &str) -> String {
    Path::new(path)
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}

pub fn is_board(path: &Path) -> bool {
    matches!(
        extension(&path.to_string_lossy()).as_str(),
        "frame" | "purgif"
    )
}

pub fn media_kind(location: &str) -> Option<&'static str> {
    let ext = extension(location);
    if IMAGES.contains(&ext.as_str()) {
        Some("image")
    } else if VIDEO.contains(&ext.as_str()) {
        Some("video")
    } else if AUDIO.contains(&ext.as_str()) {
        Some("audio")
    } else if MODELS.contains(&ext.as_str()) {
        Some("model")
    } else {
        None
    }
}

pub fn web_url(value: &str) -> Option<Url> {
    Url::parse(value)
        .ok()
        .filter(|url| matches!(url.scheme(), "http" | "https"))
}

fn youtube_id(url: &Url) -> Option<String> {
    let host = url
        .host_str()?
        .trim_start_matches("www.")
        .trim_start_matches("m.");
    let parts: Vec<_> = url.path_segments()?.collect();
    let id = match host {
        "youtu.be" => parts.first().copied().map(str::to_owned),
        "youtube.com" | "youtube-nocookie.com" if parts.first() == Some(&"watch") => url
            .query_pairs()
            .find(|(key, _)| key == "v")
            .map(|(_, value)| value.into_owned()),
        "youtube.com" | "youtube-nocookie.com"
            if matches!(
                parts.first().copied(),
                Some("embed" | "shorts" | "live" | "v")
            ) =>
        {
            parts.get(1).map(|id| id.to_string())
        }
        _ => None,
    }?;
    (id.len() == 11
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')))
    .then_some(id)
}

fn tiktok_id(url: &Url) -> Option<String> {
    if !matches!(
        url.host_str(),
        Some("tiktok.com" | "www.tiktok.com" | "m.tiktok.com")
    ) {
        return None;
    }
    let parts: Vec<_> = url
        .path_segments()?
        .filter(|part| !part.is_empty())
        .collect();
    let id = match parts.as_slice() {
        [user, "video", id] if user.starts_with('@') => *id,
        ["video", id] | ["player", "v1", id] | ["embed", "v2", id] => *id,
        _ => return None,
    };
    ((15..=22).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_digit())).then(|| id.to_owned())
}

pub fn short_tiktok_url(url: &Url) -> bool {
    matches!(url.host_str(), Some("vm.tiktok.com" | "vt.tiktok.com"))
        || matches!(
            url.host_str(),
            Some("tiktok.com" | "www.tiktok.com" | "m.tiktok.com")
        ) && url.path().starts_with("/t/")
}

pub fn tiktok_page(media: &Media) -> Option<Url> {
    let original = web_url(&media.path)?;
    let post = media.video_id.as_ref()?;
    let pathname = if original.path().starts_with("/@") {
        original.path().to_owned()
    } else {
        format!("/@_/video/{post}")
    };
    Url::parse(&format!("https://www.tiktok.com{pathname}")).ok()
}

pub fn public_video_url(url: &Url) -> bool {
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    match url.host() {
        Some(url::Host::Domain(host)) => {
            let host = host.trim_end_matches('.');
            host.contains('.')
                && !host.ends_with(".local")
                && !host.ends_with(".localhost")
                && !host.ends_with(".internal")
                && !host.ends_with(".test")
        }
        _ => false,
    }
}

pub fn platform_video_page(url: &Url) -> Option<(&'static str, Url)> {
    let host = url.host_str()?.trim_start_matches("www.");
    let parts: Vec<_> = url
        .path_segments()?
        .filter(|part| !part.is_empty())
        .collect();
    if matches!(host, "vimeo.com" | "player.vimeo.com") {
        let (id, path_hash) = match parts.as_slice() {
            [id, hash]
                if host == "vimeo.com" && hash.bytes().all(|byte| byte.is_ascii_hexdigit()) =>
            {
                (*id, Some(*hash))
            }
            [.., id] => (*id, None),
            [] => return None,
        };
        if id.len() >= 6 && id.bytes().all(|byte| byte.is_ascii_digit()) {
            let mut player = Url::parse(&format!("https://player.vimeo.com/video/{id}")).ok()?;
            player
                .query_pairs_mut()
                .append_pair("autoplay", "1")
                .append_pair("muted", "1");
            if let Some((_, hash)) = url.query_pairs().find(|(key, _)| key == "h") {
                player.query_pairs_mut().append_pair("h", &hash);
            } else if let Some(hash) = path_hash {
                player.query_pairs_mut().append_pair("h", hash);
            }
            return Some(("Vimeo video", player));
        }
    }
    if host == "dai.ly" || host == "dailymotion.com" && parts.contains(&"video") {
        let id = parts.last()?.split('_').next()?;
        if id.len() >= 5 && id.bytes().all(|byte| byte.is_ascii_alphanumeric()) {
            let mut player =
                Url::parse(&format!("https://www.dailymotion.com/embed/video/{id}")).ok()?;
            player
                .query_pairs_mut()
                .append_pair("autoplay", "1")
                .append_pair("mute", "1");
            return Some(("Dailymotion video", player));
        }
    }
    None
}

pub fn describe(value: &str, hint: Option<&str>, directory: Option<&Path>) -> Option<Media> {
    let input = value.trim();
    if input.is_empty() {
        return None;
    }
    if hint == Some("text") {
        return Some(Media::new("text", value, "Note"));
    }
    if input.starts_with("data:image/") {
        let mut media = Media::new("image", input, "Pasted image");
        media.src = Some(input.to_owned());
        return Some(media);
    }
    if let Some(url) = web_url(input) {
        if hint == Some("website") {
            return Some(Media::new("website", url.as_str(), url.host_str()?));
        }
        for (kind, name, id) in [
            ("youtube", "YouTube video", youtube_id(&url)),
            ("tiktok", "TikTok video", tiktok_id(&url)),
        ] {
            if let Some(id) = id {
                let mut media = Media::new(kind, url.as_str(), name);
                media.video_id = Some(id);
                return Some(media);
            }
        }
        if let Some((name, _)) = platform_video_page(&url) {
            return Some(Media::new("webvideo", url.as_str(), name));
        }
        if hint == Some("webvideo") && public_video_url(&url) {
            return Some(Media::new("webvideo", url.as_str(), url.host_str()?));
        }
        let kind = media_kind(url.path()).or_else(|| match hint {
            Some("image" | "img" | "dataURL" | "filePath") => Some("image"),
            Some("video") => Some("video"),
            Some("audio") => Some("audio"),
            Some("model") => Some("model"),
            _ => None,
        })?;
        let name = url
            .path_segments()
            .and_then(|mut parts| parts.next_back())
            .filter(|part| !part.is_empty())
            .or(url.host_str())
            .unwrap_or("Media");
        let mut media = Media::new(kind, url.as_str(), name);
        media.src = Some(url.to_string());
        return Some(media);
    }
    let local = if input.starts_with("file:") {
        Url::parse(input).ok()?.to_file_path().ok()?
    } else if Path::new(input).is_absolute() {
        PathBuf::from(input)
    } else {
        directory?.join(input)
    };
    let path = local.to_string_lossy();
    let kind = media_kind(&path).unwrap_or("file");
    let name = local.file_name()?.to_string_lossy();
    let mut media = Media::new(kind, path, name);
    media.size = local
        .metadata()
        .ok()
        .filter(|meta| meta.is_file())
        .map(|meta| meta.len());
    Some(media)
}

pub fn items(
    value: &Value,
    directory: Option<&Path>,
) -> Result<Vec<(Value, Option<Media>)>, String> {
    let entries = value
        .get("elements")
        .and_then(Value::as_array)
        .ok_or("This file is not a Frame or AnimRef board.")?;
    if value
        .get("format")
        .and_then(Value::as_str)
        .is_some_and(|format| format != "frame")
    {
        return Err("This file is not a Frame or AnimRef board.".into());
    }
    if value.get("version").and_then(Value::as_u64).unwrap_or(1) > 1 {
        return Err("This board requires a newer version of Frame.".into());
    }
    Ok(entries
        .iter()
        .filter_map(|entry| {
            let kind = entry.get("type").and_then(Value::as_str);
            let provider = entry["path"].as_str().and_then(|path| {
                crate::pinterest::saved_pin(entry, path)
                    .or_else(|| crate::x_video::saved_post(entry, path))
            });
            let has_provider = provider.is_some();
            let media = match kind {
                Some("drawing")
                    if entry
                        .get("points")
                        .and_then(Value::as_array)
                        .is_some_and(|points| !points.is_empty()) =>
                {
                    None
                }
                _ => {
                    let path = entry.get("path")?.as_str()?;
                    Some(provider.or_else(|| describe(path, kind, directory))?)
                }
            };
            let mut result = if let Some(media) = &media {
                json!(media)
            } else {
                let mut drawing = entry.clone();
                if let Some(fields) = drawing.as_object_mut() {
                    for field in ["tags", "locked", "offlinePreview", "sectionScale"] {
                        fields.remove(field);
                    }
                }
                drawing
            };
            if kind == Some("website") && !has_provider {
                if let Some(name) = entry["name"].as_str().filter(|name| !name.is_empty()) {
                    result["name"] = json!(name.chars().take(200).collect::<String>());
                }
                if let Some(thumbnail) = entry["thumbnail"]
                    .as_str()
                    .and_then(web_url)
                    .filter(public_video_url)
                {
                    result["thumbnail"] = json!(thumbnail.as_str());
                }
            }
            if let Some(url) = entry["sourceUrl"].as_str().and_then(web_url) {
                result["sourceUrl"] = json!(url.as_str());
            }
            if entry["locked"].as_bool() == Some(true) {
                result["locked"] = json!(true);
            }
            if let Some(values) = entry["tags"].as_array() {
                let mut seen = std::collections::HashSet::new();
                let tags: Vec<_> = values.iter().filter_map(Value::as_str).filter_map(|value| {
                    let tag: String = value.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(40).collect();
                    (!tag.is_empty() && seen.insert(tag.to_lowercase())).then_some(tag)
                }).take(20).collect();
                if !tags.is_empty() { result["tags"] = json!(tags); }
            }
            if matches!(kind, Some("image" | "website" | "video" | "webvideo" | "youtube" | "tiktok")) {
                if let Some(preview) = offline_preview(&entry["offlinePreview"]) {
                    result["offlinePreview"] = json!(preview);
                }
            }
            if matches!(kind, Some("text" | "drawing")) {
                for field in ["textColor", "noteFill"] {
                    if let Some(color) = hex_color(&entry[field]) {
                        result[field] = json!(color);
                    }
                }
                if let Some(size) = entry["textSize"]
                    .as_f64()
                    .filter(|size| size.is_finite() && *size > 0.0)
                {
                    result["textSize"] = json!(size);
                }
                if let Some(weight) = entry["textBold"].as_bool() {
                    result["textBold"] = json!(weight);
                }
                if let Some(align @ ("left" | "center" | "right")) = entry["textAlign"].as_str() {
                    result["textAlign"] = json!(align);
                }
                if let Some(text) = entry["shapeLabel"]
                    .as_str()
                    .filter(|_| kind == Some("drawing"))
                {
                    result["shapeLabel"] = json!(text.chars().take(500).collect::<String>());
                }
            }
            if result["type"] == "image" {
                let colors: Vec<_> = entry["palette"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .filter(|color| {
                        color.len() == 7
                            && color.starts_with('#')
                            && color[1..].bytes().all(|byte| byte.is_ascii_hexdigit())
                    })
                    .take(6)
                    .collect();
                if !colors.is_empty() {
                    result["palette"] = json!(colors);
                }
            }
            for field in ["sectionId", "groupId"] {
                if let Some(id) = entry[field]
                    .as_str()
                    .and_then(|id| Uuid::parse_str(id).ok())
                {
                    result[field] = json!(id.to_string());
                }
            }
            if result["sectionId"].is_string() {
                if let Some(scale) = entry["sectionScale"].as_f64().filter(|scale| (0.000001..1.0).contains(scale)) {
                    result["sectionScale"] = json!(scale);
                }
            }
            for dimension in ["x", "y", "width", "height"] {
                if let Some(number) = entry
                    .get(dimension)
                    .and_then(Value::as_f64)
                    .filter(|number| number.is_finite())
                {
                    if !matches!(dimension, "width" | "height") || number > 0.0 {
                        result[dimension] = json!(number);
                    }
                }
            }
            result["x"] = result
                .get("x")
                .filter(|value| value.is_number())
                .cloned()
                .unwrap_or(json!(0));
            result["y"] = result
                .get("y")
                .filter(|value| value.is_number())
                .cloned()
                .unwrap_or(json!(0));
            let ranges: Vec<Value> = entry
                .get("loopPairs")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter(|pair| {
                    let Some(pair) = pair.as_array().filter(|pair| pair.len() == 2) else {
                        return false;
                    };
                    match (pair[0].as_f64(), pair[1].as_f64()) {
                        (Some(start), Some(end)) => start >= 0.0 && end <= 100.0 && start < end,
                        _ => false,
                    }
                })
                .cloned()
                .collect();
            let ranges = if ranges.is_empty() {
                vec![json!([0, 100])]
            } else {
                ranges
            };
            result["activeLoopPair"] = json!(
                entry
                    .get("activeLoopPair")
                    .and_then(Value::as_u64)
                    .filter(|index| *index < ranges.len() as u64)
                    .unwrap_or(0)
            );
            result["loopPairs"] = json!(ranges);
            result["loopEnabled"] = json!(
                entry
                    .get("loopEnabled")
                    .and_then(Value::as_bool)
                    .unwrap_or(true)
            );
            if matches!(
                result["type"].as_str(),
                Some("video" | "youtube" | "tiktok" | "webvideo")
            ) {
                if let Some(notes) = entry.get("videoNotes").filter(|value| value.is_array()) {
                    result["videoNotes"] = notes.clone();
                }
            }
            Some((result, media))
        })
        .collect())
}

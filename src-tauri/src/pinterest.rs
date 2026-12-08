use crate::scene::{Media, media_kind, web_url};
use serde::Deserialize;
use serde_json::Value;
use url::{Host, Url};

const PINTEREST: &str = "www.pinterest.com";
const SHORTENER: &str = "api.pinterest.com";
pub const EMBED_HOST: &str = "assets.pinterest.com";
const OEMBED: &str = "https://www.pinterest.com/oembed.json";

fn pinterest_domain(host: &str) -> bool {
    let domain = host.strip_prefix("www.").unwrap_or(host);
    domain == "pinterest.com"
        || domain.ends_with(".pinterest.com")
        || matches!(
            domain,
            "pinterest.ca"
                | "pinterest.co.uk"
                | "pinterest.com.au"
                | "pinterest.de"
                | "pinterest.fr"
                | "pinterest.it"
                | "pinterest.es"
                | "pinterest.jp"
                | "pinterest.com.br"
                | "pinterest.com.mx"
        )
}

fn valid_id(id: &str) -> bool {
    (5..=25).contains(&id.len()) && id.bytes().all(|byte| byte.is_ascii_digit())
}

pub fn pin_id(url: &Url) -> Option<String> {
    let Host::Domain(host) = url.host()? else {
        return None;
    };
    if !url.username().is_empty() || url.password().is_some() || !pinterest_domain(host) {
        return None;
    }
    if host == EMBED_HOST && url.path() == "/ext/embed.html" {
        return url.query_pairs().find_map(|(key, value)| {
            (key == "id" && valid_id(&value)).then(|| value.into_owned())
        });
    }
    let mut parts = url.path_segments()?;
    if parts.next()? != "pin" {
        return None;
    }
    let slug = parts.next()?;
    let id = slug.rsplit_once("--").map_or(slug, |(_, id)| id);
    valid_id(id).then(|| id.to_owned())
}

fn short_link(url: &Url) -> bool {
    matches!(url.host_str(), Some("pin.it" | "www.pin.it"))
        && url.path().len() > 1
        && url.username().is_empty()
        && url.password().is_none()
}

fn shortener_redirect(url: &Url) -> bool {
    url.host_str() == Some(SHORTENER)
        && url.username().is_empty()
        && url.password().is_none()
        && url.path_segments().is_some_and(|parts| {
            let pieces: Vec<_> = parts.filter(|part| !part.is_empty()).collect();
            matches!(pieces.as_slice(), ["url_shortener", code, "redirect"]
                if !code.is_empty() && code.bytes().all(|byte| byte.is_ascii_alphanumeric()))
        })
}

pub fn is_pin_link(url: &Url) -> bool {
    short_link(url) || pin_id(url).is_some()
}

fn canonical_url(id: &str) -> Url {
    Url::parse(&format!("https://{PINTEREST}/pin/{id}/")).unwrap()
}

pub fn video_embed(id: &str) -> Url {
    let mut url = Url::parse(&format!("https://{EMBED_HOST}/ext/embed.html")).unwrap();
    url.query_pairs_mut()
        .append_pair("id", id)
        .append_pair("src", "oembed");
    url
}

fn cdn_image(value: &str) -> Option<Url> {
    web_url(value).filter(|url| {
        url.scheme() == "https"
            && url.host_str() == Some("i.pinimg.com")
            && url.port().is_none()
            && url.username().is_empty()
            && url.password().is_none()
            && media_kind(url.path()) == Some("image")
    })
}

fn cdn_video(value: &str) -> Option<Url> {
    web_url(value).filter(|url| {
        url.scheme() == "https"
            && url.host_str() == Some("v1.pinimg.com")
            && url.port().is_none()
            && url.username().is_empty()
            && url.password().is_none()
            && url.path().starts_with("/videos/")
            && media_kind(url.path()) == Some("video")
    })
}

fn clean_title(title: &str) -> String {
    title
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(200)
        .collect()
}

#[derive(Default, Deserialize)]
struct EmbedMetadata {
    #[serde(rename = "type", default)]
    kind: String,
    #[serde(default)]
    title: String,
    thumbnail_url: Option<String>,
    #[serde(skip)]
    video_url: Option<String>,
}

impl EmbedMetadata {
    fn media(&self, url: &Url, hint: Option<&str>) -> Media {
        let thumbnail = self.thumbnail_url.as_deref().and_then(cdn_image);
        let source = self.video_url.as_deref().and_then(cdn_video);
        let video = self.kind == "video"
            || thumbnail
                .as_ref()
                .is_some_and(|url| url.path().starts_with("/videos/"));
        let kind = match hint {
            Some("website") => "website",
            _ if source.is_some() => "video",
            Some("webvideo") => "webvideo",
            _ if video => "webvideo",
            _ if thumbnail.is_some() => "image",
            _ => "website",
        };
        let title = clean_title(&self.title);
        let mut media = Media::new(
            kind,
            url.as_str(),
            if title.is_empty() {
                "Pinterest Pin"
            } else {
                &title
            },
        );
        if kind == "image" {
            media.src = thumbnail.map(|url| url.to_string());
        } else {
            if kind == "video" {
                media.src = source.map(|url| url.to_string());
            }
            media.thumbnail = thumbnail.map(|url| url.to_string());
        }
        media
    }
}

async fn follow_short_link(client: &reqwest::Client, mut url: Url) -> Option<String> {
    for _ in 0..4 {
        if let Some(id) = pin_id(&url) {
            return Some(id);
        }
        if url.scheme() != "https"
            || url.port().is_some()
            || !(short_link(&url) || shortener_redirect(&url))
        {
            return None;
        }
        let response = client.get(url.clone()).send().await.ok()?;
        if !response.status().is_redirection() {
            return None;
        }
        url = url
            .join(
                response
                    .headers()
                    .get(reqwest::header::LOCATION)?
                    .to_str()
                    .ok()?,
            )
            .ok()?;
    }
    pin_id(&url)
}

async fn oembed(client: &reqwest::Client, url: &Url) -> Option<EmbedMetadata> {
    let mut response = client
        .get(OEMBED)
        .query(&[("url", url.as_str()), ("ref", "oembed-discovery")])
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?;
    let mut json = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if json.len() + chunk.len() > 16 * 1024 {
            return None;
        }
        json.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&json).ok()
}

fn published_metadata(html: &str) -> EmbedMetadata {
    use scraper::{Html, Selector};

    let document = Html::parse_document(html);
    let meta = |property: &str| {
        let selector = Selector::parse(&format!("meta[property='{property}']")).unwrap();
        document.select(&selector).find_map(|entry| {
            entry
                .value()
                .attr("content")
                .filter(|value| !value.trim().is_empty())
                .map(str::to_owned)
        })
    };
    let scripts = Selector::parse("script[type='application/ld+json']").unwrap();
    let video = document.select(&scripts).find_map(|entry| {
        let object: Value = serde_json::from_str(&entry.text().collect::<String>()).ok()?;
        (object["@type"].as_str() == Some("VideoObject")).then_some(object)
    });
    EmbedMetadata {
        kind: if video.is_some() {
            "video".into()
        } else {
            String::new()
        },
        title: meta("og:title").unwrap_or_default(),
        thumbnail_url: meta("og:image").filter(|url| cdn_image(url).is_some()),
        video_url: video.and_then(|object| object["contentUrl"].as_str().map(str::to_owned)),
    }
}

async fn public_pin_metadata(client: &reqwest::Client, url: &Url) -> Option<EmbedMetadata> {
    const PAGE_LIMIT: usize = 2 * 1024 * 1024;
    let mut response = client
        .get(url.clone())
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?;
    let mut bytes = Vec::new();
    while bytes.len() < PAGE_LIMIT {
        let Some(chunk) = response.chunk().await.ok()? else {
            break;
        };
        bytes.extend_from_slice(&chunk[..chunk.len().min(PAGE_LIMIT - bytes.len())]);
    }
    Some(published_metadata(&String::from_utf8_lossy(&bytes)))
}

pub async fn resolve(client: &reqwest::Client, url: Url, hint: Option<&str>) -> Media {
    let Some(id) = follow_short_link(client, url.clone()).await else {
        return Media::new("website", url.as_str(), "Pinterest Pin");
    };
    let url = canonical_url(&id);
    let mut metadata = public_pin_metadata(client, &url).await.unwrap_or_default();
    if metadata.thumbnail_url.is_none() {
        if let Some(embed) = oembed(client, &url).await {
            if metadata.kind.is_empty() {
                metadata.kind = embed.kind;
            }
            if metadata.title.trim().is_empty() {
                metadata.title = embed.title;
            }
            metadata.thumbnail_url = embed.thumbnail_url;
        }
    }
    metadata.media(&url, hint)
}

pub fn saved_pin(entry: &Value, path: &str) -> Option<Media> {
    let kind = entry["type"].as_str()?;
    if !matches!(kind, "website" | "image" | "video" | "webvideo") {
        return None;
    }
    let url = web_url(path)?;
    if !is_pin_link(&url) {
        return None;
    }
    let name = clean_title(entry["name"].as_str().unwrap_or_default());
    let name = if name.is_empty() {
        "Pinterest Pin"
    } else {
        &name
    };
    let source = entry["src"].as_str().and_then(if kind == "video" {
        cdn_video
    } else {
        cdn_image
    });
    let thumbnail = entry["thumbnail"].as_str().and_then(cdn_image);
    let kind = match kind {
        "webvideo" if pin_id(&url).is_some() => "webvideo",
        "video" if source.is_some() => "video",
        "image" if source.is_some() => "image",
        _ => "website",
    };
    let mut media = Media::new(kind, url.as_str(), name);
    if matches!(kind, "image" | "video") {
        media.src = source.map(|url| url.to_string());
    }
    media.thumbnail = thumbnail.map(|url| url.to_string());
    Some(media)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn accepts_pin_share_and_embed_urls_but_not_lookalikes() {
        for value in [
            "https://www.pinterest.com/pin/1407443622714584/?utm_source=share",
            "https://fr.pinterest.com/pin/1407443622714584/sent/",
            "https://pinterest.co.uk/pin/1407443622714584/",
            "https://www.pinterest.com/pin/example-pin--1407443622714584/",
            "https://assets.pinterest.com/ext/embed.html?src=oembed&id=1407443622714584",
        ] {
            assert_eq!(
                pin_id(&Url::parse(value).unwrap()).as_deref(),
                Some("1407443622714584")
            );
        }
        assert!(is_pin_link(&Url::parse("https://pin.it/Example").unwrap()));
        for value in [
            "https://pinterest.com.example.org/pin/1407443622714584/",
            "https://evil.example/pin/1407443622714584/",
            "https://www.pinterest.com/boards/1407443622714584/",
            "https://www.pinterest.com/pin/missing/",
        ] {
            assert!(!is_pin_link(&Url::parse(value).unwrap()));
        }
    }

    #[test]
    fn restores_only_pinterest_cdn_images_and_keeps_the_original_pin_link() {
        let url = canonical_url("1407443622714584");
        let src = "https://i.pinimg.com/236x/60/1f/d2/example.jpg";
        let embed = EmbedMetadata {
            kind: "rich".into(),
            title: "  Pin   title ".into(),
            thumbnail_url: Some(src.into()),
            ..Default::default()
        };
        let image = embed.media(&url, None);
        assert_eq!(image.kind, "image");
        assert_eq!(image.name, "Pin title");
        assert_eq!(image.src.as_deref(), Some(src));
        assert_eq!(image.path, url.as_str());
        let saved = saved_pin(&json!(image), url.as_str()).unwrap();
        assert_eq!(saved.src.as_deref(), Some(src));
        assert_eq!(embed.media(&url, Some("website")).kind, "website");
        assert_eq!(
            embed.media(&url, Some("webvideo")).thumbnail.as_deref(),
            Some(src)
        );
        let injected = saved_pin(
            &json!({"type":"image","src":"https://i.pinimg.com.evil.test/a.jpg"}),
            url.as_str(),
        )
        .unwrap();
        assert_eq!(injected.kind, "website");
        assert!(injected.src.is_none());
    }

    #[test]
    fn video_oembed_retains_poster_and_uses_the_official_player() {
        let id = "1407443622714584";
        let url = canonical_url(id);
        let embed = EmbedMetadata {
            kind: "rich".into(),
            title: String::new(),
            thumbnail_url: Some(
                "https://i.pinimg.com/videos/thumbnails/originals/12/34/56/frame.jpg".into(),
            ),
            ..Default::default()
        };
        let media = embed.media(&url, None);
        assert_eq!(media.kind, "webvideo");
        assert!(media.thumbnail.is_some());
        assert_eq!(
            video_embed(id).as_str(),
            "https://assets.pinterest.com/ext/embed.html?id=1407443622714584&src=oembed"
        );
    }

    #[test]
    fn uses_the_public_video_object_and_higher_resolution_open_graph_image() {
        let url = canonical_url("400961173093248299");
        let data = published_metadata(
            r#"
            <meta property="og:image" content="https://i.pinimg.com/736x/59/28/9b/poster.jpg">
            <meta property="og:title" content="Public Pin">
            <script type="application/ld+json">{"@type":"SocialMediaPosting","headline":"A Pin"}</script>
            <script type="application/ld+json">{"@type":"VideoObject","contentUrl":"https://v1.pinimg.com/videos/mc/clip.mp4"}</script>
        "#,
        );
        let clip = data.media(&url, None);
        assert_eq!(clip.kind, "video");
        assert_eq!(
            clip.thumbnail.as_deref(),
            Some("https://i.pinimg.com/736x/59/28/9b/poster.jpg")
        );
        assert_eq!(saved_pin(&json!(clip), url.as_str()).unwrap().src, clip.src);
        assert_eq!(data.media(&url, Some("website")).kind, "website");
        let playlist = published_metadata(
            r#"
            <script type="application/ld+json">{"@type":"VideoObject","contentUrl":"https://v1.pinimg.com/videos/hls/clip.m3u8"}</script>
        "#,
        );
        assert_eq!(playlist.media(&url, None).kind, "webvideo");
        assert!(playlist.media(&url, None).src.is_none());
        assert!(shortener_redirect(
            &Url::parse("https://api.pinterest.com/url_shortener/46G08kVO5/redirect/").unwrap()
        ));
        assert!(!shortener_redirect(
            &Url::parse("https://api.pinterest.com/other/46G08kVO5/").unwrap()
        ));
    }
}

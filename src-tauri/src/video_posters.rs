use crate::scene::{self, Media};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
    time::SystemTime,
};

const MAX_POSTERS: usize = 256;
const MAX_POSTER_BYTES: u64 = 384 * 1024;

pub struct VideoPosters {
    folder: PathBuf,
    writes: Mutex<()>,
}

pub fn key(media: &Media) -> Option<String> {
    if !matches!(
        media.kind.as_str(),
        "video" | "youtube" | "tiktok" | "webvideo"
    ) {
        return None;
    }
    let mut url = scene::web_url(&media.path)?;
    let identity = match (media.kind.as_str(), &media.video_id) {
        ("youtube" | "tiktok", Some(id)) => format!("{}:{id}", media.kind),
        _ => {
            url.set_fragment(None);
            url.to_string()
        }
    };
    Some(URL_SAFE_NO_PAD.encode(Sha256::digest(identity.as_bytes())))
}

impl VideoPosters {
    pub fn new(profile: &Path) -> Self {
        Self {
            folder: profile.join("video-posters"),
            writes: Mutex::new(()),
        }
    }

    pub fn find(&self, key: &str) -> Option<PathBuf> {
        let file = self.folder.join(format!("{key}.jpg"));
        let metadata = fs::symlink_metadata(&file).ok()?;
        (metadata.is_file() && (4..=MAX_POSTER_BYTES).contains(&metadata.len())).then_some(file)
    }

    pub fn store(&self, key: &str, jpeg: &[u8]) -> std::io::Result<()> {
        if !jpeg.starts_with(&[0xff, 0xd8, 0xff])
            || !jpeg.ends_with(&[0xff, 0xd9])
            || jpeg.len() as u64 > MAX_POSTER_BYTES
        {
            return Ok(());
        }
        let Ok(_guard) = self.writes.lock() else {
            return Ok(());
        };
        if self.find(key).is_some() {
            return Ok(());
        }
        fs::create_dir_all(&self.folder)?;
        let mut file = tempfile::NamedTempFile::new_in(&self.folder)?;
        file.write_all(jpeg)?;
        file.persist(self.folder.join(format!("{key}.jpg")))?;
        self.prune()
    }

    fn prune(&self) -> std::io::Result<()> {
        let mut entries: Vec<_> = fs::read_dir(&self.folder)?
            .filter_map(Result::ok)
            .filter_map(|entry| {
                let path = entry.path();
                let metadata = entry.metadata().ok()?;
                (path.extension()?.eq_ignore_ascii_case("jpg") && metadata.is_file())
                    .then_some((metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH), path))
            })
            .collect();
        let overflow = entries.len().saturating_sub(MAX_POSTERS);
        if overflow > 0 {
            entries.sort_unstable();
            for (_, path) in entries.into_iter().take(overflow) {
                let _ = fs::remove_file(path);
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_youtube_links_and_keeps_distinct_source_urls() {
        let key_for = |url| key(&scene::describe(url, None, None).unwrap()).unwrap();
        assert_eq!(
            key_for("https://youtu.be/GTBNQ-qX0IU"),
            key_for("https://www.youtube.com/shorts/GTBNQ-qX0IU?feature=share")
        );
        assert_eq!(
            key_for("https://media.example.com/a.mp4"),
            key_for("https://media.example.com/a.mp4#t=2")
        );
        assert_ne!(
            key_for("https://media.example.com/a.mp4?quality=1"),
            key_for("https://media.example.com/a.mp4?quality=2")
        );
    }

    #[test]
    fn cache_survives_reopen_and_prunes_old_frames() {
        let dir = tempfile::tempdir().unwrap();
        let cache = VideoPosters::new(dir.path());
        let jpeg = &[0xff, 0xd8, 0xff, 0xe0, 0xff, 0xd9];
        cache.store("bad", b"not an image").unwrap();
        assert!(cache.find("bad").is_none());
        cache.store("saved", jpeg).unwrap();
        let reopened = VideoPosters::new(dir.path());
        assert_eq!(fs::read(reopened.find("saved").unwrap()).unwrap(), jpeg);
        for index in 0..MAX_POSTERS {
            let path = cache.folder.join(format!("{index}.jpg"));
            fs::write(path, jpeg).unwrap();
        }
        reopened.store("next", jpeg).unwrap();
        assert!(reopened.find("next").is_some());
        assert_eq!(fs::read_dir(&reopened.folder).unwrap().count(), MAX_POSTERS);
    }
}

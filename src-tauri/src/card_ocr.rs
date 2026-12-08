use tauri::{
    WebviewWindow,
    ipc::{InvokeBody, Request},
};

const MAX_EDGE: u32 = 2304;
const MAX_PIXELS: u32 = 3_200_000;

fn pixels(data: &[u8]) -> Result<(u32, u32, &[u8]), String> {
    let (header, image) = data
        .split_at_checked(8)
        .ok_or("Missing image dimensions.")?;
    let width = u32::from_le_bytes(header[..4].try_into().unwrap());
    let height = u32::from_le_bytes(header[4..].try_into().unwrap());
    if !(1..=MAX_EDGE).contains(&width)
        || !(1..=MAX_EDGE).contains(&height)
        || width * height > MAX_PIXELS
        || (width * height) as usize != image.len()
    {
        return Err("Invalid image dimensions for text recognition.".into());
    }
    Ok((width, height, image))
}

#[tauri::command]
pub async fn recognize_card_text(
    window: WebviewWindow,
    request: Request<'_>,
) -> Result<Option<String>, String> {
    if window.label() != "main" {
        return Err("Unavailable outside the Frame canvas.".into());
    }
    let InvokeBody::Raw(body) = request.body() else {
        return Err("Expected image pixels.".into());
    };
    let (width, height, image) = pixels(body)?;
    #[cfg(windows)]
    {
        let image = image.to_vec();
        tauri::async_runtime::spawn_blocking(move || recognize(&image, width, height))
            .await
            .map_err(crate::err)?
    }
    #[cfg(not(windows))]
    {
        let _ = (width, height, image);
        Ok(None)
    }
}

#[cfg(windows)]
fn recognize(image: &[u8], width: u32, height: u32) -> Result<Option<String>, String> {
    use windows::{
        Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap},
        Media::Ocr::OcrEngine,
        Security::Cryptography::CryptographicBuffer,
        Win32::System::WinRT::{RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize},
    };

    // Both calls run on the same blocking worker so WinRT initialization stays balanced.
    unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.map_err(crate::err)?;
    let result = (|| -> windows::core::Result<Option<String>> {
        let engine = if let Ok(engine) = OcrEngine::TryCreateFromUserProfileLanguages() {
            engine
        } else {
            let languages = OcrEngine::AvailableRecognizerLanguages()?;
            if languages.Size()? == 0 {
                return Ok(None);
            }
            OcrEngine::TryCreateFromLanguage(&languages.GetAt(0)?)?
        };
        let buffer = CryptographicBuffer::CreateFromByteArray(image)?;
        let bitmap = SoftwareBitmap::CreateCopyFromBuffer(
            &buffer,
            BitmapPixelFormat::Gray8,
            width as i32,
            height as i32,
        )?;
        let result = engine.RecognizeAsync(&bitmap)?.join()?.Text()?;
        Ok(Some(
            result.to_string_lossy().chars().take(12_000).collect(),
        ))
    })();
    unsafe { RoUninitialize() };
    result.map_err(crate::err)
}

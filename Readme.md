# Frame

Frame là bảng tham chiếu đa phương tiện cho Windows, chạy trên Rust, Tauri và WebView2. Giao diện dùng [Supply UI](https://supply.family/ui/) với mã gốc `sui2-bc2eb32-gn-ps-r12-d105-s175-ml-fd`, chế độ tối mặc định và [Lucide](https://lucide.dev/).

## Trên canvas

- Kéo thả tệp, kéo liên kết từ trình duyệt, dán bằng **Ctrl+V** hoặc chọn **Link**. Video công khai có thể phát trực tiếp trên canvas khi trang cho phép xem trước. Frame lấy tỷ lệ từ khung hình nguồn.
- Dán link Pinterest hoặc kéo Pin công khai từ trình duyệt để thêm ảnh và video được Pinterest cung cấp cho xem trước. Menu chuột phải có **Open Pin on Pinterest** để mở nguồn.
- Dán link bài đăng X hoặc kéo link từ trình duyệt. Với bài công khai có video, Frame tự tạo thẻ video và giữ link nguồn trong menu **Open on X**.
- Dán URL trang HTTPS để mở thẻ website. Auto detect giữ các trang có video nhúng dưới dạng website và nhận riêng URL video trực tiếp hoặc từ nền tảng hỗ trợ. Rê chuột lên thẻ để cuộn và bấm trong trang, hoặc bấm icon **Open link in browser** ở góc phải để mở trong trình duyệt. Kéo mép ngoài thẻ để di chuyển, giữ **Ctrl** khi cuộn để zoom canvas.
- Chọn một thẻ rồi mở **More selection actions → Replace with link…** để thay nội dung bằng link khác. Frame giữ vùng đặt thẻ, thứ tự lớp, Group và Section. Khi thay video, có thể chọn giữ ghi chú ở các mốc giây và giữ cài đặt loop theo tỷ lệ timeline. **Ctrl+Shift+R** lặp thao tác đã lưu gần nhất trong phiên làm việc, gồm thay link, đổi màu note và chỉnh style Shape. Khi lặp thay link, Frame dùng link và các tùy chọn giữ ghi chú, loop từ lần trước trên thẻ mới chọn.
- Xem ảnh, GIF, APNG, WebP động và video trực tiếp. Thẻ media có góc bo nhẹ. TIFF và PSD có thể tạo ảnh xem trước.
- Mở **Palette** ở vùng thao tác của ảnh hoặc nút **Palette options** trên dải màu. Bấm **Remove palette** để xóa dải màu, hoặc **Extract again** để trích lại. Có thể hoàn tác bằng **Ctrl+Z**.
- Chọn ảnh rồi dùng **Palette**. Frame lấy cả màu chủ đạo lẫn màu nhấn và lưu bộ màu cùng board. Bấm một màu để sao chép mã hex hoặc mở **Use palette colors** để dùng với công cụ vẽ. Bấm **Extract again** trong bảng màu để tính lại palette đã lưu. Với ảnh online, máy chủ cần cho phép trình duyệt đọc pixel.
- Phát âm thanh ngay trên thẻ. Với mô hình glTF, GLB, OBJ, STL, PLY, FBX, 3MF hoặc USDZ tương thích, bấm **Orbit**, kéo để xoay và cuộn hoặc dùng nút zoom để phóng to mô hình. Bấm **Done** để quay về canvas.
- Audio và video mặc định tắt tiếng. Video chạy khi rê chuột, chọn riêng một video hoặc quét chọn một cụm. Khi phát cụm, preview video web thay đổi độ phân giải theo kích thước thẻ và ưu tiên độ mượt cho thẻ đang thao tác. Clip cục bộ ở ngoài vùng nhìn đủ lâu sẽ nhả bộ giải mã rồi tiếp tục ở vị trí cũ khi quay lại. Nút loa bật hoặc tắt âm thanh của từng thẻ.
- PDF, bảng tính, phông chữ, lưu trữ, ảnh HEIC và Camera RAW hiện dưới dạng thẻ tệp. Thẻ văn bản, Markdown, CSV và mã nguồn có đoạn xem trước ngắn. **Open file** mở tệp trong ứng dụng mặc định.
- Kéo từ vùng trống để quét chọn. Giữ **Shift** để chọn thêm. **Ctrl+D** nhân bản vùng chọn. **Ctrl+Z** hoàn tác, **Ctrl+Shift+Z** làm lại.
- Kéo góc khung chọn chung để scale nhiều thẻ cùng tỷ lệ quanh góc đối diện. Dùng **Ctrl+Shift+]** để đưa vùng chọn lên trên cùng hoặc **Ctrl+Shift+[** để đưa xuống dưới cùng. Chọn thẻ giữ nguyên thứ tự lớp.
- Khi kéo thẻ, cụm thẻ hoặc Section đến gần thẻ khác, Frame hít theo mép hoặc tâm và hiện đường căn. Giữ **Alt** trong lúc kéo để di chuyển tự do.
- Note đổi màu nền khi được chọn. Nhấp đúp vào note rồi kéo qua chữ để thấy vùng ký tự được bôi xanh. Kéo một cạnh để chỉnh riêng chiều rộng hoặc chiều cao của khung chữ, hoặc kéo góc để thu phóng cả note theo tỷ lệ.
- Nhấn **Ctrl+F** để tìm tên thẻ, tên file, URL, ghi chú và mốc video, có hoặc không dấu. Dùng **↑ / ↓** để duyệt và **Enter** để nhảy tới kết quả. Kết quả ghi chú video tạm dừng clip ở timestamp tương ứng.
- Dùng **Ctrl+G** để gom vùng chọn thành một nhóm và **Ctrl+Shift+G** để tách. **Ctrl+click** chọn riêng một thẻ trong nhóm.
- Chọn **Section** trên thanh công cụ hoặc nhấn **Shift+S**, rồi kéo một vùng trên canvas. Nhấp đúp tên để đổi tên, bấm chấm màu cạnh tên để đổi màu, kéo nhãn để di chuyển hoặc kéo cạnh để đổi kích thước. Kéo thẻ vào hoặc ra khỏi vùng để cập nhật thành viên. Mở **Organize board** để đi tới Section hoặc lưu góc nhìn trong **Saved views**. Dùng **Ctrl+Shift+I** để chỉ hiện vùng chọn và **Esc** để thoát.
- Chọn một hoặc hai clip rồi mở **Motion Review** để tua, đổi tốc độ phát và đặt loop. Với hai clip, tua từng clip và bấm **Set sync point** để căn chung hai mốc. Bước từng frame dùng timestamp của video cục bộ tương thích.
- Mở **Board Health** từ menu tên board để kiểm tra kích thước dự kiến của media nhúng, dung lượng file đã lưu, các link cần Internet và nguồn bị thiếu. Frame tự tạo bản khôi phục khi board có thay đổi. Sau khi mở một **Recovery copy**, lưu nó thành bản mới bằng **Save**.
- Các thẻ vừa chọn được đưa lên lớp trên cùng theo thứ tự sẵn có của cụm. Thứ tự lớp được lưu trong board và có thể hoàn tác.
- Khi thả chuột sau khi quét chọn, các video trong vùng nhìn tự phát theo nhóm nhỏ, ưu tiên gần tâm canvas. Cuộn chúng ra khỏi khung nhìn để tạm dừng, hoặc bỏ chọn để kết thúc phát theo vùng quét.
- Frame lưu khung hình xem trước của video phát qua trình phát web trong bộ nhớ đệm trên máy. Khi mở lại board, thẻ có thể hiện hình trước khi video tải xong. Frame giữ tối đa hai trình phát web vừa dùng trong bốn giây để rê qua lại nhanh hơn.
- Thanh công cụ ngang có **Pen**, **Shape**, **Text** và **Section**. Nhấn **P** để vẽ bút, **M** cho marker, **E** để quét xóa nét và hình, **S** để vẽ hình và **T** để bấm lên canvas rồi gõ ghi chú. Nhấn **V** hoặc **Esc** để trở về chế độ chọn thẻ.
- Khi bật công cụ, hàng tuỳ chọn phía trên cho phép đổi màu và độ dày nét của Pen hoặc Marker. Độ dày nét tính theo canvas, nhất quán giữa các mức zoom. Trong hàng tuỳ chọn **Text**, dùng **Text color** để đổi màu chữ và **Box color** để đổi nền note.
- Bật **Shape** để tìm và chọn kiểu hình hoặc bấm **Style** để đặt màu nền, màu viền và độ dày viền cho hình mới. Khi chọn Text hoặc Shape, thanh định dạng xuất hiện cạnh thẻ. Nhấp đúp hình chữ nhật, ellipse, hình thoi hoặc tam giác để nhập nhãn trực tiếp. Có thể đổi màu, cỡ chữ, in đậm và căn lề cho Text và nhãn hình.
- Kéo chuột phải để di chuyển cửa sổ. Kéo chuột giữa hoặc giữ **Space** để di chuyển canvas. Cuộn hoặc giữ **Ctrl+Space** và kéo để thu phóng.
- Chọn video rồi bấm **Loop** hoặc nhấp đúp để đặt hai mốc. Khả năng phát tệp phụ thuộc codec mà WebView2 hỗ trợ. Với video yêu cầu đăng nhập, có DRM hoặc bị giới hạn xem trước, thẻ video có nút **Open video page** để mở trang nguồn.
- Rê chuột lên thẻ video để hiện **Play/Pause**, timeline và dấu ghi chú. Khi chỉ chọn thẻ, video phát với các nút ẩn. Tua tới khung hình rồi bấm **Add note at playhead** để ghi chú. Bấm trái vào dấu để xem và nhảy tới mốc. Bấm phải để **Edit note** hoặc **Delete note**.
- Bấm icon camera **Capture frame** trên thẻ video hoặc trong bảng **Loop** để thêm ảnh PNG cạnh video. Ảnh giữ độ phân giải của khung hình đang giải mã, kể cả khi thẻ được thu nhỏ. Video trực tuyến phụ thuộc độ phân giải và quyền chụp của nguồn phát.
- Chọn một thẻ ảnh rồi mở **More selection actions** để **Export as PNG…** hoặc **Export as JPG…**. Menu chuột phải của ảnh cũng có **Export image**. PNG giữ nền trong suốt. JPG dùng nền trắng và nén ở chất lượng cao.
- Chọn video cục bộ rồi mở **More selection actions → Compress video** để nén ở mức 1080p hoặc 720p. Frame chỉ thay clip trên bảng khi kết quả nhỏ hơn, giữ nguyên tệp nguồn, ghi chú và loop. Các video đã nén được lưu bên trong `.frame` khi bấm **Save**.

**Save** và **Save As** lưu bảng cùng ảnh, video, audio, mô hình và các tệp nguồn cục bộ vào một file `.frame`. Để chia sẻ bảng, gửi file này và mở bằng Frame 2.1 trở lên. Frame giữ link video và các tài nguyên trực tuyến dưới dạng URL, nên nội dung đó cần Internet. Khi lưu bảng cũ hoặc bảng AnimRef `.purgif`, Frame đóng gói các tệp nguồn hiện có.

Với bản cài Windows, Frame tự đăng ký icon tài liệu `.frame` và thao tác mở bằng nhấp đúp khi Windows chưa có ứng dụng mặc định cho đuôi này. Nếu Windows đã chọn bản Frame đang dùng qua **Open with**, Frame cập nhật icon Giấy than cho liên kết đó. Với bản portable, mở menu tên board → **Associate .frame files with Windows**. Nếu Windows đang dùng một ứng dụng khác cho `.frame`, chọn Frame trong **Default apps**. Dùng lại tùy chọn trong app nếu chuyển `Frame.exe` portable sang thư mục khác.

## Chạy và đóng gói

Cần Node.js 22.12 trở lên, Rust stable, MSVC với Windows SDK và Microsoft Edge WebView2 Runtime.

```sh
npm ci
npm start
npm run package
```

Bản portable nằm trong thư mục `out/frame-<version>/`. Mở trực tiếp `Frame.exe` trên máy có WebView2 Runtime. Bản Electron cũ vẫn có thể chạy bằng `npm run start:electron`.

Chạy `npm run package:setup` để tạo thêm `FrameSetup.exe` cho Windows x64 trong cùng thư mục. Bộ cài dùng tài khoản Windows hiện tại và thêm Frame vào Start Menu. Có thể tải cả bộ cài lẫn bản portable từ [GitHub Releases](https://github.com/youngmin2k/Frame/releases/latest).

Dùng **Check for updates…** trong menu tên board để cập nhật bản portable hoặc bản cài Windows từ [GitHub Releases](https://github.com/youngmin2k/Frame/releases). Từ 2.9.4, Frame kiểm tra bằng `Frame-update.json` và tải trực tiếp từ trang phát hành công khai, không dùng hạn mức GitHub API hay cần token. Frame xác minh SHA-256, thay `Frame.exe` trong thư mục hiện tại rồi mở lại board đã lưu. Với bản cài, Frame cũng cập nhật phiên bản hiển thị trong danh sách ứng dụng Windows.

Frame phát triển từ [AnimRef](https://github.com/lettucegoblin/AnimRef) của lettucegoblin theo [giấy phép MIT](LICENSE).

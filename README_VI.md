<p align="center">
  <img src="build/icon.png" alt="Biểu tượng Hongguo Drama Desktop" width="104" height="104">
</p>

<h1 align="center">Hongguo Drama · Bản máy tính</h1>

<p align="center">
  <strong>Tìm, xem liền mạch, tự sửa lỗi phát bằng AI, đồng bộ, tải xuống và ghép phim ngắn trong một ứng dụng máy tính.</strong>
</p>

<p align="center">
  Duyệt chung phim từ Hồng Quả, Xifan, Hema, các nguồn quốc tế tùy chọn và nguồn tự thêm trên <strong>macOS</strong>, <strong>Windows</strong> và <strong>Linux</strong>.<br>
  Dữ liệu lưu trên máy bằng SQLite, có thể đồng bộ với tài khoản Hồng Quả, cấu hình lấy nguồn có chữ ký số và AI sửa lỗi phát bằng một lần bấm.
</p>

<p align="center">
  <a href="https://jaoktom.cv/"><img alt="Trang tải chính thức (jaoktom.cv)" src="docs/assets/btn-download-site-en.svg" height="54"></a>
  &nbsp;&nbsp;
  <a href="https://github.com/jackotom/hongguo-drama/releases/latest"><img alt="Bản phát hành trên GitHub" src="docs/assets/btn-download-github-en.svg" height="54"></a>
</p>

<p align="center">
  <a href="https://github.com/jackotom/hongguo-drama/releases/latest"><img alt="Bản phát hành mới nhất" src="https://img.shields.io/github/v/release/jackotom/hongguo-drama?style=flat-square&color=c8383d"></a>
  <img alt="Nền tảng: macOS arm64 / x64, Windows x64, Linux x64" src="https://img.shields.io/badge/platforms-macOS_arm64_%2F_x64_%C2%B7_Win_x64_%C2%B7_Linux_x64-4b5563?style=flat-square">
  <img alt="AI tự kiểm tra và cầu nối công cụ AI trên máy" src="https://img.shields.io/badge/diagnostics-AI_Self--Check_%26_Policy_Hub-2f6f62?style=flat-square">
  <img alt="SQLite trên máy, đồng bộ đám mây tùy chọn" src="https://img.shields.io/badge/storage-SQLite_%2B_Optional_Cloud_Sync-55746b?style=flat-square">
  <a href="LICENSE"><img alt="Giấy phép GPL-3.0" src="https://img.shields.io/badge/license-GPL--3.0-555555?style=flat-square"></a>
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README_ZH.md">简体中文</a> · <strong>Tiếng Việt</strong>
</p>

<p align="center">
  <a href="#download"><strong>Tải về</strong></a> ·
  <a href="#whats-new">Có gì mới</a> ·
  <a href="#gallery">Hình ảnh</a> ·
  <a href="#shortcuts">Phím tắt</a> ·
  <a href="#nas">NAS / Docker</a> ·
  <a href="#faq">Câu hỏi thường gặp</a> ·
  <a href="#build">Chạy từ mã nguồn</a> ·
  <a href="PRIVACY.md">Quyền riêng tư</a> ·
  <a href="https://github.com/jackotom/hongguo-drama/issues">Báo lỗi</a>
</p>

<p align="center">
  <img src="docs/screenshots/macos-v10.4.1-discover.webp" alt="Trang Khám phá của Hongguo Drama v10.4.1" width="100%">
</p>
<p align="center">
  <sub><strong>v10.4.1 trên macOS</strong> — Giao diện thư viện sáng, gọn, có mục Phim mới, 5 bảng xếp hạng chính thức và phát ngay khi bấm.</sub>
</p>

---

<a id="download"></a>

## Tải về và cài đặt

> [!IMPORTANT]
> ### Tải ở đâu
> - **Nên dùng — trang tải chính thức:** **[https://jaoktom.cv/](https://jaoktom.cv/)** *(máy chủ Cloudflare R2 tải nhanh, có hướng dẫn từng bước cho cả 4 nền tảng)*
> - **Dự phòng — GitHub:** **[bản phát hành mới nhất](https://github.com/jackotom/hongguo-drama/releases/latest)** · [tất cả các bản và nhật ký thay đổi](https://github.com/jackotom/hongguo-drama/releases) *(có kèm `SHA256SUMS.txt`)*

Các gói cho cả 4 nền tảng đều được tạo bằng GitHub Actions (chưa ký số, chưa được Apple công chứng):

| Nền tảng | Nơi tải | Loại gói và ghi chú |
|---|---|---|
| **Mac dùng chip Apple** (M1–M4, macOS 13 trở lên) | **[Trang chính thức](https://jaoktom.cv/)** · [GitHub](https://github.com/jackotom/hongguo-drama/releases/latest) | `DMG` / `ZIP` (`mac-arm64`), chưa ký số; cập nhật được ngay trong ứng dụng |
| **Mac dùng chip Intel** (x64, macOS 13 trở lên) | **[Trang chính thức](https://jaoktom.cv/)** · [GitHub](https://github.com/jackotom/hongguo-drama/releases/latest) | `DMG` / `ZIP` (`mac-x64`), chưa ký số; cập nhật được ngay trong ứng dụng |
| **Windows x64** | **[Trang chính thức](https://jaoktom.cv/)** · [GitHub](https://github.com/jackotom/hongguo-drama/releases/latest) | Bộ cài `NSIS` / `EXE` một file không cần cài / `ZIP` giải nén là chạy (tự cập nhật được), chưa ký số |
| **Linux x64** | **[Trang chính thức](https://jaoktom.cv/)** · [GitHub](https://github.com/jackotom/hongguo-drama/releases/latest) | `AppImage`, có sẵn bộ giải mã phần mềm WASM dự phòng và tự dò FFmpeg khi chạy |

> **Điện thoại Android / Android TV:** tải ở [N3urda/hongguoTV](https://github.com/N3urda/hongguoTV) (do người khác phát triển riêng, không thuộc các gói phát hành và kiểm tra của dự án này).

### Mở ứng dụng lần đầu

> [!WARNING]
> **macOS (bản chưa ký số, chưa công chứng)**
>
> Lần đầu mở, macOS có thể báo ứng dụng "bị hỏng" hoặc "không rõ nhà phát triển":
> 1. Mở file `.dmg` và kéo **红果短剧.app** vào thư mục **Applications (Ứng dụng)**.
> 2. Chạy lệnh sau trong Terminal:
>    ```sh
>    xattr -cr /Applications/红果短剧.app
>    ```
> 3. Mở ứng dụng trong Applications. Nếu vẫn bị hỏi, hãy cho phép trong **Cài đặt hệ thống → Quyền riêng tư & Bảo mật**.

| Nền tảng | Lần đầu mở |
|---|---|
| **Windows** | Nếu Microsoft Defender SmartScreen cảnh báo vì file chưa ký số, bấm **More info (Thông tin thêm) → Run anyway (Vẫn chạy)**. |
| **Linux** | Cấp quyền chạy cho AppImage rồi mở: `chmod +x hongguo-downloader-*-linux-x64.AppImage && ./hongguo-downloader-*-linux-x64.AppImage` |

---

<a id="whats-new"></a>

## Có gì mới trong 10.x

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>AI tự kiểm tra và cầu nối công cụ AI</h3>
      <ul>
        <li><strong>Dò máy chủ nhiều vòng:</strong> chỉ cần bấm một lần trong trang <em>Chẩn đoán phát</em>, AI sẽ kiểm tra các tuyến bị lỗi, đổi định danh thiết bị, phát thử luồng thật trong bộ nhớ và hiện nhật ký từng vòng.</li>
        <li><strong>Dùng công cụ AI của bạn:</strong> tự tìm công cụ dòng lệnh trên máy (<code>Codex</code>, <code>Claude Code</code>, <code>Antigravity CLI</code>, <code>Gemini CLI</code>, <code>OpenCode</code>), AI chạy trên máy (<code>Ollama</code>, <code>LM Studio</code>) và hơn 10 dịch vụ tương thích OpenAI (DeepSeek, SiliconFlow, DashScope, Volcengine, Moonshot, Zhipu, OpenRouter, Gemini, OpenAI, tự thêm).</li>
        <li><strong>Thiết kế an toàn:</strong> cầu nối chỉ mở ở <code>127.0.0.1</code>, dùng mã truy cập một lần và chống DNS rebinding; tự ẩn khóa bí mật và đường dẫn; khóa API được hệ điều hành mã hóa; khôi phục cấu hình chính thức bằng một lần bấm.</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>Cấu hình lấy nguồn và cộng đồng</h3>
      <ul>
        <li><strong>Cập nhật nhanh có chữ ký số:</strong> gói cấu hình được xác minh bằng Ed25519, chỉ cập nhật địa chỉ và tham số yêu cầu, không chạy mã từ xa.</li>
        <li><strong>Tuyến tùy chỉnh v2:</strong> tự khai báo tuyến HTTPS công khai với quy tắc <code>extract</code>, có chặn SSRF và địa chỉ mạng nội bộ.</li>
        <li><strong>Chia sẻ và nhập dễ dàng:</strong> sao chép câu lệnh chẩn đoán đã ẩn thông tin để hỏi AI bên ngoài, nhập qua liên kết <code>hongguo-drama://</code> hoặc file JSON, tự bỏ cấu hình trùng và chia sẻ với cộng đồng.</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Trình phát và Lướt phim</h3>
      <ul>
        <li><strong>Phát gộp nhiều tập:</strong> nối mỗi <em>N</em> tập ngắn thành một luồng liền mạch, chuyển tiếng mượt, không khựng hay lụp bụp kể cả với phim hơn 100 tập.</li>
        <li><strong>Ưu tiên luồng gốc và tự xử lý khi kẹt:</strong> tự chuyển từ ByteVC2 sang luồng HEVC/H.264, phát hiện kẹt sau 45 giây, chọn máy chủ nhanh nhất, lưu đệm theo phân đoạn, tải trước 2 tập, chuyển mã H.264 trước ở chế độ nền, và hai bộ giải mã phần mềm WebCodecs + WASM HEVC.</li>
        <li><strong>Điều khiển khi xem:</strong> 5 kiểu hiển thị phim dọc (có nền mờ theo thời gian thực), khóa phim đang xem, biểu tượng cảm xúc chính thức trong bình luận chạy, giữ phím Space để xem nhanh 2x không vướng nút, bỏ qua mở đầu/kết thúc theo từng phim, chế độ tắt đèn và làm nét Anime4K 2x.</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>Tìm phim từ nhiều nguồn</h3>
      <ul>
        <li><strong>Có sẵn nguồn Trung Quốc:</strong> tìm và duyệt chung <strong>Hồng Quả</strong> (có mục <strong>Phim mới</strong>, 5 bảng xếp hạng chính thức: tổng hợp, phim mới, người đóng, truyện tranh, AI, và chọn ngẫu nhiên), <strong>Xifan</strong> và <strong>Hema</strong>.</li>
        <li><strong>Nguồn quốc tế tùy chọn (bản máy tính):</strong> bật <strong>DramaBox</strong> hoặc <strong>ReelShort</strong> bằng phiên đăng nhập web riêng trên máy (chỉ để xem nội dung chính bạn đã mở khóa hợp lệ; có hỗ trợ proxy).</li>
        <li><strong>Nguồn tự thêm và công cụ:</strong> nhập/xuất hàng loạt nguồn (file, URL, danh sách dán vào), hỗ trợ Apple CMS V10 XML, phát HLS, đọc liên kết chia sẻ hoặc ID phim và tìm phần trước/phần sau.</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Tải đa luồng và ghép bằng GPU</h3>
      <ul>
        <li><strong>Tải nhanh, ít hỏng giữa chừng:</strong> tải song song theo phân đoạn, tự đổi máy chủ khi lỗi, lọc theo độ phân giải, chọn chất lượng và tùy chọn thống nhất định dạng mã hóa cho cả phim.</li>
        <li><strong>Chuyển mã và ghép bằng phần cứng:</strong> tùy chọn dùng GPU qua macOS VideoToolbox, NVIDIA NVENC / AMD AMF trên Windows và NVENC trên Linux để ghép nhanh hoặc xuất cả phim thành MP4 H.264 (có cảnh báo khi thiếu tập).</li>
        <li><strong>Xem ngoại tuyến và khôi phục:</strong> xuất kèm bình luận chạy và bình luận, ghép bình luận chạy cùng phim, quét thư mục để nối lại phim đã chuyển chỗ hoặc đổi tên.</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>Đồng bộ, cửa sổ linh hoạt và bản web cho NAS</h3>
      <ul>
        <li><strong>Đồng bộ tài khoản Hồng Quả (tùy chọn):</strong> đăng nhập bằng SMS, đồng bộ tiến độ xem, quản lý lịch sử trên đám mây, thư mục yêu thích chính thức (tạo/đổi tên/chuyển/xóa), lượt thích, đặt trước, tin nhắn, đăng bình luận và bình luận chạy.</li>
        <li><strong>Tiện dụng trên máy tính:</strong> bố cục ngang/dọc, luôn nằm trên cùng, chỉnh độ trong suốt và cho chuột bấm xuyên qua, cửa sổ nhỏ kín đáo, Picture-in-Picture của hệ thống, thu xuống khay, chặn máy ngủ, chụp ảnh PNG, giao diện tiếng Việt, tiếng Anh, tiếng Trung giản thể và phồn thể.</li>
        <li><strong>Tự cài bản web/API trên NAS:</strong> có sẵn trong mã nguồn (<code>server/</code> và <code>compose.yaml</code>), đăng nhập bằng tên và mật khẩu (cookie HttpOnly 7 ngày) hoặc <code>HONGGUO_TOKEN</code>.</li>
      </ul>
    </td>
  </tr>
</table>

---

<a id="gallery"></a>

## Hình ảnh giao diện

Ảnh chụp dùng giao diện tiếng Trung; bạn có thể đổi sang tiếng Việt trong phần cài đặt.

<p align="center">
  <img src="docs/screenshots/macos-v10.4.1-immersive.webp" alt="Trang Lướt phim của Hongguo Drama v10.4.1" width="100%">
</p>
<p align="center">
  <sub><strong>Lướt phim</strong> — Phim dọc tràn khung, biểu tượng cảm xúc trong bình luận chạy, hiện chất lượng 1080P, khóa phim đang xem, 5 kiểu hiển thị và chế độ tắt đèn.</sub>
</p>

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="docs/screenshots/macos-v10.4.1-diagnostics.webp" alt="Chẩn đoán phát và AI tự kiểm tra" width="100%"><br>
      <sub><strong>Chẩn đoán phát và AI tự kiểm tra</strong><br>AI sửa lỗi bằng một lần bấm, chọn bộ giải mã WebCodecs/WASM, công cụ sửa proxy và tường lửa, đổi định danh thiết bị, tự kiểm tra cấu hình có chữ ký số.</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="docs/screenshots/macos-v10.4.1-account.webp" alt="Tài khoản Hồng Quả và đồng bộ" width="100%"><br>
      <sub><strong>Tài khoản Hồng Quả và đồng bộ</strong><br>Lịch sử xem chung, bật/tắt đồng bộ tiến độ, thư mục yêu thích chính thức, lượt thích, đặt trước và tin nhắn.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="docs/screenshots/macos-v10.4.1-trending.webp" alt="Bảng thịnh hành và Phim mới" width="100%"><br>
      <sub><strong>Thịnh hành và Phim mới</strong><br>Xem bảng tổng hợp, phim mới, người đóng, truyện tranh và AI; đổi nguồn, đổi đường danh mục và chọn ngẫu nhiên.</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="docs/screenshots/macos-v10.4.1-settings.webp" alt="Cài đặt và cập nhật trong ứng dụng" width="100%"><br>
      <sub><strong>Cài đặt phát và cập nhật</strong><br>Tải trước 2 tập, chuyển mã trước ở chế độ nền, chế độ tắt đèn, phím tắt cho chuột bấm xuyên qua, cập nhật từ máy chủ CDN hoặc GitHub.</sub>
    </td>
  </tr>
</table>

---

<a id="shortcuts"></a>

## Bắt đầu nhanh và phím tắt

1. Mở **Cài đặt ứng dụng** và chọn thư mục tải.
2. Duyệt **Khám phá**, **Thịnh hành** hoặc **Lướt phim**, hoặc tìm theo tên, liên kết chia sẻ hay ID phim.
3. Xem ngay (có thể bật phát gộp nhiều tập để xem liền mạch), hoặc thêm vào hàng đợi để tải hàng loạt rồi ghép cả phim thành MP4.
4. Gặp lỗi khi phát? Mở **Chẩn đoán phát**, chạy **Chẩn đoán nhanh** hoặc **AI tự kiểm tra và sửa**.

| Phím | Tác dụng |
|---|---|
| `Space` (bấm) | Phát / tạm dừng |
| `Space` (giữ) | Tạm xem nhanh `2x`, ẩn các nút trong lúc giữ |
| `←` / `→` | Lùi / tiến 5 giây |
| `↑` / `↓` | Tập trước / tập sau (hoặc đổi phim trong Lướt phim) |
| `A` | Bật/tắt tự phát tập tiếp theo |
| `S` / `D` | Giảm / tăng tốc độ phát (chỉnh được mức tăng, mặc định `0.25x`, từ `0.25x` đến `4x`) |
| `F` | Bật/tắt toàn màn hình |
| `Esc` | Thoát chế độ phim dọc lấp đầy cửa sổ, hoặc đóng menu/hộp thoại |
| `Cmd/Ctrl + Shift + T` | Bật/tắt cho chuột bấm xuyên qua cửa sổ, dùng được trên toàn hệ thống (đổi được trong cài đặt) |

Các phím tắt khi phát đều đổi được trong **Cài đặt ứng dụng → Phím tắt khi phát**.

---

<a id="nas"></a>

## Bản web cho NAS / Docker

> [!NOTE]
> Bản phát hành **không** kèm Docker image (chỉ có gói cho 4 nền tảng máy tính). Bạn có thể tự tạo và chạy phần web trong `server/` từ mã nguồn bằng [`Dockerfile`](Dockerfile) và [`compose.yaml`](compose.yaml).

Hỗ trợ đăng nhập bằng tên và mật khẩu (**cookie phiên `HttpOnly; SameSite=Strict` trong 7 ngày**), bằng `HONGGUO_TOKEN`, hoặc cả hai:

```sh
# 1. Tạo image từ mã nguồn
docker build -t hongguo-drama:local .

# 2. Đặt thông tin đăng nhập (mật khẩu từ 8 ký tự, hoặc token 32–256 ký tự)
export HONGGUO_USER="your-username"
export HONGGUO_PASSWORD="your-strong-password"
export HONGGUO_DOWNLOADS="/path/to/your/nas/downloads"

# 3. Khởi động (sửa tên image trong compose.yaml nếu dùng bản tự tạo)
docker compose up -d
```

---

<a id="faq"></a>

## Câu hỏi thường gặp

- **Phim bị kẹt, có tiếng nhưng màn hình đen, hoặc báo lỗi nguồn?**
  Mở **Chẩn đoán phát** ở thanh bên: chạy **Chẩn đoán nhanh**, thử đổi bộ giải mã phần mềm (`WebCodecs` / `WASM`), sửa proxy `127.0.0.1` bị lỗi, đổi định danh thiết bị ẩn danh, hoặc chạy **AI tự kiểm tra và sửa**.
- **Vì sao một số tập bị khóa hoặc không xem được?**
  Quyền xem và độ phân giải do nền tảng gốc quyết định. Ứng dụng không vượt tường phí, DRM hay khóa tập trả phí.
- **Cài đặt, cơ sở dữ liệu SQLite và lịch sử được lưu ở đâu?**
  - **macOS:** `~/Library/Application Support/hongguo-downloader/`
  - **Windows, bản cài đặt:** `%APPDATA%\hongguo-downloader\`
  - **Windows, bản không cần cài:** thư mục `data\` cạnh file chạy (giữ nguyên `data\` khi tự nâng cấp; bản ZIP giải nén là chạy cũng tự cập nhật được trong ứng dụng)
  - **Linux:** `~/.config/hongguo-downloader/`
- **Đổi ngôn ngữ giao diện thế nào?**
  Ứng dụng tự theo ngôn ngữ hệ thống (tiếng Việt, tiếng Anh, tiếng Trung giản thể và phồn thể). Bạn có thể đổi bất cứ lúc nào trong **Cài đặt ứng dụng → Ngôn ngữ giao diện**; menu ở khay hệ thống đổi theo ngay.
- **Vì sao vẫn còn chữ Trung khi đã chọn tiếng Việt?**
  Tên phim, giới thiệu, bình luận và thông báo của tác giả được giữ nguyên từ nguồn. Nếu thấy nút hoặc thông báo lỗi chưa dịch, hãy báo ở mục Issue.
- **Báo lỗi thế nào?**
  Mở một [Issue](https://github.com/jackotom/hongguo-drama/issues), ghi rõ phiên bản ứng dụng, hệ điều hành và loại máy, nguồn phim, các bước gây lỗi và nội dung lỗi (nhớ xóa cookie, token, đường dẫn cá nhân và thông tin proxy).

---

<a id="build"></a>

## Chạy từ mã nguồn

Ứng dụng dùng **Electron + React + Node.js** (cần **Node.js 22.12 trở lên**).

```sh
git clone https://github.com/jackotom/hongguo-drama.git
cd hongguo-drama
npm ci
npm run dev
```

Cách đóng gói cho từng nền tảng, ghi chú mã nguồn FFmpeg 9.0.2 / x264 theo GPLv3 và quy trình phát hành: xem [docs/RELEASING.md](docs/RELEASING.md) và tài liệu tiếng Trung đầy đủ trong [README_ZH.md](README_ZH.md).

---

## Miễn trừ trách nhiệm

Đây là ứng dụng máy tính không chính thức, do một cá nhân phát triển độc lập để học tập, nghiên cứu và trao đổi kỹ thuật. Dự án không liên kết, không được tài trợ, bảo trợ hay ủy quyền chính thức bởi Hồng Quả hoặc bất kỳ nền tảng nào khác. Tên và nhãn hiệu của bên thứ ba chỉ được nhắc đến để mô tả khả năng tương thích.

- **Giao diện lập trình và nội dung của bên thứ ba:** Nội dung được lấy từ giao diện do các nền tảng tương ứng kiểm soát. Bản quyền video, hình ảnh và văn bản thuộc về chủ sở hữu. Giấy phép GPL-3.0 chỉ áp dụng cho mã nguồn của dự án, không cấp quyền nào đối với nội dung, dịch vụ hay tài khoản của bên thứ ba.
- **Giới hạn sử dụng:** Người dùng phải tuân thủ pháp luật, điều khoản của nền tảng và yêu cầu của chủ sở hữu bản quyền. Không dùng ứng dụng để vượt tường phí, kiểm soát truy cập hay DRM, để phát tán trái phép, thu thập hàng loạt bằng tài khoản thành viên cá nhân, hoặc cho mục đích thương mại.
- **Rủi ro dịch vụ và tài khoản:** Giao diện của bên thứ ba có thể thay đổi, giới hạn hoặc ngừng hoạt động bất cứ lúc nào. Dự án không cam kết luôn dùng được hay được duy trì liên tục; người dùng tự chịu rủi ro tài khoản khi đăng nhập vào trang của bên thứ ba.
- **Giới hạn trách nhiệm:** Phần mềm được cung cấp "nguyên trạng", không kèm bất kỳ bảo đảm nào, trong phạm vi pháp luật cho phép.
- **Phản hồi từ chủ sở hữu bản quyền:** Nếu bạn là chủ sở hữu và cho rằng dự án xâm phạm quyền của mình, hãy mở một [Issue](https://github.com/jackotom/hongguo-drama/issues) kèm thông tin và bằng chứng sở hữu. Không đăng công khai thông tin đăng nhập hay dữ liệu cá nhân nhạy cảm.

Bản tiếng Việt này là bản dịch để tham khảo. Nếu có khác biệt, hãy theo bản [tiếng Anh](README.md) hoặc [tiếng Trung](README_ZH.md).

---

## Ghi nhận đóng góp và giấy phép

Phát hành theo giấy phép **[GPL-3.0](LICENSE)**.

Một số đóng góp gần đây (danh sách đầy đủ ở **[CONTRIBUTORS.md](CONTRIBUTORS.md)**):
- **[@aslanphan](https://github.com/aslanphan)** (PR #301 — giao diện tiếng Việt)
- **[@Wong-Harry](https://github.com/Wong-Harry)** (PR #299 — đăng nhập bằng tên và mật khẩu cho bản web/API trên NAS, cookie HttpOnly 7 ngày)
- **[@xixu-me](https://github.com/xixu-me)** (PR #293 — chỉnh `CFBundleVersion` trên macOS cho Homebrew Cask)
- **[@Tsing-duan](https://github.com/Tsing-duan)** (PR #288, #289, #259 — phát gộp nhiều tập liền mạch và dùng lại bộ nhớ đệm H.264 trên đĩa)
- **[@whieeeeee](https://github.com/whieeeeee)** (PR #272–#274, #276–#279 — giữ Space để xem nhanh 2x, cải thiện trình phát và sửa nhấp nháy HDR)
- **[@tenyi](https://github.com/tenyi)** (PR #225, #258 — tiếng Trung phồn thể và dịch menu khay) · **[@whuib](https://github.com/whuib)** (PR #250 — biểu tượng cảm xúc PNG chính thức trong bình luận chạy) · **[@ekkooo233](https://github.com/ekkooo233)** (PR #244 — đồng bộ tiến độ xem) · **[@yueguang2](https://github.com/yueguang2)** (PR #234) · **[@GreenLv](https://github.com/GreenLv)** (PR #226) · **[@xiaowangbb](https://github.com/xiaowangbb)** (PR #194) · **[@hoangnecon](https://github.com/hoangnecon)** (PR #189, #190)

Xem [PRIVACY.md](PRIVACY.md) để biết Chính sách quyền riêng tư, và [NOTICE](NOTICE) cùng [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) để biết các dự án gốc và giấy phép của bên thứ ba.

# Quản lý Locket trong bot Zalo (module management)

> **Cập nhật 17/12/2026 — bot chỉ để mua Gold.** Cá nhân hóa (ghi chú,
> khung, Widget, Reaction, Streak, ngày Gold, đĩa nhạc, ứng dụng đi kèm)
> làm trên website, không còn trong bot: các nhóm đó nằm dormant trong
> code, không vào được từ menu/từ khóa/startAt. Bot giữ: dùng thử, mua
> gói, đơn hàng/thông tin, link DNS + mã truy cập web (gửi sau kích hoạt,
> xem lại bằng `dns` / `mã truy cập`), khóa AI, hướng dẫn, hỗ trợ.
> Luồng tin nhắn trước khi rút gọn: `~/workspace/your_files/luong-tin-nhan-bot-hien-tai.md`.

Xây local với mock, 16/12/2026. Không push, không gọi API live/Supabase,
không đăng nhập Zalo, không gửi tin thật. Nguồn sự thật: `docs/SURVEY.md`
(bảng ánh xạ §3), contract verified 29 operation (2026-12-03), connector
Caidat, `api-reference.json` (hướng dẫn Gold).

## Luồng hội thoại (thiết kế lại 16/12/2026)

- Trang chính: khách cũ thấy mọi username kèm gói/hạn/số ngày còn lại
  (overview, lỗi thì vẫn hiện danh sách), username đang chọn được đánh dấu
  và nhớ qua các phiên; khách mới thấy lời chào ngắn + 6 mục cố định.
- Điều hướng dạy khách nhất quán: gửi `start` để khởi động bot, gửi `menu`
  để quay lại menu chính (0/quay lại/hủy vẫn chạy nhưng không dạy nữa).
  Nhập sai hiện lại màn hiện tại kèm gợi ý start/menu, không ngõ cụt.
- Từ khóa tắt từ trang chính và mọi màn danh sách quản lý: `ghi chú`,
  `khung`, `widget`, `reaction`, `streak`, `dns`, `ai`, `mã truy cập`,
  `đĩa nhạc`, `giá`, `đơn hàng`, `hướng dẫn`, `hỗ trợ <vấn đề>` (một tin).
- Mua gói trả phí: username đang chọn đi thẳng màn liên hệ admin; chưa có
  username thì nhập thẳng hoặc gõ `chưa`. Kích hoạt: một username đã liên
  kết đi thẳng màn xác nhận.
- Menu quản lý nhóm 3 phần: CÀI ĐẶT GOLD (hướng dẫn/DNS/AI), CÁ NHÂN HÓA
  (ghi chú/khung/widget/reaction/streak/ngày Gold/đĩa nhạc/ứng dụng),
  TÀI KHOẢN (thông tin/mã truy cập/tính năng khác).
- Test hành trình: `tests/journeys.test.mjs` đếm số tin từng luồng.

## File

| File | Nội dung |
|---|---|
| `service/src/management/handler.mjs` | Máy trạng thái hội thoại xác định (không AI quyết định gọi API), tiếng Việt có dấu |
| `service/src/management/backend-client.mjs` | Interface `BackendClient` quản lý + `MockManagementBackend` đúng hình contract, có lỗi quota/body quá nặng/ảnh sai/mơ hồ |
| `service/src/management/validate.mjs` | Kiểm tra ghi chú/ngày/preferences/PNG khung/URL đính kèm (chống SSRF) |
| `service/src/management/guide.mjs` | Hướng dẫn Gold nguyên văn từ `api-reference.json`; Android = thiếu, không bịa |
| `service/src/management/index.mjs` | Export gộp |
| `service/test/management.test.mjs` | 36 test `node:test` với mock |

Module nằm ở `service/src/management/` + `service/test/`; `npm test` ở gốc
chạy cả test core + management + HTTP/adapter/wiring.

## Điểm nối với core (đã nối 16/12/2026)

1. Menu chính mục "3. Quản lý Locket của tôi" → đã liên kết thì
   `await mgmt.start(zaloUserId)`; chưa liên kết thì luồng liên kết bằng mã
   truy cập của core. Nhiều username: màn tổng quan hiện từng username kèm
   gói, hạn Gold + số ngày còn lại (backend `overview`, lỗi từng tài khoản
   thì dòng đó báo chưa tải được, không chặn cả màn), kèm mua/kích hoạt cho
   username khác (callback `onActivateAnother` → core `startActivation`) và
   liên kết thêm. Một username: màn chọn hiện dòng gói/hạn/số ngày còn lại
   và hành động nhanh Cài Gold (DNS), Cài khóa AI (mở thẳng nhóm AI), Xem
   lại mã truy cập, Đổi username (khi >1), mua/kích hoạt username khác,
   liên kết thêm/hủy liên kết qua callback về core. Sau kích hoạt dùng thử,
   core deep-link `mgmt.startAt(zaloUserId, username, 'ai'|'access-code')`
   (kiểm tra username đã liên kết trước, nhóm tự guard quyền backend).
2. Mỗi sự kiện tin riêng → `const r = await mgmt.handle(event)` trước khi
   vào engine; `r === null` nghĩa là không thuộc bước quản lý, core xử lý
   tiếp (kể cả "menu"); mảng chuỗi là các tin gửi theo thứ tự.
3. `linksFor(zaloUserId)` lấy từ store `links` của core.
4. Config dùng chung: `customerSiteUrl`, `sessionTtlMs`,
   `personalizationGroups` (khóa mở rộng: `account, notes, frames, widget,
   reaction, streak, goldDate, ai, dns, music, bonus, guide, unsupported`;
   chỉ `false` tường minh mới tắt — core hiện chỉ khai 5 khóa cũ),
   `managementGuide` (gán `DEFAULT_MANAGEMENT_GUIDE`), `attachmentHosts`
   (danh sách host file Zalo được phép tải).
5. Adapter đã surfacing `event.attachment = {url, fileName?, size?}` và
   `downloader({url, maxBytes})` (`service/adapter/downloader.mjs`) tải
   https có trần dung lượng, không redirect tới host ngoài allowlist, chặn
   IP riêng/DNS rebinding. Module kiểm tra SSRF trước khi gọi downloader.
6. Backend thật: `HttpManagementBackend` trong `backend-client.mjs` gọi
   `POST {BOT_BACKEND_URL}/api/bot/management {method, params}` cho các method trong allowlist customer; `checkPermission`/`getAccount` đi action riêng `check-permission`/`account` theo hợp
   đồng ký HMAC (`docs/INTEGRATION.md`); điện thoại không giữ master key.
   Backend quyết quyền + hết hạn, gọi provider, dịch lỗi sang tiếng Việt,
   không trả mã lỗi thô/bí mật. Hai action web khách riêng:
   `POST /api/bot/overview {zaloUserId}` →
   `{accounts:[{username,plan,active,expiresAt,accessExpiresAt}]}` và
   `POST /api/bot/access-code {zaloUserId,username}` →
   `{accessCode, unavailable?}` (mock cùng hình; mã chỉ hiện một lần cho
   chủ đã xác minh sau xác nhận mới, không vào log/phiên/store).
7. Phiên quản lý giữ trong bộ nhớ tiến trình (không ghi store) để byte ảnh
   tải lên không bị lưu bền; hết hạn theo `sessionTtlMs`, hủy/xong là xóa.
8. Báo cáo hội thoại: adapter lấy `displayName` từ `data.dName` khi có;
   `service/index.mjs` gửi sự kiện `conversation`
   `{zaloUserId, displayName, managedUsername, step}` qua hàng đợi admin
   (`poller.postEvent`), throttle chỉ khi bước/username/tên thay đổi
   (đường sự kiện hiện tại không tự dedupe), không bao giờ kèm nội dung tin.
9. Mua gói trả phí (core): chọn gói xong khách chọn username (đã liên kết /
   nhập username khác / chưa quyết định) rồi mới hiện mẫu tin liên hệ admin
   nêu đúng username; vẫn không tạo đơn/thu tiền trong bot.

## Bảng ánh xạ tính năng → trạng thái

| Tính năng | Operation | Trạng thái trong bot |
|---|---|---|
| Tổng quan nhiều username (gói, hạn Gold, số ngày còn lại từng tài khoản) + mua/kích hoạt username khác + liên kết thêm; màn chọn 1 username có dòng gói/hạn và hành động nhanh DNS/AI/mã truy cập/đổi username | `overview` | Đã tích hợp; lỗi từng tài khoản degrade riêng, không chặn màn |
| Chọn username đã liên kết → website / trong bot / hướng dẫn Gold | — | Đã tích hợp; luôn hiện username đang quản lý |
| Xem lại mã truy cập | `access-code` | Đã tích hợp; xác nhận mới trước khi lấy mã, hiện một lần cho chủ đã xác minh trong chat riêng kèm cảnh báo giữ riêng + xóa tin chứa mã, không vào log/phiên (gửi lại lựa chọn sai không hiện lại mã); backend chưa cấp lại được thì nói rõ + đường hỗ trợ/admin |
| Thông tin tài khoản (gói, trạng thái, kích hoạt/hạn Gold giờ VN, số ngày Gold còn lại, hạn web, đếm ghi chú/khung, quyền) + menu hành động nhanh sau thông tin (DNS, AI, mã truy cập, hướng dẫn, đổi username; 0 = về menu nhóm như các màn khác) | `account.get` | Đã tích hợp |
| Ghi chú: xem/thêm/sửa/xóa (xác nhận)/ghim/bỏ ghim; tối đa 20, 46 ký tự (đếm UTF-16 thận trọng, báo rõ emoji/dấu có thể tính hơn 1) | `notes.*`, `pinned.*` | Đã tích hợp, gồm đổi màu nền 23 theme contract + ngẫu nhiên (ghi chú và ghim), hiệu ứng tuyết `notes.effect`/`pinned.effect`, xóa tất cả `notes.clear` (xác nhận, giữ ghim), đều đọc lại xác nhận |
| Khung Photobooth: xem/thêm/đổi tên/xóa (xác nhận)/xóa tất cả `frames.clear` (xác nhận số lượng, đọc lại trống)/ảnh xem trước riêng | `frames.*` | Đã tích hợp. Chỉ JSON base64; kiểm tra PNG đúng 1080×1080, alpha thật (palette bị từ chối), body ~8,5 KB; sai là báo đúng chỗ cần sửa, không tự thu nhỏ/mangle. Hạn mức thật từ contract presets qua backend `quota` (10/loại, tổng 40 theo contract hiện tại): bot hiện đã dùng/còn lại theo loại; thiếu quota thì nói rõ hạn mức do hệ thống quy định. Mâu thuẫn tài liệu 16 vs 40 vẫn chưa chốt với provider |
| Widget: mode/theme/sinh nhật/ngày yêu/sự kiện riêng/Tết/kiểu đếm; đặt lại tất cả (xác nhận, cảnh báo xóa cả Reaction/Streak) | `preferences.get/save/reset` | Đã tích hợp; đọc hiện tại trước, chỉ gửi trường được chọn, đọc lại xác nhận |
| Reaction preset | `preferences.save {reaction_preset}` | Đã tích hợp preset có tên + emoji tùy chỉnh 4–6 (kiểm tra grapheme như web) ngay trong bot |
| Streak | `preferences.save {streak_style}` | Chỉ kiểu hiển thị; nói rõ không đọc/ghi được số ngày streak |
| Ngày tham gia Gold: xem/đổi/xóa, mẫu ngày/tháng/năm, năm 1970–2100 | `gold.get/save/reset` | Đã tích hợp; phân biệt với hạn gói |
| AI: trạng thái, gắn/đổi khóa trong bot, kiểm tra khóa, xóa khóa (xác nhận) | `ai.get`, `ai.save`, `ai.test`, `ai.delete` | Đã tích hợp (chủ duyệt mở 16/12/2026). Trước khi gửi khóa bot cảnh báo khóa nằm trong lịch sử chat Zalo, chỉ gửi trong chat riêng, xóa tin chứa khóa sau khi gắn; kiểm tra định dạng account_id 32 hex + token hoặc raw trước khi gọi backend; màn xác nhận che khóa (tối đa 4 ký tự cuối account_id, không hiện token); khóa chỉ giữ trong phiên bộ nhớ tới khi xác nhận/hủy/hết hạn, không ghi log/store/audit/thông báo, không hiển thị lại; đọc lại trạng thái sau khi gắn; kiểm tra khóa chỉ báo đạt/chưa đạt. Không báo lượt dùng cá nhân (chỉ hạn mức chung theo khóa) |
| DNS: xem link, đổi link (xác nhận) | `dns.get`, `dns.rotate` | Đã tích hợp; chỉ chủ đã xác minh trong chat riêng, không ghi log link; cảnh báo thật lòng rotate chưa xác minh vô hiệu hồ sơ đã cài. Xóa/thu hồi hẳn: nhà cung cấp không có, giải thích rõ |
| Đĩa nhạc: hiệu ứng/chế độ âm thanh/bản nhạc có sẵn | Ngoài contract (Tier C, chỉ có code) | Chỉnh cài đặt + đọc lại xác nhận; tải ảnh đĩa (JPG/PNG/WEBP/GIF) và âm thanh (MP3/M4A/AAC/OGG/WAV) qua đính kèm chat, trần 4 MB như web, kiểm tra magic bytes + xác nhận trước khi gửi; xóa ảnh/âm thanh đang dùng có xác nhận. Ghi rõ giới hạn provider (tài liệu phụ ghi 8 MB) và hiển thị trong Locket chưa xác minh — chỉ báo hệ thống đã nhận, từ chối thì báo đúng, mơ hồ là Cần kiểm tra |
| Ứng dụng tặng kèm (YouTube/Spotify/SoundCloud/Wink/Duolingo) | Ngoài contract (Tier C) | Xem/bật/tắt (xác nhận) + đọc lại, ghi rõ chưa xác minh; trạng thái không rõ hiện "Chưa có số liệu" |
| Hướng dẫn cài Gold iPhone/iPad + xử lý sự cố + AI HD | `api-reference.json` guides | Nguyên văn qua config. Android: **thiếu nội dung đã duyệt** — bot nói rõ và chuyển hỗ trợ, không bịa bước/DNS/link |
| Người đã xem Locket | — | Không hỗ trợ: danh sách người xem không được hệ thống cung cấp qua API, bot nói rõ không xem được ai đã xem (mục Tính năng khác và hỗ trợ) |
| Ví/nạp tiền/gói đại lý, `/fun/*`, API admin | — | Không đưa vào menu khách |

## Quy tắc đã ép trong code

- Kiểm tra quyền + hết hạn qua backend trước **mọi** thao tác; hết hạn vẫn
  xem được thông tin/lịch sử, ghi bị chặn kèm giải thích.
- Đọc tươi trước khi sửa; chỉ gửi đúng trường khách chọn (test khẳng định
  payload); web/bot đồng bộ qua cùng backend.
- Xác nhận cho xóa/đặt lại/đổi DNS/xóa khóa AI/bật-tắt ứng dụng tặng kèm.
- Chỉ báo "đã lưu" sau khi backend xác nhận (+ đọc lại với
  preferences/nhạc/ứng dụng/ngày Gold); timeout/mơ hồ → "Cần kiểm tra",
  không tự gửi lại.
- Không bí mật trong log/phản hồi kỹ thuật; link DNS không vào log; mã truy
  cập chỉ hiện một lần sau xác nhận mới, không vào log/phiên/store; khóa AI
  chỉ hỏi qua chat sau cảnh báo + xác nhận che khóa (chủ duyệt 16/12/2026),
  không ghi log/store/audit, không hiển thị lại; lỗi provider không lộ mã thô.
- File tải lên: chỉ URL đính kèm từ adapter, https + allowlist host + chặn
  IP riêng, trần 8 MB khi tải, kiểm tra magic bytes, không thực thi, byte
  chỉ giữ trong phiên bộ nhớ rồi xóa; không tải URL khách tự gõ.

## Kiểm thử

`npm test` — gồm 36 test management (mock):
luồng vào/tổng quan nhiều username (gói/hạn/số ngày, degrade từng tài
khoản, mua-kích hoạt/liên kết thêm/đổi username), màn chọn hành động nhanh
DNS/AI/mã truy cập một lần sau xác nhận + chưa cấp lại được + chặn username
của khách khác, deep-link sau kích hoạt, thông tin tài khoản + menu hành
động nhanh, tắt nhóm theo config, ghi chú
CRUD/ghim/giới hạn 20 + 46/xác nhận xóa, khung kiểm tra 1080/alpha/palette/
quá nặng + luồng tải/xem trước/đổi tên/xóa + SSRF + quota đầy, Widget/
Reaction/Streak chỉ-gửi-trường-được-chọn + đọc lại, ngày hợp lệ/không hợp
lệ, AI không số cá nhân + xóa có xác nhận, ngày Gold, DNS + cảnh báo rotate
+ không log link, đĩa nhạc/ứng dụng tặng kèm Tier C + phần không hỗ trợ,
hướng dẫn iPhone nguyên văn + Android thiếu, chặn username của khách khác,
gói hết hạn, ghi mơ hồ "Cần kiểm tra" không gửi lại, không báo lưu khi lỗi,
không bí mật trong log, bỏ qua tin nhóm, phiên hết hạn chặn xác nhận cũ.
Toàn bộ bộ test (core + management + HTTP + adapter + wiring) đậu bằng
`npm test`.

## NOT TESTED / blocker

- Adapter `zca-js` 2.4.0 đã nối code nhưng chưa đăng nhập/gửi tin thật;
  host file đính kèm thật + giới hạn file Zalo chưa kiểm chứng trên máy.
- `HttpManagementBackend` đã cài theo hợp đồng; backend phía web khách xây
  song song, chưa đối chiếu live.
- Chưa xác minh: hạn mức khung 16 vs 40, body 8,5 KB hiện tại, đơn vị đếm
  46 ký tự, rotate DNS có vô hiệu hồ sơ đã cài, biểu diễn hạn vĩnh viễn,
  schema `ai.test`, đĩa nhạc/ứng dụng tặng kèm với provider thật.
- Hướng dẫn Android vẫn thiếu nội dung đã duyệt.
- Ảnh khách gửi qua Zalo thường không đạt 1080×1080/alpha/dung lượng —
  bot báo đúng chỗ sửa; có cho phép bước chuyển đổi ảnh phía server hay
  không cần chủ web duyệt (hiện không tự sửa ảnh).
- Chưa kiểm trên điện thoại/Termux thật, chưa kiểm cảm giác hội thoại dài.

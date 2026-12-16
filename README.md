# Locket Studio — Bot Zalo cá nhân

Bot Zalo cho Locket Studio: khách kích hoạt dùng thử 24 giờ, xem bảng giá/mua
Gold qua admin, quản lý Locket ngay trong bot (ghi chú, khung Photobooth,
Widget/Reaction/Streak, AI, DNS, đĩa nhạc…), xem đơn, hướng dẫn cài Gold,
liên hệ hỗ trợ — chỉ trong chat riêng Zalo.

Host đã chốt: **Termux trên điện thoại của chủ web**, bot chỉ kết nối **ra
ngoài** (poll hàng đợi lệnh/thông báo của admin Worker + heartbeat, gọi
backend web khách bằng token phạm vi hẹp), không mở cổng vào. Điện thoại
không giữ master key provider hay service role Supabase.

Repo: `junex0x/zbot` (riêng tư). Trên Termux thư mục là `~/zbot`.

## Chạy nhanh trên Termux

```bash
pkg update && pkg install nodejs git gh -y
node -v                     # cần >= 20
cd ~
gh repo clone junex0x/zbot
cd ~/zbot
npm install                 # cài zca-js 2.4.0 (ghim đúng version)
cp .env.example .env        # sửa .env trên điện thoại, không commit
npm test                    # 110 test mock, không cần mạng/Zalo thật
termux-wake-lock
npm start
```

Chi tiết vận hành, tắt tối ưu pin, tự chạy lại sau khởi động, đăng nhập QR:
`docs/TERMUX.md`. Thiếu env backend/admin thì bot chạy **mock** (không đăng
nhập Zalo, không gửi tin thật) — an toàn để thử local. Riêng
`BOT_MODE=zca` thiếu env backend/admin/token thì bot **dừng ngay** để
không trả lời khách thật bằng dữ liệu mock.

## Biến môi trường (chỉ tên, giá trị thật ở `.env` trên điện thoại)

| Biến | Ý nghĩa |
|---|---|
| `BOT_MODE` | `mock` (mặc định) hoặc `zca` (adapter Zalo thật) |
| `ZALO_BOT_TOKEN` | Token phạm vi hẹp của bot (ký request backend + Bearer hàng đợi admin) |
| `BOT_BACKEND_URL` | Gốc API bot phía web khách, vd `https://hinalkg12.vercel.app` |
| `BOT_ADMIN_URL` | Gốc admin Worker (hàng đợi lệnh/QR/heartbeat) |
| `BOT_DATA_DIR` / `ZALO_SESSION_DIR` | Thư mục trạng thái / phiên Zalo trên điện thoại (ngoài Git) |
| `CUSTOMER_SITE_URL`, `ADMIN_CONTACT_URL`, `NOTIFICATION_RECIPIENT_ID`, `ATTACHMENT_HOSTS`, `SESSION_TTL_MS` | Ghi đè cấu hình khởi đầu; cấu hình chính đồng bộ từ admin qua `config_sync` |
| `POLL_INTERVAL_MS`, `HEARTBEAT_INTERVAL_MS` | Nhịp poll/heartbeat |

Hợp đồng HTTP đầy đủ: `docs/INTEGRATION.md`. Lệnh admin + endpoint hàng đợi:
`docs/ADMIN.md`. Module quản lý: `docs/MANAGEMENT.md`.

## Cấu trúc

- `service/conversation/` — máy trạng thái hội thoại xác định (không AI quyết định cấp gói); sự kiện vào module quản lý trước, `null` rơi về core (kể cả `menu`)
- `service/src/management/` — quản lý Locket trong bot theo contract đã xác minh
- `service/adapter/` — `MockAdapter`, `ZcaJsAdapter` (`zca.mjs`), downloader đính kèm chống SSRF, `imageMetadataGetter` thuần JS (không `sharp`)
- `service/business/` — backend Locket: `MockBackend` + `HttpBackendClient` (hợp đồng ký HMAC)
- `service/polling/` — poll lệnh admin/sự kiện, heartbeat; `HttpQueueClient` tới admin Worker
- `service/http/` — client ký request dùng chung + hình dạng intake sự kiện phía server
- `service/config/`, `service/store/`, `service/orders/`, `service/notifications/`
- `tests/` + `service/test/` — test mock (`npm test` chạy cả hai)
- `docs/` — khảo sát, tích hợp, Termux, admin, quản lý, vận hành

## zca-js

Package canonical `zca-js` **2.4.0**, giấy phép **MIT**
(github.com/RFS-ADRENO/zca-js), ghim đúng version trong `package.json`,
Node >= 18 (bot cần >= 20). Đây là thư viện **không chính thức** mô phỏng
Zalo Web: có rủi ro khóa tài khoản, chỉ một web listener cho mỗi tài khoản,
giao thức có thể gãy không báo trước. Dùng **tài khoản Zalo phụ riêng** cho
bot, không dùng số chính, không mở Zalo Web bằng tài khoản bot khi bot đang
chạy. Phiên đăng nhập (`cookie/imei/userAgent`) lưu ở `session/` trên điện
thoại, quyền file `0600`, ngoài Git, không gửi qua chat/log.

## Nguyên tắc an toàn đã cài

- Chỉ gói 24 giờ kích hoạt trong bot; gói trả phí (mặc định hiển thị
  30.000đ/60.000đ, admin chỉnh được, độc lập giá web) chỉ gửi liên hệ admin
  (mặc định https://zalo.me/0783993549, chỉnh được) + mẫu tin sao chép,
  không tạo đơn/không thu tiền/không ví, không nhận ảnh chụp làm bằng chứng.
- Xác nhận rõ ràng trước kích hoạt; idempotency key ghi trước khi gọi
  backend; timeout/mơ hồ → kiểm tra trạng thái rồi "Cần kiểm tra", không
  tự gửi lại lệnh cấp gói, không cấp trùng khi lặp tin/restart/mất mạng.
- Liên kết Zalo ↔ username chỉ sau khi xác minh (đơn thành công hoặc mã
  truy cập đúng, có giới hạn lần sai); nhập username không phải bằng chứng.
  Không duyệt đơn qua chat ("duyệt" không có tác dụng).
- Hướng dẫn cài Gold chỉ từ cấu hình đã duyệt; Android chưa có nội dung thì
  bot nói rõ, không bịa bước/DNS/link.
- QR đăng nhập chỉ qua kênh admin đã xác thực, hết hạn ngắn, không ghi log;
  lệnh admin `logout` xóa phiên, `pause_customer`/`resume_customer` tạm
  dừng bot với từng khách; lệnh lạ bị bỏ qua an toàn.
- File khách gửi: chỉ URL đính kèm từ adapter, https + allowlist host +
  chặn IP riêng/SSRF + trần dung lượng, không thực thi, byte chỉ giữ trong
  bộ nhớ phiên.
- Thông báo cho chủ qua hàng đợi, lỗi gửi không ảnh hưởng đơn; người nhận
  thông báo độc lập với link liên hệ khách.

## Kiểm thử / NOT TESTED

`npm test` — test mock (core + management + HTTP contract + adapter fake).
`npm run check` — `node --check` mọi file `.mjs` trong `service/` + `tests/`.

Chưa kiểm chứng: đăng nhập/QR/tin nhắn Zalo thật, backend/admin live,
điện thoại Termux thật. Bot chỉ hoạt động khi điện thoại bật, Termux còn
sống và có mạng — không bảo đảm online 24/7.

# Điểm nối backend/admin — hợp đồng cuối (16/12/2026)

Bot service (`service/`) đã nối đủ phía điện thoại: core + module quản lý +
HTTP clients + adapter `zca-js`. Backend phía web khách xây song song theo
hợp đồng dưới đây; chưa gọi live, chưa đăng nhập Zalo thật.

## Env phía điện thoại

| Biến | Vai trò |
|---|---|
| `BOT_MODE` | `mock` (mặc định) / `zca` (adapter thật) |
| `ZALO_BOT_TOKEN` | Token phạm vi hẹp: ký request backend + Bearer hàng đợi admin. Chỉ ở điện thoại, không ghi log |
| `BOT_BACKEND_URL` | Gốc API bot phía web khách |
| `BOT_ADMIN_URL` | Gốc admin Worker (hàng đợi) |
| `BOT_DATA_DIR`, `ZALO_SESSION_DIR` | Trạng thái/phiên trên điện thoại, ngoài Git |
| `CUSTOMER_SITE_URL`, `ADMIN_CONTACT_URL`, `NOTIFICATION_RECIPIENT_ID`, `ATTACHMENT_HOSTS`, `SESSION_TTL_MS` | Ghi đè cấu hình khởi đầu (cấu hình chính qua `config_sync`) |
| `POLL_INTERVAL_MS`, `HEARTBEAT_INTERVAL_MS` | Nhịp poll/heartbeat |

Thiếu `BOT_BACKEND_URL`/`BOT_ADMIN_URL`/`ZALO_BOT_TOKEN` → phần tương ứng
chạy mock (hành vi local cũ, test đậu không cần mạng).

## Hợp đồng backend web khách (đã cài `HttpBackendClient` + `HttpManagementBackend`)

```
POST {BOT_BACKEND_URL}/api/bot/{action}
Content-Type: application/json
Authorization: Bearer <ZALO_BOT_TOKEN>
x-bot-timestamp: <unix seconds>
x-bot-nonce: <random hex>
x-bot-signature: HMAC-SHA256(key = hex(sha256(token)),
                 msg = `${timestamp}.${nonce}.${rawBody}`) dạng hex
                 (vật liệu khóa là chuỗi hex thường)
Body: JSON. Response: { ok:true, data } | { ok:false, error:{ code, message } }
```

Action: `trial-offer`, `check-username`, `create-trial-order`,
`order-status`, `verify-access-code`, `check-permission`, `account`,
`access-code`, `overview`, `management` (`{method, params}` cho các thao
tác quản lý trong allowlist của customer — **không** gồm
`checkPermission`/`getAccount`, hai thao tác đó là action riêng
`check-permission`/`account`), `orders`, `support-create`
(`{zaloUserId, username?, orderCode?, message}` strict; `orderCode` chỉ
nhận dạng `LS…` của đơn web).

Quy tắc lỗi phía bot:

- Mã lỗi đã biết giữ nguyên (`FORBIDDEN`, `EXPIRED`, `QUOTA_FULL`,
  `BODY_TOO_LARGE`, `INVALID_IMAGE`, `INVALID_INPUT`, `NOT_FOUND`,
  `TIMEOUT`, `AMBIGUOUS`, `NOT_ELIGIBLE`, `NOT_INSTALLED`, `UNSUPPORTED`,
  `RATE_LIMIT` → chuẩn hóa `RATE_LIMITED`, và dạng chẩn đoán
  `UNAVAILABLE_<hậu tố>` của customer); mã lạ → `UNAVAILABLE`, thông điệp
  chứa dấu hiệu bí mật bị thay bằng câu chung. Backend phải trả thông
  điệp tiếng Việt an toàn cho khách, không trả mã lỗi thô của
  provider/bí mật. Ghi gặp envelope 5xx (trừ `NOT_INSTALLED`) →
  `AMBIGUOUS`; 429 là chắc chắn chưa ghi → `RATE_LIMITED`.
- `create-trial-order`: timeout/mất mạng/5xx/body không đọc được →
  `BackendError` mã `AMBIGUOUS`. Bot **không tự gửi lại** lệnh cấp gói;
  engine kiểm tra `order-status` theo idempotency key, không rõ thì đơn
  vào "Cần kiểm tra". Chỉ kích hoạt 24 giờ trong bot; gói trả phí chỉ
  hiển thị giá (mặc định 30.000đ/60.000đ, admin chỉnh, độc lập giá web
  20.000đ/45.000đ và độc lập người nhận thông báo) + liên hệ admin (mặc
  định https://zalo.me/0783993549, chỉnh được).
- Ghi quản lý (`management` method ghi): kết quả không rõ → `AMBIGUOUS`
  ("Cần kiểm tra", không báo đã lưu, không tự gửi lại). Đọc lỗi →
  `UNAVAILABLE`/`TIMEOUT`.
- `order-status` trả `NOT_FOUND` → bot coi như chưa có đơn (`null`).
  `verify-access-code` sai mã → `{ok:false}` (không tính là lỗi hệ thống).
  `check-permission` `FORBIDDEN` → `{allowed:false}`.
- Backend quyết quyền/hết hạn + gọi provider bằng master key phía server;
  điện thoại không giữ master key/service role. Bot đi qua cùng đường
  claim/đối chiếu trial hiện có (`shop-fulfilment`/`partner-trials`:
  claim bền trước POST không idempotent, lỗi → `review`, đọc lại account
  kiểm owned/active/hạn ≤25h mới giao), không gọi provider trực tiếp.

Client dùng chung: `service/http/bot-client.mjs` (`BotHttpClient`,
`signBotRequest`). Không retry ở tầng client.

## Hàng đợi admin Worker (đã cài `HttpQueueClient`, chi tiết `docs/ADMIN.md`)

```
POST {BOT_ADMIN_URL}/api/bot/{poll|ack|heartbeat|qr|send-result|event}
Authorization: Bearer <ZALO_BOT_TOKEN>
Response: { ok:true, data } | { ok:false, error:{ code, message } }
```

- `poll` → `data.items = [{id, type, payload}]` (at-least-once; bot dedupe
  theo `id` bền trong store, lệnh trùng chỉ ack không chạy lại).
- `ack {id}`, `heartbeat {status:{connection, version,
  queuedNotifications, lastEventAt, lastError?}}` — connection thuộc
  `active|waiting-qr|connecting|lost|needs-relogin|disconnected`.
- `qr {qrPayload, expiresAt}` — QR tạm cho admin đã đăng nhập, hạn ngắn,
  không echo/log payload.
- `send-result {notificationId, ok, error?}` — bot báo sau khi thử gửi
  thông báo sự kiện (`notification_event` kèm `notificationId`).
- `event {eventId, type, payload}` — bot báo sự kiện, chống replay bằng
  `eventId`.

Lệnh admin bot đã xử lý: `request_qr`, `config_sync`, `takeover`,
`return_to_bot`, `test_send`, `notification_event`, `logout`,
`pause_customer`, `resume_customer`. Lệnh lạ bỏ qua an toàn.

- `logout`: adapter đăng xuất Zalo + xóa phiên đã lưu, xóa phiên quản lý
  đang mở, trạng thái heartbeat `needs-relogin` cho tới khi quét QR lại.
  Liên kết/đơn/cấu hình giữ nguyên.
- `pause_customer {zaloUserId}` / `resume_customer {zaloUserId}`: tạm dừng
  bot với từng khách, lưu bền trong store (`pausedCustomers`); bot im lặng
  với khách đó cho tới khi resume.
- `config_sync {config}`: validate (chặn bí mật/mã) rồi áp cho engine +
  management + notifications cùng một object. Nhóm cá nhân hóa admin
  `photobooth/ai/music/dns` ánh xạ sang nhóm quản lý `frames/ai/music/dns`
  (các khóa mở rộng: `account, notes, frames, widget, reaction, streak,
  goldDate, ai, dns, music, bonus, guide, unsupported`; chỉ `false` tường
  minh mới tắt). `guide.iphone/android` đồng bộ sang `managementGuide`;
  hướng dẫn chỉ từ cấu hình, Android trống thì bot nói rõ chưa có, không bịa.

## Nối core ↔ management

- Menu mục 3 "Quản lý Locket của tôi": đã liên kết username →
  `management.start(zaloUserId)`; chưa liên kết → luồng liên kết bằng mã
  truy cập của core. Màn chọn của management có thêm liên kết thêm/hủy
  liên kết (callback về core).
- Mọi sự kiện tin riêng: `management.handle(event)` trước (sau kiểm tra
  trùng sự kiện/tạm dừng/takeover/bảo trì); trả `null` thì core xử lý tiếp,
  kể cả lệnh `menu`. `hỗ trợ` luôn về core.
- `linksFor(zaloUserId)` lấy từ store `links` của core. Config dùng chung:
  `customerSiteUrl`, `sessionTtlMs`, `personalizationGroups` mở rộng,
  `managementGuide` (mặc định nội dung đã duyệt, Android `null`),
  `attachmentHosts`.
- Adapter surfacing đính kèm `event.attachment = {url, fileName?, size?}`;
  `downloader({url, maxBytes})` tải https có trần dung lượng, không
  redirect tới host ngoài allowlist, chặn IP riêng/DNS rebinding (dùng lại
  kiểm tra `validate.mjs`). `npm test` chạy cả test core + management + mới.

## zca-js (đã cài, chưa đăng nhập thật)

- Package canonical `zca-js` **2.4.0**, giấy phép **MIT**, repo
  `RFS-ADRENO/zca-js` — đối chiếu npm registry + GitHub ngày 16/12/2026
  (registry: `latest=2.4.0`, `license=MIT`, repository khớp, engines
  Node >=18). Cài ghim đúng version (`npm install --save-exact
  zca-js@2.4.0`), có `package-lock.json`. Không dùng bản scoped/fork.
- `ZcaJsAdapter` (`service/adapter/zca.mjs`) sau interface adapter hiện có:
  `loginQR({qrPath, userAgent}, callback)` — callback surfacing QR
  payload/file qua kênh QR tạm của poller (kể cả QR mới khi hết hạn);
  phiên `{cookie, imei, userAgent}` lưu `session/session.json` ngoài Git,
  mode `0600`, ghi atomic; listener chỉ `ThreadType.User`, bỏ
  `isSelf`/nhóm/trùng `msgId`, trích đính kèm; `sendMessage` text +
  attachments; `imageMetadataGetter` thuần JS đọc header PNG/JPEG (không
  `sharp`); supervisor reconnect backoff mũ có trần + giới hạn lượt rồi
  `needs-relogin`; khóa listener một tiến trình; `logout` xóa phiên.
  Module nạp lười chỉ khi `BOT_MODE=zca`; test inject fake factory.
- Rủi ro: thư viện không chính thức, có thể bị khóa tài khoản; một web
  listener/tài khoản; dùng tài khoản phụ riêng (khảo sát `docs/SURVEY.md` §1).

## Đã xác minh từ code hiện có (phase2, giữ nguyên)

- Bảng Supabase `portal_accounts`, `shop_orders`, `shop_trial_claims`,
  `partner_*`, `portal_access_links`, `account_activity`; cấp trial phía
  server claim bền + `review` "Cần kiểm tra"; giá web 20.000đ/45.000đ độc
  lập giá bot; provider contract verified 29 operation cá nhân hóa.
  Migration bot còn là draft (`migrations/`), chưa chạy — cần duyệt + sao
  lưu + kiểm tra schema live trước.

## NOT TESTED

Đăng nhập/QR quét/tin nhắn Zalo thật, backend + admin Worker live, token
thật, host file đính kèm thật của Zalo (admin cần đặt `ATTACHMENT_HOSTS`
sau khi kiểm chứng trên máy), điện thoại Termux thật, migration live.

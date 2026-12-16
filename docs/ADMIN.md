# Admin "Bot Zalo" + phát sự kiện đơn web — 16/12/2026

Local/mocks only. Không push, không chạy Supabase/live, không đăng nhập Zalo,
không gửi tin thật. Host bot: Termux trên điện thoại chủ web, outbound-only;
admin không bao giờ kết nối thẳng tới điện thoại — mọi thứ qua bảng
queue/config trên Supabase, Worker admin làm trung gian.

## Cây làm việc

- Admin: `~/workspace/locket-zalo-bot/admin/` (copy từ `phase2/admin`).
  - `app/zalo-bot-management.tsx` — mục "Bot Zalo" (menu dưới: "Bot"):
    kết nối/QR/đăng xuất, công tắc, nội dung + xem trước, thông báo chủ web,
    vận hành (số liệu thật, hàng đợi, hỗ trợ/tiếp quản/tạm dừng, gỡ liên kết).
  - `app/admin-app.tsx` — thêm nav `zalo-bot` + render (3 chỗ, không đổi logic khác).
  - `lib/admin/zalo-bot.ts` — config mặc định/validate, connection view
    (offline khi heartbeat cũ > 90 giây), payload thông báo an toàn,
    handler `GET/POST /api/admin/zalo-bot` (sau auth admin hiện có +
    same-origin + rate limit của `server.ts`).
  - `lib/admin/zalo-bot-queue.ts` — endpoint phía bot `/api/bot/*`.
  - `lib/admin/server.ts` — nối `path==='zalo-bot'` (kiểm tra liên kết HEAD
    trước khi đăng cấu hình).
  - `worker/cloudflare.ts` — `/api/bot/*` đi trước cổng Cloudflare Access,
    xác thực bằng token bot phạm vi hẹp; Supabase qua kết nối đã niêm phong
    trong D1 như cron hiện có. Điện thoại không giữ service_role/master key.
  - `cloudflare-env.d.ts` — thêm `ZALO_BOT_TOKEN_SHA256` (chỉ hash SHA-256
    của token bot; token gốc chỉ nằm trên điện thoại).
  - `tests/zalo-bot.test.ts` — 16 test mới.
- Customer: `~/workspace/locket-zalo-bot/customer/` (copy từ `phase2/customer`,
  thay đổi cộng thêm tối thiểu).
  - `src/lib/server/zalo-notify.ts` — `enqueueZaloOrderEvent` (không bao giờ
    ném lỗi vào luồng đơn; dedupe `web:<order_id>:<event_type>`; payload chỉ
    trường an toàn).
  - `src/app/api/shop/route.ts` — sau `notify`/`cancel` thành công: sự kiện
    `pending` (status `customer_claimed`/`cancelled`).
  - `src/lib/server/shop-fulfilment.ts` — trial vào `review`:
    `activationFailure`; trial `completed`: `activationSuccess`.
  - `tests/zalo-notify.test.ts` + fixture `shop-api.mts` chấp nhận
    `zalo_notifications` và khẳng định payload không chứa bí mật.
  - Chưa có điểm phát `webOrder`/`verifiedPayment`: shop công khai đang đóng
    tạo đơn (`PLAN_CLOSED`) và duyệt thanh toán nằm phía admin
    (`lib/admin/shop.ts`) — khi mở lại shop, gọi cùng helper ngay sau khi
    insert `shop_orders` thành công; khi admin duyệt đơn, phát
    `verifiedPayment` từ handler duyệt. Helper đã sẵn sàng cho cả hai.
- Migration nháp: `migrations/202612160006_zalo_bot_admin.sql` (sau
  `202612160005_zalo_bot.sql` của bot core): `dedupe_key`/`attempts` cho
  command queue + loại lệnh `logout`/`pause_customer`/`resume_customer`,
  `dedupe_key`/`last_error` cho notifications, `last_error` cho status,
  `paused` cho conversations, `detail` cho audit. Chỉ nháp, chưa chạy.

## Hợp đồng JSON cho bot core

Lệnh admin → bot (bảng `zalo_command_queue`, bot nhận qua poll):
`{ id, type, payload }`, type gồm `request_qr | config_sync | takeover |
return_to_bot | test_send | notification_event | logout | pause_customer |
resume_customer`. `config_sync.payload = { config }` đúng schema
`service/config/config.mjs` cộng khóa cộng thêm core merge vô hại:
`menuLabels`, `postActivationMessage`, `guide.general`, nhóm cá nhân hóa
`photobooth/ai/music/dns` (core hiện chỉ có notes/widget/reaction/streak/
goldDate — cần core tôn trọng 4 nhóm mới). `takeover/return_to_bot/
pause_customer/resume_customer.payload = { zaloUserId, by }`.
`test_send.payload = { zaloUserId }` (ID chủ web đã cấu hình).
`notification_event.payload = { eventType, payload, notificationId }` với
payload chỉ gồm `orderCode/source/username/packageCode/amount/status/supportId`.

Endpoint phía bot (POST, `Authorization: Bearer <bot token>`):
- `/api/bot/poll {limit?}` → `{ok,data:{items:[{id,type,payload}]}}`;
  lệnh hết hạn/quá 10 lần thử bị đánh `expired`; thông báo `queued` đi kèm
  dạng `notification_event` với `id="ntf:<uuid>"`.
- `/api/bot/ack {id}` — xác nhận lệnh (at-least-once; core đã dedupe theo id).
- `/api/bot/heartbeat {status:{connection,version,queuedNotifications,
  lastEventAt,lastError?}}` — connection thuộc
  `active|waiting-qr|connecting|lost|needs-relogin|disconnected`;
  `active` sẽ xóa QR tạm.
- `/api/bot/qr {qrPayload,expiresAt}` — tối đa 256 KB, hạn bị kẹp ≤ 5 phút,
  không echo/log payload. QR chỉ admin đã đăng nhập xem được
  (`GET /api/admin/zalo-bot?view=qr`), hết hạn tự xóa.
- `/api/bot/send-result {notificationId,ok,error?}` — dedupe khi đã `sent`,
  tối đa 5 lần thử rồi `failed`, lỗi được che bí mật trước khi lưu.
- `/api/bot/event {eventId,type,payload}` — chống replay bằng
  `zalo_processed_events`; `notification_event` ghi vào `zalo_notifications`
  với dedupe `event:<eventId>`.
Rate limit 240/phút mỗi isolate Worker (giới hạn cứng là attempts/hạn trong DB).

## Cấu hình

Mặc định khớp core: giá bot 30.000đ/60.000đ (chỉ trong bot, không đổi giá
web 20.000đ/45.000đ), liên hệ khách `https://zalo.me/0783993549`,
`guide.android = null` (chưa có nội dung duyệt — UI hiện trạng thái trống,
bot phải báo chưa có hướng dẫn, không bịa). `notificationRecipientId`
(Zalo user ID chủ web) độc lập hoàn toàn với `adminContactUrl`.
Đăng cấu hình: validate (chặn bí mật/mã, giới hạn độ dài, https) + kiểm tra
liên kết mở được, rồi upsert `zalo_bot_config` + xếp lệnh `config_sync`.
Chưa chạy migration thì overview trả `installed:false`, UI hiện trạng thái
chưa cài đặt và khóa nút ghi.

## Kiểm chứng (local)

- Admin: `npx tsc --noEmit` exit 0; `npx tsx --test tests/*.test.ts`
  tests 150, pass 150, fail 0 (134 nền + 16 mới); `npm run build`
  "Build complete" exit 0.
- Customer: `npm run typecheck` exit 0; test mới 2/2; `npm test`
  tests 155, pass 154, fail 1 — fixture shop-api hết 30 giây khi chạy cả bộ
  (flake tải đã ghi ở Phase 2; chạy riêng fixture PASS trong ~29,5 giây,
  gồm khẳng định payload thông báo an toàn). `npm run build` exit 0.
- Ảnh chụp 390x844 dữ liệu giả: `shots-admin/01..03-*.png`, tràn ngang 0,
  lỗi console 0.

## NOT TESTED

Zalo/QR quét thật, Supabase live (migration chưa chạy), Worker live + token
bot thật, điện thoại/Termux thật, gửi thông báo thật, duyệt đơn phía admin
phát `verifiedPayment` (chưa nối), core tôn trọng nhóm cá nhân hóa mới và
lệnh `logout/pause_customer/resume_customer` (cần core xử lý; poller hiện
bỏ qua lệnh lạ an toàn).

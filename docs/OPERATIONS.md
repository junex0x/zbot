# Vận hành: biến môi trường, hàng đợi, thông báo, bảo trì, khôi phục

## Biến môi trường

| Biến | Ý nghĩa |
|---|---|
| `BOT_MODE` | `mock` (mặc định, không Zalo thật) hoặc `zca` (khi đã nối zca-js) |
| `BOT_DATA_DIR` | Thư mục trạng thái local trên điện thoại (ngoài Git) |
| `ZALO_SESSION_DIR` | Thư mục phiên Zalo + khóa listener (ngoài Git) |
| `BOT_BACKEND_URL` | Gốc API bot phía web khách (bot tự thêm `/api/bot/{action}`) |
| `BOT_ADMIN_URL` | Gốc admin Worker (hàng đợi lệnh/thông báo) |
| `ZALO_BOT_TOKEN` | Token phạm vi hẹp dùng cho cả hai kênh; chỉ ở điện thoại, không ghi log |
| `CUSTOMER_SITE_URL` / `ADMIN_CONTACT_URL` / `NOTIFICATION_RECIPIENT_ID` / `ATTACHMENT_HOSTS` / `SESSION_TTL_MS` | Ghi đè cấu hình khởi đầu (cấu hình chính qua `config_sync`, lưu bền và nạp lại sau restart) |
| `POLL_INTERVAL_MS` / `HEARTBEAT_INTERVAL_MS` | Chu kỳ poll / heartbeat |

Không đặt trên điện thoại: master key provider, Supabase service role, khóa vault.

## Kiến trúc outbound-only

Điện thoại sau NAT, không cổng vào, không webhook vào điện thoại.

1. Bot poll hàng đợi đã xác thực (bảng Supabase qua endpoint server, hoặc
   admin Worker) nhận: yêu cầu QR, đồng bộ cấu hình/nội dung, công tắc,
   admin tiếp quản/trả lại bot, gửi thử, sự kiện thông báo từ website.
2. Bot đẩy heartbeat/trạng thái lên cùng kênh: trạng thái kết nối Zalo,
   offline hay không, lần cuối thấy, sự kiện cuối, độ sâu hàng đợi thông báo.
   Admin phải hiện đúng "lần cuối thấy" và trạng thái offline — không giả vờ 24/7.
3. Mỗi lệnh có ID; bot ghi ID đã xử lý vào store bền, nên server gửi lại sau
   khoảng offline không chạy trùng. Lệnh hết hạn thì server bỏ, không bắn muộn.
4. Sự kiện website (đơn web mới, thanh toán đã xác minh…) vào hàng đợi qua
   endpoint phía server có HMAC + chống replay (`service/http/intake.mjs` là
   hình dạng endpoint đó). Không có endpoint gửi tin tùy ý công khai. Lệnh
   chat "duyệt" không có tác dụng ở bất cứ đâu.

## Thông báo cho chủ

- Người nhận: `notificationRecipientId` trong cấu hình bot (Zalo ID đã xác
  minh của chủ) — **độc lập** với link liên hệ admin hiện cho khách
  (`adminContactUrl`, mặc định https://zalo.me/0783993549).
- Loại sự kiện bật/tắt riêng: đơn web, đơn Zalo, đơn chờ, thanh toán đã xác
  minh, kích hoạt thành công/thất bại, yêu cầu hỗ trợ, mất kết nối.
- Nội dung: mã đơn, nguồn, username, gói, số tiền, trạng thái, thời gian,
  link admin nếu cấu hình. Không bao giờ chứa mã truy cập/DNS/token/QR.
- Hàng đợi retry tối đa 5 lần với backoff (30 giây nhân đôi, trần 15 phút); lỗi gửi không ảnh hưởng đơn hàng.

## Cấu hình bot (admin sửa, đồng bộ qua hàng đợi)

Giá gói năm/vĩnh viễn (mặc định 30.000đ/60.000đ, độc lập giá web), link liên
hệ admin, URL website khách, nội dung hướng dẫn cài Gold theo iPhone/Android,
lời chào/menu/FAQ, công tắc: tự trả lời, nhận kích hoạt 24 giờ, cá nhân hóa
theo nhóm, thông báo, chế độ bảo trì + tin nhắn bảo trì, người nhận thông báo
+ công tắc từng loại sự kiện. Nội dung bị kiểm tra: không chứa bí mật/mã/script.
Thiếu nội dung hướng dẫn thì bot nói rõ "chưa được cấu hình", không bịa bước.

## Bảo trì và khôi phục

- Bật chế độ bảo trì trong cấu hình: bot trả tin nhắn bảo trì (trừ lệnh hỗ trợ).
- Bot chết/mất mạng: hàng đợi giữ lệnh; kiểm tra heartbeat trong admin, mở
  Termux xem log, chạy lại `npm start`. Trạng thái đơn/hội thoại nằm trong
  file store nên restart không mất và không cấp trùng.
- Phiên Zalo chết (`needs-relogin`): không đăng nhập lặp vô hạn; admin yêu
  cầu QR mới và quét lại bằng tài khoản bot phụ.
- Mất điện thoại/token hàng đợi: thu hồi token hàng đợi phía admin, thu hồi
  phiên Zalo, quét QR trên máy mới. Master key không nằm trên điện thoại nên
  không lộ theo máy.
- Đơn "Cần kiểm tra": admin đối chiếu phía backend/provider trước khi quyết
  định; bot không tự cấp lại.

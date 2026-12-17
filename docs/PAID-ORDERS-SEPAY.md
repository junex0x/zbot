# Đơn trả phí trong bot + SePay (30.000đ / 60.000đ)

Khách mua gói Locket Gold 1 năm (30.000đ) hoặc vĩnh viễn (60.000đ) ngay
trong bot Zalo, giá thu đúng gói khách chọn. Thanh toán được xác nhận
(SePay khớp tự động hoặc chủ xác nhận tay) thì hệ thống **tự kích hoạt
Gold 24 giờ cho khách dùng ngay** — vì số dư API của chủ có thể đang
hết, chưa mua được gói năm/vĩnh viễn ngay lúc đó. Chủ **nâng cấp đúng
gói khách đã mua bằng tay khi rảnh** ở hàng chờ mục 7 admin. Gói khách
mua chỉ hiện trong admin, **không hiện trên web khách** và không hiện
như gói hiện tại của khách; khách chỉ thấy Gold đã kích hoạt, hạn hiện
tại, và lời báo admin sẽ hoàn tất nâng cấp sớm. Tạo đơn không thu
tiền, không kích hoạt.

## Luồng khách

1. Gõ `giá` → chọn gói 1 (1 năm) hoặc 2 (vĩnh viễn).
2. Chọn/nhập tên Locket (đã liên kết thì điền sẵn). Chưa quyết định tên
   thì bot vẫn gửi mẫu tin nhắn admin như trước.
3. Kiểm tra tóm tắt (gói, giá, tên Locket) → gõ `1` hoặc `đồng ý` để
   đặt hàng. Đặt lại cùng gói + cùng tên khi đơn còn mở sẽ trả về đúng
   đơn cũ, không tạo đơn trùng.
4. Bot gửi màn thanh toán:
   - Link thanh toán SePay (nếu đã cấu hình merchant trên web khách):
     khách bấm link, quét QR chuyển khoản.
   - Hoặc/chuyển khoản thủ công theo thông tin ngân hàng chủ đã điền
     trong admin, **nội dung chuyển khoản = mã đơn** (ví dụ
     `LS0123456789AB`).
   - Bot nói rõ: hệ thống tự kiểm tra trong vài phút, không cần gửi
     ảnh biên lai. Khách vẫn gõ được `đã chuyển khoản` để báo tay.
5. SePay khớp đúng mã đơn + đúng số tiền → hệ thống xác nhận thanh
   toán → kích hoạt Gold 24 giờ ngay → bot báo khách: đã nhận thanh
   toán, Gold đã kích hoạt dùng ngay, hạn hiện tại, admin sẽ hoàn tất
   nâng cấp đúng gói đã mua sớm + hướng dẫn cài iPhone. Đơn vào hàng
   chờ **Chờ nâng cấp đúng gói** trong admin (mục 7), xếp đơn chờ lâu
   nhất lên trước, chờ hơn 24 giờ có dòng cảnh báo. Chủ nâng cấp xong
   bấm **Đã nâng cấp xong** → bot báo khách đã nâng cấp hoàn tất.
6. Sai số tiền / không có mã đơn / giao dịch trùng: giao dịch được lưu
   lại, đơn chuyển **Cần kiểm tra**, chủ được báo, **không tự kích
   hoạt**. Chủ xác nhận tay hoặc hủy kèm lý do trong admin (mục 7
   "Đơn trả phí và SePay"); bot báo kết quả cho khách.
7. Danh sách đơn trong bot hiện trạng thái plain: Chờ chuyển khoản /
   Đang chờ admin xác nhận / Đã xác nhận thanh toán, đang kích hoạt /
   Đã kích hoạt Gold, admin đang hoàn tất nâng cấp / Đã kích hoạt /
   Đã hủy / Cần kiểm tra. Kích hoạt 24 giờ cũng lỗi (ví dụ tên đã dùng
   hết lượt 24 giờ và chưa có Gold) thì đơn vào Cần kiểm tra, chủ được
   báo ngay, khách được báo admin đang xử lý.

Tên Locket đã có trên hệ thống mà khách chưa xác minh bằng mã riêng thì
bot không tạo đơn (tránh mua rồi chiếm tài khoản người khác). Khách đã
liên kết tên của mình thì gia hạn bình thường.

## Chủ cần cấu hình trước khi chạy thật

### 1. Chạy migration (một lần)

Chạy `migrations/202612170008_paid_orders_sepay.sql` rồi
`migrations/202612170009_paid_upgrade_queue.sql` trong Supabase SQL
Editor (sau khi đã sao lưu và đã chạy 005 + 006). Chưa chạy 009 thì đơn
đã kích hoạt vẫn hiện trong hàng chờ nâng cấp, nhưng bấm Đã nâng cấp
xong sẽ báo cần chạy migration trước. Chưa chạy thì bot tự
quay về luồng nhắn admin mua tay, không lỗi, không bịa thông tin ngân
hàng.

### 2. Admin → Bot Zalo → mục 3 "Nhận tiền gói trả phí"

- Ngân hàng / Số tài khoản / Chủ tài khoản nhận tiền (chuyển khoản thủ
  công dự phòng). Điền đủ cả ba hoặc để trống cả ba.
- Không cần mã gói kích hoạt nữa: thanh toán xong hệ thống tự kích
  hoạt 24 giờ, chủ nâng cấp đúng gói bằng tay ở mục 7 khi rảnh.

Giá trong bot cố định 30.000đ / 60.000đ để khớp thanh toán tự động.

### 3. Biến môi trường trên web khách (Vercel → Settings → Environment Variables)

Đặt xong phải **Redeploy** web khách.

| Biến | Giá trị |
| --- | --- |
| `SEPAY_ENV` | `sandbox` khi thử, `production` khi chạy thật |
| `SEPAY_MERCHANT_ID` | Merchant ID trong SePay Payment Gateway (sandbox là mã `SP-TEST-...`, chạy thật đổi sang merchant thật) |
| `SEPAY_SECRET_KEY` | Secret key của merchant tương ứng (sandbox dùng secret sandbox) |
| `SEPAY_API_KEY` | API key tự chọn cho webhook ngân hàng (xem bước 4) |
| `SEPAY_IPN_SECRET` | Secret tự chọn cho IPN trang thanh toán (xem bước 5) |

Merchant ID + secret chỉ nằm trong env máy chủ, không hardcode, không
gửi xuống trình duyệt khách hay bot. Thử sandbox trước: đặt merchant
sandbox + `SEPAY_ENV=sandbox`, mua thử một đơn, kiểm tra bot báo kích
hoạt; chạy thật thì thay merchant/secret production và
`SEPAY_ENV=production` rồi redeploy.

### 4. Webhook ngân hàng SePay (tự khớp chuyển khoản thủ công)

Trong SePay: **WebHooks → Add WebHooks**:

- Event: **Money In** (tiền vào)
- Call to URL: `https://hinalkg12.vercel.app/api/sepay/webhook`
- Authentication: **API Key**, điền đúng giá trị đã đặt ở
  `SEPAY_API_KEY` trên Vercel
- Content type: `application/json`
- Không bật "bỏ qua khi không có mã thanh toán" (để giao dịch chưa khớp
  vẫn được lưu cho chủ kiểm tra)

### 5. IPN trang thanh toán SePay (khớp đơn qua link QR)

Trong SePay: **Payment Gateway → Configuration → IPN**:

- IPN URL: `https://hinalkg12.vercel.app/api/sepay/ipn`
- Authentication type: **SECRET_KEY**, điền đúng giá trị đã đặt ở
  `SEPAY_IPN_SECRET` trên Vercel

### 6. Kiểm tra sau cấu hình

Admin → Bot Zalo → mục 7 "Đơn trả phí và SePay": thấy thông tin ngân
hàng đã điền, số đơn chờ nâng cấp đúng gói, và sau giao dịch đầu tiên là thời gian
SePay gửi gần nhất + danh sách giao dịch chưa khớp (nếu có).

## Vận hành hằng ngày

- SePay khớp là tự kích hoạt 24 giờ + báo khách; việc của chủ là nâng
  cấp đúng gói ở hàng chờ mục 7 khi rảnh rồi bấm Đã nâng cấp xong.
  Ưu tiên đơn có cảnh báo chờ hơn 24 giờ (Gold 24 giờ của khách sắp
  hoặc đã hết hạn).
- Đơn "Đang chờ admin xác nhận": khách báo đã chuyển khoản nhưng SePay
  chưa khớp (hoặc chưa cấu hình SePay). Kiểm tra tiền đã về tài khoản
  rồi bấm **Đã nhận tiền, kích hoạt** ở mục 7.
- Đơn "Cần kiểm tra" / giao dịch chưa khớp: xem nội dung + số tiền ở
  mục 7; đúng tiền của khách thì xác nhận tay, sai thì hủy đơn kèm lý
  do (bot báo khách) và hoàn tiền riêng nếu cần.
- Không xác nhận khi tiền chưa về. Xác nhận là hệ thống kích hoạt ngay.

## Giới hạn thật

- Bot chạy trên điện thoại (Termux): điện thoại tắt/mất mạng thì bot
  không báo khách được ngay; đơn và tiền vẫn ghi nhận trên máy chủ,
  khách gõ `đơn hàng` để xem trạng thái khi bot thức lại.
- Kích hoạt tự động chỉ là gói 24 giờ; gói năm/vĩnh viễn khách đã mua
  do chủ nâng cấp tay. Quên nâng cấp thì Gold của khách hết hạn sau
  24 giờ — hàng chờ mục 7 cảnh báo đơn chờ hơn 24 giờ.
- Chỉ iPhone/iPad như toàn bộ bot.

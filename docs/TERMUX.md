# Chạy bot trên Termux (điện thoại của chủ web)

Bot chạy nền trên Termux, giống mẫu server hinariii nhưng phải sống liên tục.
Các lệnh dưới đây là để chủ web tự chạy trên điện thoại. **Chưa kiểm chứng
trên máy thật** — service đã nối đủ code (core + management + HTTP clients +
adapter `zca-js` 2.4.0 MIT) nhưng chưa đăng nhập/gửi tin Zalo thật.

## Sự thật về độ tin cậy (đọc trước)

Bot chỉ hoạt động khi điện thoại bật, Termux còn sống, có mạng. Android có
thể giết tiến trình nền bất cứ lúc nào. **Không bảo đảm online 24/7.** Khi bot
offline: lệnh/thông báo nằm trong hàng đợi phía server, admin thấy trạng thái
"mất kết nối / lần cuối thấy lúc …" qua heartbeat; khi bot sống lại, hàng đợi
được xử lý tiếp mà không cấp trùng (đã có test restart/offline). Tin khách gửi
lúc bot chết sẽ được trả lời muộn khi bot sống lại.

## Cài đặt lần đầu

Cài Termux từ **F-Droid** (không dùng bản Play Store đã cũ). Nếu muốn tự chạy
lại sau khi khởi động máy, cài thêm **Termux:Boot** cùng nguồn F-Droid và mở
nó một lần.

```bash
pkg update && pkg install nodejs git -y
node -v    # cần >= 20, ghi lại version thật
cd ~
git clone <repo-bot> locket-zalo-bot   # repo đề xuất: junex0x/locket-zalo-bot
cd ~/locket-zalo-bot
npm install   # zca-js 2.4.0 ghim đúng version (MIT); không có dependency native bắt buộc
cp .env.example .env
npm test      # test mock, không cần mạng/Zalo thật
```

Sửa `.env` trên điện thoại:

```bash
BOT_MODE=zca
ZALO_BOT_TOKEN=<token phạm vi hẹp của bot>
BOT_BACKEND_URL=https://<web khách>
BOT_ADMIN_URL=https://<admin Worker>
```

Thiếu các biến này thì phần tương ứng chạy mock (không đăng nhập Zalo,
không gửi tin thật). **Không** đưa master key provider, service role
Supabase hay khóa vault lên điện thoại. File phiên Zalo
(`session/session.json`, quyền `0600`) và ảnh QR nằm ở `session/` trong thư
mục bot — đã có trong `.gitignore`, không bao giờ commit, không gửi qua
chat. Hợp đồng/env đầy đủ: `docs/INTEGRATION.md`.

## Chạy bot

```bash
termux-wake-lock          # giữ CPU thức khi tắt màn hình
cd ~/locket-zalo-bot
npm start
```

Giữ Termux trong danh sách ứng dụng gần đây, đừng vuốt tắt. Cắm sạc khi chạy
dài, dùng Wi-Fi ổn định.

## Tắt tối ưu pin cho Termux

Cài đặt → Ứng dụng → Termux → Pin → **Không hạn chế** (đường dẫn tùy hãng
máy). Samsung/Xiaomi/Oppo có thêm danh sách ứng dụng ngủ/tự khởi động riêng —
gỡ Termux (và Termux:Boot nếu dùng) khỏi các danh sách đó. Dù đã làm hết,
Android vẫn có thể giết Termux; đó là giới hạn thật của phương án này.

## Tự chạy lại sau khi khởi động máy (tùy chọn)

Tạo file `~/.termux/boot/start-zalo-bot.sh`:

```bash
#!/data/data/com.termux/files/usr/bin/bash
termux-wake-lock
cd ~/locket-zalo-bot
npm start >> ~/locket-zalo-bot/logs/bot.log 2>&1
```

```bash
mkdir -p ~/.termux/boot ~/locket-zalo-bot/logs
chmod +x ~/.termux/boot/start-zalo-bot.sh
```

Script an toàn khi chạy trùng: bot có khóa listener, tiến trình thứ hai sẽ tự
dừng thay vì đá nhau (Zalo chỉ cho một web listener cho mỗi tài khoản).

## Xem log / cập nhật / dừng

```bash
tail -f ~/locket-zalo-bot/logs/bot.log   # xem log (không chứa mã/QR/nội dung bí mật)
cd ~/locket-zalo-bot && git pull && npm install && npm test   # cập nhật
termux-wake-unlock                       # thả wake-lock khi dừng bot hẳn
```

## Đăng nhập QR

Chạy `BOT_MODE=zca npm start`: có phiên đã lưu thì bot tự kết nối lại; chưa
có phiên thì trạng thái `needs-relogin` và bot chờ lệnh. Admin bấm "Yêu cầu
QR" → lệnh `request_qr` đi qua hàng đợi → bot tạo QR → QR được đẩy lên kênh
admin đã xác thực, hết hạn ngắn (QR hết hạn sẽ có QR mới tự động) → chủ web
quét bằng app Zalo của **tài khoản bot phụ riêng** (không dùng số chính;
thư viện `zca-js` 2.4.0 MIT không chính thức, có rủi ro khóa tài khoản).
Không mở Zalo Web bằng tài khoản bot trên trình duyệt khi bot đang chạy —
listener sẽ bị đá. Mất kết nối: bot tự reconnect với backoff có trần; hết
lượt thử hoặc admin bấm đăng xuất (`logout`, xóa phiên) thì trạng thái
`needs-relogin`, quét QR lại theo cùng quy trình. Chỉ một tiến trình bot
được giữ phiên (khóa listener trong `session/`); tiến trình thứ hai tự dừng.
Chi tiết: `docs/SURVEY.md` mục 1 và 5.3, `docs/INTEGRATION.md`.

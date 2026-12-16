# Khảo sát bot Zalo cá nhân Locket Studio — 16/12/2026

> Phạm vi: **chỉ đọc**. Không sửa code repo, không push, không đăng nhập Zalo, không gửi tin nhắn, không cài `zca-js`, không gọi API live.
> Host đã chốt bởi chủ web: **listener chạy bằng Termux trên điện thoại của chủ web** (cùng mẫu server Termux của hinariii). VPS chỉ còn là phương án dự phòng ở mục 5.7.
> Nguồn local chính: `~/workspace/locket-spec-audit/AUDIT.md`, `notes-provider-data.md`; `~/workspace/locket-upgrade/reports/phase0-inventory.md`, `phase1-notes.md`, `phase2-notes.md`; `~/workspace/custom-connectors/custom.caidat/CONNECTOR.md`; cây khách `~/workspace/locket-upgrade/phase2/customer`, cây admin `~/workspace/locket-upgrade/phase2/admin`; Phase 3 đang chạy song song ở `~/workspace/locket-upgrade/phase3/` (chỉ đọc để tìm điểm nối).

## 0. Cách đọc mức bằng chứng

- **Tier A — đã probe/xác minh:** connector doc Caidat (probe trực tiếp 27/11/2026: đọc tài khoản, ghi chú, khung) và `phase2/customer/config/api-contract.verified.json` (`verified:true`, apiVersion 1.2, reviewed 2026-12-03, 29 operation được phép).
- **Tier B — tài liệu chép lại:** `phase2/customer/docs/API-FEATURES.md` tự ghi là bản chép tài liệu v1.2 được cung cấp, "không phải xác nhận đã gọi thành công bằng Key thật". Nhiều doc cũ (LIMITATIONS, FEATURE-MATRIX, API-CONTRACT, SHOP) lạc hậu so với code tháng 12 và mâu thuẫn code hiện tại — khi mâu thuẫn, báo cáo này theo code.
- **Tier C — chỉ có code:** đĩa nhạc, lookup, trials, orders, accounts search, bonus-apps. Có code ≠ provider đã xác minh; schema phản hồi được code suy luận phòng thủ.
- Provider không công bố tài liệu API công khai (connector doc). Mọi tính năng tài khoản đều theo **username dưới một master key duy nhất**, gọi phía server bằng Bearer; code kiểm `owned===true` + username khớp trước khi tin phản hồi. Không có credential provider riêng cho từng khách — phân quyền hoàn toàn là việc của server mình (`notes-provider-data.md`).
- Trạng thái live (migration nào đã chạy trên Supabase thật, env production, email thật) là **UNKNOWN** từ source (`phase0-inventory.md` mục 1.8, 8). "Có trong source" không đồng nghĩa "đã chạy đúng trên production".

**Kết luận ngắn:** Nền backend đã có gần đủ cho bot: cấp trial 24 giờ có claim bền + chống cấp lặp + trạng thái "Cần kiểm tra", mã truy cập/link quản lý, toàn bộ cá nhân hóa qua registry operation. Bot Zalo chủ yếu là một **kênh mới** (nhận/gửi tin + gắn Zalo user ID với username đã xác minh + hàng đợi lệnh outbound từ Termux), không phải viết lại nghiệp vụ. Ba rủi ro lớn nhất: (1) `zca-js` không chính thức, có thể bị khóa tài khoản Zalo; (2) điện thoại Termux không bảo đảm online 24/7; (3) vài giới hạn provider chưa xác minh (quota khung, lượt AI theo user, thu hồi DNS, hạn vĩnh viễn).

---

## 1. `zca-js` — xác minh thư viện

### 1.1. Bản canonical và các bản dễ nhầm

| Hạng mục | Bằng chứng |
|---|---|
| Repo canonical | `RFS-ADRENO/zca-js` — https://github.com/RFS-ADRENO/zca-js (public, không phải fork, không archived, tạo 2024-07-15, 742 commit, 807 star, 369 fork, 22 release/tag khi crawl 16/12/2026) |
| Tên package npm | `zca-js` (README: `bun add zca-js # or npm install zca-js`) |
| Giấy phép | MIT (README + metadata repo) |
| Tài liệu API | https://zca-js.tdung.com/ (link từ README repo) |
| Version | Nguồn tổng hợp từ dữ liệu GitHub đồng bộ 28/11/2026 ghi package đã publish là **2.2.0** (tag v2.2.0 ngày 2026-09-09; trước đó v2.1.2 2026-03-17, v2.1.1 2026-02-24), lần push cuối ghi nhận 2026-10-13, repo không archived (https://hysenlabs.com/projects/rfs-adreno-zca-js). Chưa xác minh được version npm mới nhất tại đúng ngày khảo sát bằng trang npm trực tiếp — **khi cài phải ghim version cụ thể và kiểm tra lại**, không cài `@latest` mù. |
| Runtime | `engines: node >=18.0.0` theo metadata package (nguồn trên); ESM + CJS; phát triển bằng Bun/Rollup nhưng cài bằng npm được, lấy bản dựng sẵn, không cần compiler (https://github.com/cuongdev/hermes-zalo-plugin) |

Các bản dễ nhầm, **không** dùng thay bản canonical nếu chưa đánh giá riêng:

- `@hwqnq/zca-js` trên npm (version 2.3.1, publish 2026-10-27, 0 lượt tải/tuần theo npm.io) — package scoped lạ, không có bằng chứng liên hệ với repo canonical: https://npm.io/package/@hwqnq/zca-js
- `zapind` (https://github.com/nquangdungg/zapind) — SDK bọc trên `zca-js`, GPL-3.0, Node ≥20; là lớp bọc của bên thứ ba, không phải bản gốc.
- `openzca` — CLI xây trên `zca-js`, Node ≥22.13; không phải thư viện gốc.
- Hàng trăm fork của repo canonical (369 fork) — chỉ lấy package `zca-js` không scope từ npm và đối chiếu repo `RFS-ADRENO/zca-js`.

### 1.2. README tuyên bố gì

- "Unofficial Zalo API for personal account. It work by simulating the browser to interact with Zalo Web." — mô phỏng trình duyệt tương tác Zalo Web, **không phải API chính thức**.
- Cảnh báo nguyên văn ý: dùng API này có thể bị **khóa hoặc ban tài khoản**, tác giả không chịu trách nhiệm, tự chịu rủi ro.
- Từ version 2.0.0 đã **bỏ dependency `sharp`**; muốn gửi ảnh/GIF bằng đường dẫn file thì tự cung cấp hàm `imageMetadataGetter(filePath) -> {height, width, size}` khi khởi tạo `Zalo`.
- Chỉ **một web listener cho mỗi tài khoản** tại một thời điểm; mở Zalo trên trình duyệt khi listener đang chạy sẽ làm listener tự dừng.

### 1.3. Đăng nhập QR và lưu phiên

- `const zalo = new Zalo(); const api = await zalo.loginQR();` — không có đường đăng nhập username/mật khẩu trong tài liệu.
- `loginQR({qrPath, userAgent}, callback)` ghi ảnh QR ra file (mặc định `./qr.png` theo ví dụ/tài liệu cộng đồng) và gọi callback khi QR được tạo — đây là điểm móc để gửi QR lên admin qua kênh outbound (mục 5.3). Ví dụ chính thức: https://github.com/RFS-ADRENO/zca-js/blob/main/examples/echobot.ts
- Sau đăng nhập, `api.getContext()` cho `imei`, `userAgent`, `cookie` (cookie jar dạng JSON qua `context.cookie.toJSON()?.cookies`). Lưu ba thứ này rồi lần sau `zalo.login(credentials)` với `Credentials = {cookie, imei, userAgent}` để khỏi quét QR lại (echobot.ts). Nên giữ nguyên `userAgent` đã dùng lúc quét.
- Hệ quả bảo mật: file credentials chứa cookie phiên Zalo = tương đương đăng nhập. Phải nằm ngoài Git, quyền file chặt, không gửi qua chat/log (mục 5.4). Phiên vẫn có thể hết hạn/bị thu hồi và phải quét QR lại; các dự án dùng thật đều có trạng thái "cần quét QR lại" riêng, phân biệt với lỗi mạng tạm thời.

### 1.4. Nhận/gửi tin, đính kèm, nhóm vs riêng

- Nhận: `api.listener.on("message", handler)` rồi `api.listener.start()`. Handler phân biệt `message.type === ThreadType.User` (tin riêng) vs `ThreadType.Group` (nhóm); `message.isSelf` để bỏ tin của chính bot; nội dung text thuần khi `typeof message.data.content === "string"`, còn lại là object đính kèm/khác. Có `listener.onConnected/onClosed/onError` (echobot.ts).
- Gửi: `api.sendMessage({msg, quote?}, threadId, threadType)` hoặc gửi chuỗi trực tiếp; `quote` là tin được trả lời (tùy chọn). Sticker: `api.getStickers(keyword)`, `api.getStickersDetail(id)`, `api.sendMessageSticker(obj, threadId, threadType)` (README).
- Đính kèm: `MessageContent.attachments` nhận một `AttachmentSource` hoặc mảng — đường dẫn file hoặc object chứa dữ liệu; ảnh/video/file khác đi qua upload nội bộ, GIF xử lý riêng (metadata + upload theo chunk); một ảnh duy nhất (jpg/jpeg/png/webp) thì `msg` làm chú thích ảnh. Giới hạn dung lượng file do cài đặt phía Zalo quyết định, không có con số cứng trong README — **chưa xác minh giới hạn thật**, bot phải tự đặt trần thận trọng và báo lỗi rõ.
- Nhận đính kèm: `message.data.content` là object có các trường kiểu `title/description/href/thumb/...` (mô hình tin nhắn trong tài liệu cộng đồng) — tức bot nhận **URL** của file/ảnh, tải về bằng HTTPS outbound rồi mới xử lý (quan trọng cho Photobooth/đĩa nhạc: ảnh khách gửi qua Zalo phải tải về, kiểm tra định dạng/kích thước phía server như web đang làm).
- Nhóm vs riêng: spec bot chỉ nhắn riêng. Bot phải **bỏ qua mọi `ThreadType.Group`** ngay ở listener (trừ khi chủ web chốt khác), vì trả lời nhầm trong nhóm là lộ thông tin khách. `threadId` của tin riêng là định danh cuộc trò chuyện/người gửi dùng để trả lời; khi thiết kế bảng gắn kết cần xác minh tại lúc chạy thật trường nào là Zalo user ID ổn định của người gửi (chưa chạy thật trong khảo sát này — ghi vào blocker mục 7).

### 1.5. Dependency và tính phù hợp Termux/Android

- Dependency runtime theo metadata/tổng hợp: WebSocket client (`ws`), cookie jar (`tough-cookie`), `form-data`, nén `pako`, helper hash/crypto (`crypto-js`, `spark-md5`), parser JSON giữ số nguyên lớn, `semver`. Danh sách cũ (trước v2) còn có `sharp`; từ 2.0.0 đã bỏ. **Không thấy dependency native bắt buộc** trong danh sách này; `ws` có phần native tùy chọn (bufferutil/utf-8-validate) nhưng chạy được bằng JS thuần khi không build được — cần kiểm chứng lúc cài thật trên Termux, ghi là việc kiểm tra khi triển khai, không hứa trước.
- `imageMetadataGetter`: **không dùng `sharp` trên Termux** (native, dễ gãy trên Android). Dùng parser thuần JS (vd đọc header PNG/JPEG lấy width/height, size từ `fs.stat`) — đủ cho nhu cầu gửi ảnh của bot (QR, ảnh xem trước). Đây là quyết định thiết kế, chưa kiểm chứng chạy thật.
- Node ≥18: Termux của chủ web đã chạy Node cho hinariii (`pkg install nodejs ffmpeg`, `npm start`, xem `~/workspace/hinariii-termux/TERMUX-fixed-draft.md`), nên điều kiện Node có sẵn theo cùng mẫu. Version Node cụ thể trên máy chủ web là UNKNOWN — kiểm tra `node -v` khi triển khai.
- Listener là WebSocket outbound tới Zalo + HTTPS outbound cho hành động gửi/upload (mô hình các bridge dùng thật mô tả: sự kiện vào qua `ws`, hành động ra qua HTTPS). Không cần cổng inbound — khớp điện thoại sau NAT (mục 5.2).

### 1.6. Giới hạn đã biết và rủi ro khóa tài khoản

- Không chính thức, mô phỏng Zalo Web: Zalo đổi giao thức là thư viện có thể gãy không báo trước; phải ghim version, theo dõi repo, có đường cập nhật + quét QR lại.
- Cảnh báo khóa/ban ngay trong README. Các dự án dùng thật đều khuyến nghị **tài khoản Zalo phụ riêng cho bot**, không dùng số chính, gửi nhỏ giọt có hạn mức, tránh nhắn hàng loạt/kết bạn hàng loạt (https://github.com/cuongdev/hermes-zalo-plugin; bản chia sẻ https://github.com/tinovn/hermes-zalo-plugin/blob/HEAD/README.md).
- Một listener/tài khoản: chủ web mở Zalo Web bằng tài khoản bot trên trình duyệt là listener chết. Tài khoản bot phải dành riêng, không dùng song song bằng tay trên web.
- Listener có thể đóng bất ngờ (idle/1006/mất mạng); `retryOnClose` tích hợp không phải lúc nào cũng tự hồi — dự án dùng thật phải tự reconnect ở tầng ứng dụng với backoff và keepalive (https://github.com/caochitam/zalo-personal/commit/722da86c1f53f706b3fe88e13e7b64717ddc05e5). Bot phải tự làm supervisor reconnect + heartbeat, không tin mặc định.
- Không tìm thấy trong khảo sát này một thống kê chính thức về tỉ lệ bị khóa; mọi con số nếu có đều là giai thoại. Quyết định dùng tài khoản phụ là biện pháp giảm thiệt hại, không phải bảo đảm an toàn.

### 1.7. Phán quyết

**Phù hợp có điều kiện** cho bot cá nhân trên Termux: đúng nhu cầu (QR login, listener tin riêng, gửi text/ảnh/file, phân biệt nhóm/riêng, lưu phiên cookie+imei+userAgent), Node ≥18, không native bắt buộc sau khi bỏ `sharp`, outbound-only. Điều kiện bắt buộc: tài khoản Zalo phụ riêng, ghim version đã kiểm tra, supervisor reconnect, chỉ trả lời tin riêng, hạn mức gửi, chấp nhận rủi ro khóa tài khoản và gãy giao thức. Không phù hợp nếu cần cam kết ổn định kiểu API chính thức — trường hợp đó phải xét Zalo OA chính thức, ngoài phạm vi khảo sát này.

---

## 2. Bot Telegram hiện có

**Không tồn tại code bot Telegram trong code khả dụng.** Đã grep `telegram` (không phân biệt hoa/thường, loại `node_modules`/`dist`) trên `phase2`, `phase3`, `locket-spec-audit`, `custom-connectors`, và grep `telegraf|grammy|node-telegram|bot_token`: không có thư viện bot, không token, không handler. `package.json` của cả bốn cây (phase2/phase3 × customer/admin) không có dependency Telegram.

Chữ "Telegram" chỉ xuất hiện ở vai trò **nhãn nguồn khách**:

- `phase2/admin/lib/admin/customer-kind.ts`: nhãn nguồn `telegram` → "Telegram", `web` → "Đơn trên web", `admin` → "Cấp từ Admin", còn lại "Chưa xác định nguồn".
- `phase2/admin/lib/admin/server.ts`: đọc trường `source` tùy chọn từ provider (`telegram`/`web`, khác thì `unknown`).
- `phase2/admin/lib/admin/shop.ts`: khách "mua qua Telegram" được suy ra từ `purchase_intents` trong D1 không có đơn web tương ứng, hiển thị `source:'telegram'`, `order:null` — audit đã cảnh báo nhãn này có chỗ suy diễn: không có đơn web **không chứng minh** nguồn Telegram (`AUDIT.md` mục 2, 4.5; `notes-provider-data.md` mục 5.4). Admin doc QA ghi đã sửa: vắng đơn web không còn tự chứng minh Telegram, chỉ giữ `source` provider trả về khi có (`phase2/admin/docs/QA-KEY-SYNC-CUSTOMER-KINDS.md`).
- `phase2/customer/src/lib/server/partner-trials.ts`: comment "trial không được chiếm tài khoản đã quản lý qua Telegram, web hoặc CTV khác" — kiểm tra bằng lookup + accounts search.
- `phase2/customer/docs/partners.md`: nhật ký không khôi phục được hoạt động làm trực tiếp trong Telegram.

Kết luận: kênh Telegram (nếu từng có) nằm ngoài hai repo này — có thể là bot của provider/đại lý hoặc thao tác tay của chủ web. Bot Zalo **không có mẫu bot cũ để sao chép**; nhưng nhãn nguồn và cơ chế `purchase_intents` cho thấy tiền lệ: một kênh ngoài web vẫn phải đi qua cùng claim/đối chiếu, và nhãn nguồn phải có bằng chứng chứ không suy diễn. Nguồn `zalo` mới phải tuân đúng nguyên tắc đó.

---

## 3. Bảng ánh xạ tính năng → API

Quy ước cột "Quyền cần": mọi gọi provider đều bằng **master key phía server**; "session khách" = phiên web khách (mã truy cập/link) gắn một `portal_accounts`; "grant CTV" = CTV được giao quyền quản lý username đó; "admin" = chủ web qua Cloudflare Access. Bot Zalo không bao giờ giữ master key trên điện thoại theo thiết kế mục 5.2 — điện thoại chỉ chuyển tin, server (Vercel/Cloudflare/Supabase) quyết quyền và gọi provider.

| Tính năng | Endpoint / operation | Quyền cần | Trạng thái + nguồn |
|---|---|---|---|
| Tra cứu username trước cấp | `GET /api/v1/lookup?input=` | Server (master key); hiện dùng trong trial CTV + admin mua | **Partial (Tier B/C).** Chỉ chắc trường `username` khớp; schema eligibility chưa đầy đủ, không khóa chỗ nên còn race. `partner-trials.ts`, `API-FEATURES.md`, `notes-provider-data.md` 5.1 |
| Thông tin tài khoản/gói/hạn | `GET /api/v1/accounts/{username}` (`account.get`) | Session khách của đúng username / grant / admin | **Verified một phần (Tier A).** Trả `owned, username, uid, status, plan, enabled, expires_at` (Unix giây), `eligible_trial, eligible_buy, dns_url, pinned_note`, đếm ghi chú/khung, `ai_provider{has_key, account_id_masked, used, limit:300}` (mẫu connector doc). Biểu diễn hạn vĩnh viễn (null hay tương lai xa) **chưa rõ**. Contract chỉ map `username/plan/expires_at/status/active` |
| Danh sách tài khoản dưới master key | `GET /api/v1/accounts?q=&page=&limit=&active_only=` | Admin/CTV (chặn trial trùng) | **Partial.** Item chỉ có `username, expires_at`, không DNS. Lọc phía admin quét tối đa 200 dòng; trần phân trang chưa chắc. Connector doc + `AUDIT.md` 4.5 |
| Gói 24 giờ — giá/điều kiện | Catalog: `trial` 0đ, "Gold dùng thử 24 giờ" | — | **Verified trong catalog.** `phase2/customer/config/retail-catalog.json`. Gói trả phí: 1 năm 20.000đ, vĩnh viễn 45.000đ (cùng file; CHECK giá trong SQL `shop_orders`) |
| Gói 24 giờ — cấp tự động (shop web) | `POST /api/v1/trials {username}` qua `fulfilTrial` | Đơn shop đã claim | **Có code nhưng shop công khai đang ĐÓNG:** `publicShopPlans=[]`, tạo đơn mới trả `PLAN_CLOSED` ("Web đã ngừng đăng ký gói mới. Liên hệ hina…") — `src/lib/shop/catalog.ts`, `src/app/api/shop/route.ts`. Luồng cũ: claim bền `claim_shop_trial` trước POST, POST đúng một lần, timeout → `review` không gửi lại, xác nhận `owned`+active+hạn ≤25 giờ mới giao mã (`shop-fulfilment.ts`, `docs/SHOP-DELIVERY.md`) |
| Gói 24 giờ — cấp qua CTV | `POST /trials` qua `createPartnerTrial` | CTV đã duyệt, còn hạn mức ngày | **Có code, đang là đường trial chính.** Lookup + chặn username đã có trên hệ thống, claim nguyên tử `claim_partner_trial` (quota mặc định 20/ngày giờ VN, admin đặt 0–1000; processing/review/completed đều tính quota), POST một lần, lỗi/mơ hồ → `review` ("Cần kiểm tra"), không replay. `partner-trials.ts`, `docs/partners.md` |
| Gói 24 giờ — admin cấp tay | Purchase intent `__trial24h` phía admin | Admin | **Có code.** Admin kích hoạt trial bằng intent riêng, không dùng trial hoàn tất đơn trả phí và ngược lại (`docs/SHOP.md` phần bổ sung; `admin/lib/admin/shop.ts`) |
| Lặp trial cùng username | Unique toàn cục | — | **Chặn vĩnh viễn hiện tại:** `shop_trial_claims.username_normalized` PK và `partner_trials.username` unique — username đã trial một lần không trial lại được qua bất kỳ kênh nào, kể cả Zalo, cho tới khi có chính sách cấp lại + migration. `phase0-inventory.md` 1.2–1.3 |
| Tạo đơn trả phí / mua gói | `POST /api/v1/orders {username, plan_id}` + `Idempotency-Key` khuyến nghị | Admin (chủ web) | **Partial (Tier B/C).** Provider có tôn trọng idempotency hay không **chưa chứng minh**. Admin: prepare không trừ tiền → CAS claim → POST một lần → mơ hồ thành unknown/"Cần đối chiếu", không mua lại. `API-FEATURES.md`, admin README |
| Kiểm tra kết quả đơn | `GET /api/v1/orders/{code}`; đọc lại `GET /accounts/{u}` | Admin; khách tra đơn web bằng mã đơn + mã tra cứu 256-bit | **Partial.** HTTP 202 = đang kích hoạt, không phải thành công. Xác nhận cuối luôn bằng đọc lại tài khoản (owned/active/hạn/gói). Đơn web: trạng thái `pending/paid/processing/review/completed/cancelled`, nhãn `review` = "Cần kiểm tra" (catalog `stateLabels`) |
| Hết hạn gói | `expires_at` từ account get | Session/grant/admin | **Verified một phần.** Hạn Gold (provider) và hạn truy cập web (`portal_accounts.access_expires_at`) là hai đồng hồ độc lập; gia hạn ngoài không tự gia hạn web. Lifetime chưa rõ biểu diễn |
| Xác minh sở hữu — mã truy cập | Đăng nhập username + mã (scrypt hash trong `portal_accounts.access_hash`), session cookie HttpOnly | Khách | **Có code.** Rate limit đăng nhập, `auth_version` thu hồi phiên khi đổi/thu hồi/khóa/hết hạn. `src/lib/server/auth.ts`. Username đơn thuần không có quyền sửa |
| Xác minh sở hữu — link quản lý | `portal_access_links` (token 32 byte, chỉ lưu SHA-256 + bản sealed để giao lại), trang chờ `/access/[token]`, bấm mới tạo phiên | Khách giữ link | **Có code Phase 1, chờ migration live.** Link dùng lại được, thu hồi được; đổi mã/thu hồi quyền giết link cũ; chưa chạy migration thì receipt tự bỏ link, vẫn giao mã. `src/lib/server/access-link.ts`, `phase1-notes.md` |
| Xác minh sở hữu — cho bot Zalo | Chưa có | — | **Missing — phải thiết kế mới.** Zalo user ID đơn thuần không chứng minh sở hữu username Locket. Cần luồng gắn kết: khách chứng minh bằng mã truy cập/link quản lý/mã đơn+mã tra cứu một lần, server ghi gắn kết Zalo user ID ↔ `portal_accounts.id`, thu hồi được. Không tự gắn theo tên hiển thị/số điện thoại |
| Ghi chú riêng CRUD + ghim | `GET/POST /accounts/{u}/notes`, `PUT/DELETE /notes/{id}`, `DELETE /notes`, `POST /notes/effect`; `POST/DELETE /pinned-note`, `POST /pinned-note/effect`; `pinned.get` map sang `GET /notes` | Session/grant/admin | **Verified một phần (Tier A).** Tối đa 20 ghi chú riêng, 46 ký tự (đơn vị đếm **chưa rõ**, contract `noteLengthUnit:null`, code dùng UTF-16 thận trọng), 23 theme gradient trong contract, `theme=random` Tier B, tuyết snow. Metadata style có thể không được provider trả. `operations.ts`, contract presets |
| Photobooth/icon — danh sách/xóa/đổi tên/preview | `GET/POST/DELETE /accounts/{u}/frames`, `PUT /frames/{id}`, `POST /frames/{id}/preview`, `DELETE /frames/{id}` | Session/grant/admin | **Verified một phần (Tier A).** Tạo khung: POST JSON `{name, shots, image_base64}`, multipart bị từ chối (`invalid_multipart`); preview gửi riêng `{preview_image_base64}`, hỏng preview thì khung vẫn giữ + `previewWarning`; đổi tên PUT JSON `{name}`. Connector doc, `frame-upload.ts`, `upstream.ts` |
| Photobooth — ràng buộc ảnh | Contract: PNG 1080×1080, tối đa 8 MiB, quota 10/loại shots 1–4, tổng 40 | — | **Mâu thuẫn chưa chốt:** contract ghi 10×4=40; tài liệu `/presets` chủ web cung cấp ghi quota **5/4/3/4 (tổng 16)**, canvas 1080, preview icon 320 (`docs/API-REFERENCE-REVIEW.md`, admin README); admin parser từng cap 16. Giới hạn thật đã probe: **body JSON ~8,5 KB** (7.760 B ok 3/3, 9.556 B ~20% thành công) nên chỉ khung phẳng/ít chi tiết mới qua; PNG phải RGBA có alpha thật, palette PNG bị từ chối (`frame_empty_art`); canvas nhỏ hơn (540/720/960) tạo được khi probe, nhưng code web hiện **bắt đúng 1080×1080** (`validatePng` trong `studio-input.ts`) và giữ nguyên PNG gốc, không tự thu nhỏ (`fitFramePng` 960 tồn tại nhưng chỉ dùng trong test, không nối vào luồng upload). Preview/icon: PNG/JPG/WEBP, kiểm tra nội dung thật bằng sharp, tối đa 8 MiB theo contract (`preview-image.ts`, `frame-inspection.ts`). Bot nhận ảnh qua Zalo phải áp cùng kiểm tra phía server; ảnh khách gửi thường không đúng 1080×1080/alpha — cần hướng dẫn hoặc bước chuyển đổi đã được chủ web duyệt, không tự hứa |
| Widget | `GET/PUT /accounts/{u}/preferences`, `DELETE /preferences` (reset tất cả) | Session/grant/admin | **Verified contract.** Trường: birthday(+name), love_date(+partner), custom_event_date/title, tet_countdown, widget_mode (auto/love/birthday/tet/custom/holiday), widget_theme (auto/rose/dark/neon/royal/ocean), count_preset. Ảnh render `GET /preferences/preview?format=binary` (JPEG). `validation.ts`, `API-FEATURES.md` |
| Reaction | `PUT /preferences {reaction_preset}` | Session/grant/admin | **Verified contract.** Preset default/love/genz/cute/vip/tet hoặc chuỗi 4–6 emoji (code kiểm tra). Chung reset preferences |
| Streak | `PUT /preferences {streak_style}` | Session/grant/admin | **Verified một phần.** Chỉ đổi kiểu hiển thị hourglass_spinning/hourglass/flame; **không có số streak đọc/ghi** trong contract. `/fun/restore-streak` Tier B, cố ý không tích hợp |
| AI — trạng thái/gắn/xóa/test | `GET/POST/DELETE /accounts/{u}/ai-key`, `POST /ai-key/test` | Session/grant/admin | **Verified một phần.** GET chỉ chắc `has_key`; POST nhận `account_id` 32 hex + token hoặc raw; schema phản hồi test chưa rõ, code chỉ tin trường boolean. Một slot key/username; nhiều username dùng chung một key Cloudflare thì lượt dùng chung. `operations.ts`, connector doc |
| AI — lượt dùng theo user | Trường `used/limit:300` trong mẫu account | — | **Blocked/trung thực:** không gán được `used` cho từng username khi dùng key chung; web/admin hiện "Chưa có số liệu riêng", số legacy D1 bị ẩn. Bot **không được báo số lượt riêng** cho khách. 300/ngày + reset 07:00 giờ VN là wording dịch vụ theo key, không phải quota provider xác minh theo user. `notes-provider-data.md` 5.5, admin README |
| AI — tự gắn key chung cho trial/gói phí | `setupTrialAi` (env `CLOUDFLARE_TRIAL_*`), admin paid (`CLOUDFLARE_PAID_*`) | Server tự động sau cấp gói | **Có code.** Chỉ gắn khi tài khoản chắc chắn chưa có key, không retry ghi lỗi, đánh dấu preference shared/private trong `portal_backups`. Thiếu env thì bỏ qua, trial vẫn cấp. `trial-ai.ts`, `auto-ai.ts`, `ai-preference.ts` |
| Ngày tham gia Gold | `GET /preferences` (`gold_since`), `PUT/DELETE /accounts/{u}/gold-since` | Session/grant/admin | **Verified một phần.** Ngày hiển thị DD/MM/YYYY, năm 1970–2100; **không phải hạn gói**, khác `expires_at` |
| Đĩa nhạc | `GET/PUT /accounts/{u}/music-note`, `POST /music-note/disc`, `POST /music-note/audio` (multipart), `DELETE` từng phần | Session/grant/admin | **Tier C — ngoài contract verified.** Settings `fx_enabled`, `audio_mode` auto/off/preset/custom, `preset` lofi/synth/musicbox (phản hồi có thể dùng `audio_preset`, nullable); ghi settings xác nhận bằng đọc lại. Tài liệu phụ v1.3: disc JPG/PNG/WEBP/GIF ≤8 MB, audio MP3/M4A/AAC/OGG/WAV ≤8 MB cắt 10 giây AAC 96k — chưa xác minh; web tự cap upload 4 MB. Upload chỉ xác nhận đã nhận, không xác nhận hiển thị trong Locket. `music-note.ts` (server+lib), admin `docs/MUSIC-NOTE.md` |
| DNS profile | `GET /accounts/{u}/dns?include_mobileconfig=1` → `dns_url` + `mobileconfig_base64`; `?download=1` tải trực tiếp; `POST /dns/rotate` | Session/grant/admin | **Verified một phần.** Không có endpoint xóa/thu hồi DNS; rotate được tài liệu ghi vô hiệu link cũ nhưng **chưa chứng minh** hồ sơ đã cài bị vô hiệu. Chỉ nhận Base64 plist XML, chưa hỗ trợ CMS-signed. Bot gửi `dns_url` cho khách là gửi bí mật cá nhân — chỉ sau xác minh sở hữu, trong tin riêng |
| Khung mẫu/kho khung | Catalog local `public/frames/catalog.json`, 4 mẫu | Session | **Có code web.** Không phải endpoint provider; bot có thể gửi danh sách mẫu nhưng áp khung vẫn qua `frames.upload` với ràng buộc trên |
| Ứng dụng tặng kèm (bonus-apps) | `GET /accounts/{u}/bonus-apps`, `PUT /bonus-apps/{app} {enabled}`; app: youtube/spotify/soundcloud/wink/duolingo | Session/grant/admin | **Tier C — ngoài contract verified.** Schema suy luận phòng thủ (`apps`/`items`/`effective_now`), xác nhận bằng đọc lại. `bonus-apps.ts` |
| Sao lưu/khôi phục | `portal_backups` (metadata ghi chú/preferences/pinned/khung) | Session | **Có code web, giới hạn:** không sao lưu/khôi phục ảnh gốc khung. Qua chat Zalo không nên hứa khôi phục đầy đủ |
| Ví/nạp tiền/gói bán của đại lý | `GET /me`, `GET /plans`, `/wallet/*` | Admin only | **Ngoài phạm vi khách/bot.** Không đưa số dư/giá nhập ra bot |
| Góc Vui/XP/quiz/đổi thưởng | `/fun/*` | — | **Cố ý không tích hợp.** Tài liệu ghi 10.000 XP đổi gói 1 năm (Tier B); chủ web đã từ chối game đố vui tặng Gold. Bot không mở đường này |

Điểm chung cho bot: mọi thao tác ghi đều phải qua cùng registry/validation/rate-limit phía server như web (upstream global 240/phút, 60/phút/tài khoản; partner 30/phút — `upstream.ts`, `partner-trials.ts`), kiểm `owned` + username khớp, xác nhận ghi bằng đọc lại ở các luồng đã có (`write-verification`), lỗi dịch sang tiếng Việt, không lộ mã lỗi thô provider.

---

## 4. Mô hình đơn hàng / sở hữu hiện tại và chỗ gắn Zalo

### 4.1. Các bảng và luồng

Nguồn: `phase0-inventory.md` mục 1–2, `notes-provider-data.md`, `AUDIT.md` mục 3–4. RLS bật mọi bảng, không policy, chỉ `service_role`; trình duyệt không đọc Supabase trực tiếp (trừ Supabase Auth cho CTV).

- **Khách cá nhân:** `portal_accounts` (một mã truy cập/username, hash scrypt, `auth_version`, locked/revoked, `access_expires_at`), `portal_sessions` (chỉ hash token), `portal_access_links` (Phase 1, chờ migration live), `portal_backups`, `portal_rate_events`. Admin có thêm `portal_admin_code_vault` (bản mã đã mã hóa để xem lại; chỉ có khi admin cấp/đổi mã).
- **Shop web:** `shop_orders` (mã `LS`+12 hex, `track_hash`, `client_request_id` unique chống gửi lặp, product trial/year/lifetime, giá CHECK cứng 0/20.000/45.000, state pending/paid/processing/review/completed/cancelled, `customer_claimed`, `purchase_intent_id` trỏ D1 không FK; **chưa có `seller_id`/`channel`**), `shop_trial_claims` (một trial/username vĩnh viễn), `shop_deliveries` (mã giao đã mã hóa AES-GCM khóa theo tracking hash), `shop_trial_network` (IP/khu vực lúc tạo trial, chỉ admin). Shop công khai đang đóng tạo đơn mới; đơn cũ vẫn tra cứu/giao lại được.
- **CTV:** `partner_profiles` (Supabase Auth email, role pending/ctv/suspended, `daily_limit` mặc định 20), `partner_sessions` (kèm `selected_account_id` để sửa hộ), `partner_grants` (partner+account, source trial/exception; hiện nhiều CTV chồng chéo được), `partner_trials` (request_id unique theo CTV, username unique toàn cục, state processing/review/completed, mã sealed), `account_activity` (nhật ký theo username, actor customer/ctv/admin/system, outcome pending/done/unknown), `partner_audit` (tạo nhưng không dùng).
- **Admin (Cloudflare D1):** `admin_connection` (kết nối Supabase + khóa Locket mã hóa, owner đầu tiên), `admin_audit`, `purchase_intents` (unique một intent đang mở cho actor+username; state prepared/processing/pending/accepted/unknown), `ai_keys/ai_key_members` + bảng usage legacy đã ẩn số. Admin nói chuyện với Supabase qua REST service role và provider bằng khóa đã niêm phong trong D1; web khách dùng env `SUPABASE_*` + `LOCKET_API_KEY` trên Vercel. Hai app dùng chung một Supabase project.
- **Idempotency/mơ hồ ("Cần kiểm tra"):** mẫu chung đã chín — ghi claim/intent bền **trước** POST provider; POST đúng một lần; timeout/202/kết quả không rõ → `review`/`unknown`, **không tự gửi lại**; đối chiếu bằng đọc lại tài khoản (owned/active/hạn/gói) rồi mới giao mã/link; receipt kiểm lại hash/khóa/thu hồi/hạn trước khi hiện mã+DNS. Nhãn hiển thị đã thống nhất "Cần kiểm tra" ở Phase 1 cho trạng thái mơ hồ. Đoạn text giao khách dùng chung `deliveryText` (username, gói, hạn Gold, hạn web, link quản lý, mã, DNS) — bot tái dùng đúng đoạn này thay vì tự chế format.
- **Nhãn nguồn:** `web` khi có đơn web, `telegram`/`admin` khi có bằng chứng tương ứng, còn lại "Chưa xác định nguồn". Không suy diễn nguồn từ việc vắng đơn.

### 4.2. Phase 3 đang thay đổi song song (chỉ đọc)

Tại thời điểm khảo sát, `phase3/customer/src` trùng `phase2/customer/src`; khác biệt nằm ở admin: `phase3/admin/lib/admin/partners.ts` và ba draft migration trong `phase3/admin/supabase-migrations-draft/` (chưa chạy, chờ chủ web duyệt + sao lưu):

- `202612160002_partner_approval_metadata.sql`: thêm `approved_by/approved_at/status_reason` cho `partner_profiles`; code admin suy giảm êm khi cột chưa có.
- `202612160003_partner_grant_primary_owner.sql`: khái niệm **chủ quản lý chính duy nhất** mỗi username (`partner_grants.is_primary/granted_by/revoked_at`, unique index một primary đang hiệu lực, backfill ưu tiên grant trial sớm nhất). Trước migration, admin suy ra primary là grant trial sớm nhất; grant ngoại lệ không tự thành primary. Code Phase 3 thêm `grant-preview` + bắt buộc `expectedPrimaryPartnerId` khi giao quyền (chống giao mù khi chủ đã đổi), kiểm role CTV đã duyệt, thu hồi không tự chuyển chủ.
- `202612160004_shop_orders_seller_id.sql`: thêm `shop_orders.seller_id` nullable FK `partner_profiles`, không backfill; code hiện chưa đọc/ghi.

Ý nghĩa cho bot: mô hình sở hữu đang tiến tới "một chủ chính + quản lý ngoại lệ". Gắn kết Zalo phải tôn trọng mô hình này: khách tự quản lý qua gắn kết của chính họ là đường chính; CTV/admin sửa hộ vẫn qua grant/intent hiện hữu; bot không tạo một loại quyền sở hữu thứ hai chồng lên `partner_grants`.

### 4.3. Chỗ gắn nguồn Zalo + Zalo user ID (đề xuất điểm nối, chưa làm)

- **Bảng gắn kết mới** (tên gợi ý `zalo_links`): Zalo user ID (khóa duy nhất phía Zalo), `portal_accounts.id`, thời điểm gắn, cách chứng minh (mã truy cập/link/mã đơn), trạng thái thu hồi. Một Zalo user ID gắn tối đa một username đang hiệu lực tại một thời điểm (hoặc nhiều nếu chủ web chốt cho phép — cần quyết định); một username có thể có nhiều Zalo user ID hay không cũng cần chốt. Gắn kết chỉ tạo sau chứng minh sở hữu phía server; đổi mã/thu hồi quyền khách nên xét thu hồi gắn kết như link quản lý.
- **Nguồn đơn:** thêm `channel='zalo'` (+ Zalo user ID tham chiếu) vào đơn/intent tạo qua bot theo cùng mẫu `seller_id` nullable của Phase 3 — không suy diễn, chỉ ghi khi bot thật sự tạo. Đơn trial qua bot phải dùng **cùng claim chống lặp** (`shop_trial_claims`/`partner_trials` unique username) để khách không trial hai lần qua hai kênh; cần chốt trial qua bot tính vào quota nào (quota CTV không áp dụng cho khách tự phục vụ; cần hạn mức chống lạm dụng riêng theo Zalo user ID/IP/thiết bị — hiện `shop_trial_network` chỉ ghi IP web).
- **Hàng đợi lệnh/sự kiện:** bảng hàng đợi phía server (Supabase) cho hai chiều: sự kiện tin vào từ Termux đẩy lên, lệnh gửi tin từ server xuống Termux poll về, mỗi mục có idempotency key + trạng thái + hạn. Đây cũng là nơi ghi heartbeat/trạng thái listener cho admin xem (mục 5.2).
- **Nhật ký:** ghi `account_activity` với actor mới (vd `zalo`) hoặc actor `customer` kèm metadata kênh — cần chốt để không phá enum hiện tại (`customer/ctv/admin/system`); không ghi nội dung ghi chú riêng/token/mã vào nhật ký.
- **Thông báo chủ web:** đơn mới/cần kiểm tra/listener chết gửi tới Zalo riêng của chủ web qua chính bot (cần Zalo user ID của chủ web — mục 7) và/hoặc hiện trong admin; không nhắn khách thật khi kiểm thử.

---

## 5. Hạ tầng: Termux trên điện thoại (host đã chốt)

### 5.1. Mẫu vận hành đã có

Chủ web đã chạy server Node trên Termux cho hinariii: cài Termux từ F-Droid, `pkg install nodejs ffmpeg -y`, vào thư mục repo, `npm start`, mở `localhost:3000` trên cùng điện thoại; server chỉ nghe `127.0.0.1`, phải giữ Termux hoạt động trong lúc xuất, tốn pin/dung lượng (`~/workspace/hinariii-termux/TERMUX-fixed-draft.md`). Bot Zalo dùng cùng mẫu "điện thoại là máy chạy Node", nhưng khác ở chỗ phải chạy **liên tục nền** chứ không chỉ lúc chủ web bấm xuất — đó là phần khó nhất của phương án này.

### 5.2. Kiến trúc outbound-only (bắt buộc)

Điện thoại sau NAT, IP thay đổi, không mở cổng inbound, không webhook vào điện thoại. Mọi kết nối đều do điện thoại chủ động mở ra:

1. **Zalo:** listener WebSocket outbound của `zca-js` + HTTPS outbound khi gửi tin/upload.
2. **Server của mình:** điện thoại poll hàng đợi lệnh đã xác thực trên server (HTTPS, chu kỳ ngắn có backoff khi lỗi), đẩy sự kiện tin vào + heartbeat/trạng thái lên cùng kênh. Lệnh gửi tin (kể cả thông báo cho chủ web, QR đăng nhập) đi qua hàng đợi này; mỗi lệnh có idempotency key để poll trùng không gửi hai lần, có hạn hết hiệu lực để lệnh cũ không bắn muộn gây hiểu lầm.
3. **Không đặt bí mật nghiệp vụ trên điện thoại:** master key provider, service role Supabase, khóa vault **không** nằm trên Termux. Điện thoại chỉ giữ: credentials phiên Zalo (cookie/imei/userAgent) và một token riêng cho hàng đợi (phạm vi hẹp: chỉ đọc lệnh của bot + ghi sự kiện/heartbeat, thu hồi được từ admin). Mất điện thoại/token hàng đợi không lộ master key; mất credentials Zalo thì thu hồi phiên phía Zalo + quét QR lại.
4. **Quyết định nghiệp vụ ở server:** xác minh sở hữu, cấp trial, cá nhân hóa, rate limit, đối chiếu "Cần kiểm tra" đều chạy phía Vercel/Cloudflare/Supabase như hiện tại. Termux là "tai nghe + miệng nói", không phải nơi chứa logic tiền/gói.

### 5.3. QR đăng nhập gửi tới admin đã xác thực

- Khi cần đăng nhập/quét lại, listener gọi `loginQR({qrPath}, callback)`; callback báo QR đã tạo → điện thoại đẩy ảnh QR (base64) lên server qua kênh outbound đã xác thực → admin (sau Cloudflare Access, một email chủ web) hiển thị QR kèm hạn ngắn → chủ web quét bằng app Zalo của **tài khoản bot phụ** trên điện thoại. QR hết hạn/thay mới thì đẩy bản mới, bản cũ vô hiệu.
- Không gửi QR qua chat công khai, không lưu QR lâu dài phía server (xóa sau khi quét/hết hạn), không ghi QR vào log. Trạng thái đăng nhập (đang chờ quét/đã quét/bị từ chối/hết hạn) báo ngược qua heartbeat để admin hiện đúng.
- Lưu ý thực tế: quét QR Zalo Web thường cần một thiết bị khác hiển thị QR hoặc mở ảnh QR trên cùng máy rồi quét bằng app — chủ web cần thử quy trình này với tài khoản phụ trước khi hứa với khách; nếu cùng một điện thoại vừa chạy Termux vừa là máy quét, mở admin trên trình duyệt cùng máy để hiện QR rồi chuyển sang app Zalo quét là đường khả thi cần kiểm chứng thật.

### 5.4. File phiên trên điện thoại

- Credentials (`cookie`, `imei`, `userAgent`) lưu trong thư mục riêng của bot trong home Termux (không phải thư mục chia sẻ Android), quyền file chỉ chủ đọc/ghi, **không bao giờ vào Git**, không sao lưu lên cloud tùy tiện, không gửi qua chat. `.gitignore` của repo bot phải chặn thư mục phiên/QR/log ngay từ đầu.
- Ghi file nguyên tử (ghi tạm + rename) để mất điện giữa chừng không hỏng phiên; sau mỗi lần đăng nhập thành công cập nhật credentials mới nhất từ `getContext()`.
- Token hàng đợi lưu cùng mức bảo vệ; tách file với credentials Zalo để thu hồi độc lập.

### 5.5. Độ tin cậy: giới hạn thật của điện thoại

Không hứa online 24/7. Các lớp Android giết tiến trình nền đã được ghi nhận rộng rãi; biện pháp giảm thiểu gồm:

- `termux-wake-lock` giữ CPU thức khi màn hình tắt (thông báo thường trực của Termux); thả bằng `termux-wake-unlock` khi dừng bot.
- Tắt tối ưu pin cho Termux (và Termux:Boot/Termux:API nếu dùng): Cài đặt → Ứng dụng → Termux → Pin → Không hạn chế (đường dẫn tùy hãng máy; Samsung/Xiaomi/Oppo có thêm danh sách ngủ/autostart riêng phải gỡ Termux khỏi đó).
- Không vuốt tắt Termux khỏi màn hình ứng dụng gần đây; khóa thẻ Termux nếu máy hỗ trợ.
- **Termux:Boot** (cài cùng nguồn F-Droid, mở một lần để đăng ký) + script `~/.termux/boot/` chạy `termux-wake-lock` rồi khởi động bot sau khi máy khởi động lại. Script phải idempotent (không chạy hai listener — hai listener cùng tài khoản sẽ đá nhau).
- Supervisor trong bot: tự reconnect WebSocket với backoff, keepalive, ghi heartbeat đều lên server; admin hiện "listener sống/chết từ lúc nào" và cảnh báo khi heartbeat quá hạn. Tin khách gửi lúc bot chết: Zalo giữ tin trong hộp thư tài khoản bot, nhưng bot chỉ xử lý khi sống lại — cần cơ chế quét tin chưa xử lý lúc khởi động nếu thư viện hỗ trợ, hoặc chấp nhận trả lời muộn và nói rõ giờ hoạt động. Điểm này **chưa xác minh** với `zca-js` trong khảo sát (không đăng nhập thật).
- Pin/nhiệt/mạng: cắm sạc khi chạy dài, Wi-Fi ổn định; mất mạng/đổi mạng làm WebSocket đứt — reconnect phải chịu được. Điện thoại hỏng/hết pin/mất máy = bot dừng tới khi chủ web can thiệp; hàng đợi phía server giữ lệnh chưa gửi và hết hạn an toàn thay vì gửi dồn khi sống lại.
- Android 12+ "phantom process killer" và trình quản lý pin của hãng có thể vẫn giết Termux dù đã wake-lock; tắt qua ADB là biện pháp nâng cao, không đặt làm yêu cầu mặc định cho chủ web.

### 5.6. Yêu cầu chạy Termux cụ thể (khi triển khai)

1. Termux bản F-Droid (không dùng bản Play Store đã cũ), Termux:Boot cùng nguồn nếu muốn tự khởi động.
2. `pkg install nodejs` (kiểm tra `node -v` ≥18; ghi lại version thật của máy), không cần `ffmpeg` cho bot trừ khi xử lý media nặng — tránh cài thừa.
3. Repo bot clone về home Termux; `npm install` với version `zca-js` đã ghim; kiểm tra không có bước build native nào chạy (nếu `ws` cố build phần tùy chọn và lỗi, cấu hình bỏ qua — kiểm chứng lúc cài thật).
4. `imageMetadataGetter` thuần JS, không `sharp`.
5. Biến môi trường/file cấu hình trên máy: địa chỉ server hàng đợi, token hàng đợi, đường dẫn thư mục phiên — không chứa master key/service role.
6. Lệnh chạy một dòng cho chủ web (cùng phong cách hinariii): vào thư mục bot, `npm start`; script tự wake-lock hoặc hướng dẫn chạy `termux-wake-lock` trước. Log xoay vòng, không ghi nội dung tin khách/mã/QR vào log.
7. Kiểm tra sau cài: quét QR tài khoản phụ, gửi/nhận tin riêng với tài khoản thử của chủ web, tắt màn hình 30 phút xem heartbeat, khởi động lại máy xem Termux:Boot, mở Zalo Web bằng tài khoản bot để xác nhận listener bị đá và cảnh báo hoạt động. Chưa làm các kiểm tra này thì không tuyên bố bot chạy nền ổn định.

### 5.7. VPS — chỉ là dự phòng

Nếu điện thoại không giữ nổi listener (bị giết nền liên tục, pin/mạng không ổn), phương án dự phòng là một VPS nhỏ chạy cùng code Node outbound-only (không đổi kiến trúc hàng đợi). Chi phí VPS nhỏ thường ở mức vài USD/tháng tùy nhà cung cấp/khu vực — **chưa khảo sát giá cụ thể trong đợt này vì host đã chốt là Termux**; khi cần chuyển sẽ khảo sát riêng, không hứa miễn phí 24/7. Ưu điểm VPS: online ổn định, không phụ thuộc pin; nhược điểm: tốn phí đều, thêm một máy phải bảo trì/bảo mật credentials Zalo. Quyết định chuyển chỉ khi số liệu heartbeat cho thấy Termux không đạt.

---

## 6. Hướng dẫn cài Gold/DNS hiện có

**Đã có nội dung hướng dẫn iPhone/iPad trong repo, lấy từ `/guides` của provider và đã lọc bỏ HTML bot/giá đại lý/XP:**

- `phase2/customer/src/data/api-reference.json` mục `guides` (phục vụ qua `/api/studio/guides` sau đăng nhập) và bản rút gọn trong `config/api-contract.verified.json` mục `guides`:
  - "Cài đặt DNS" 5 bước: mở link `dns_url` (.mobileconfig) bằng Safari trên iPhone/iPad → Cho phép tải hồ sơ; gỡ hồ sơ DNS cũ/khác + tắt VPN; Cài đặt → Đã tải về hồ sơ (hoặc Cài đặt chung → Quản lý VPN & Thiết bị) → Cài đặt Locket Gold; Cài đặt → Cài đặt chung → Giới thiệu → Cài đặt tin cậy chứng nhận → bật tin cậy Locket Private CA; vuốt đóng hẳn Locket (và YouTube) rồi mở lại.
  - "Xử lý sự cố": mất Gold/không thấy Filter AI/không quay 60s → tắt VPN, gỡ DNS khác, bật tin cậy CA, đóng app mở lại hoặc đăng xuất/đăng nhập lại; đổi Note/khung/Widget chưa hiện → đóng hẳn app mở lại; link DNS lộ → liên hệ hina đổi hồ sơ.
  - "AI HD": tạo tài khoản Cloudflare, tạo khóa Workers AI, sao chép Account ID + Token, nhập vào AI HD (bản contract chi tiết hơn: dash.cloudflare.com, AI → Workers AI → Use REST API → Create a Workers AI API Token).
  - "YouTube": mô tả quyền lợi tặng kèm trong cùng file DNS, không cài IPA ngoài.
- Nguồn gốc: chủ web cung cấp phản hồi `GET /docs`, `/presets`, `/guides` ngày 02–03/12/2026; chỉ phần cấu trúc an toàn được đóng gói, tài liệu gốc không công bố (`docs/API-REFERENCE-REVIEW.md`, `docs/SAVE-SUPPORT.md`). `GET /guides` trực tiếp cần master key, bot không gọi thẳng từ điện thoại.
- Đoạn giao khách hiện tại chỉ nói "Mở link DNS để cài hồ sơ trên thiết bị" (`delivery-text.ts`) — bot có thể gửi kèm 5 bước trên sau khi giao DNS, dùng nguyên văn nội dung đã có.

**Còn thiếu / không được bịa:**

- **Không có hướng dẫn Android** cho cài DNS/Gold trong repo (hồ sơ .mobileconfig là của iOS; Android cài bằng cách nào, có hỗ trợ không — UNKNOWN). Bot phải hỏi/hiện đúng theo thiết bị và chuyển chủ web khi khách dùng Android, không tự chế bước.
- Không có nội dung hướng dẫn nào ngoài 4 mục trên (vd gỡ hồ sơ, đổi máy, lỗi từng mã) — phần thiếu phải do chủ web cung cấp/duyệt nội dung, bot chỉ gửi nội dung đã duyệt lưu phía server/admin, không tự sinh bước cài đặt/DNS/link.
- Tên hồ sơ/chứng nhận trong bước hướng dẫn ("Locket Gold", "Locket Private CA") lấy nguyên từ guides provider; nếu provider đổi tên, phải cập nhật nội dung đã duyệt, bot không tự sửa.

---

## 7. Blocker và quyết định cần chủ web

### 7.1. Thiếu thông tin kỹ thuật (không đoán)

1. Version npm `zca-js` mới nhất tại ngày cài + kiểm chứng cài trên Termux của chủ web không cần build native; `node -v` thật trên máy.
2. Trường định danh người gửi ổn định trong sự kiện tin riêng của `zca-js` (Zalo user ID vs threadId) và hành vi tin đến lúc bot chết (có quét lại được không) — cần một buổi chạy thử tài khoản phụ, không nhắn khách thật.
3. Giới hạn thật khi gửi file/ảnh qua Zalo (dung lượng, định dạng) và khi nhận ảnh khách gửi (URL tải về còn hạn bao lâu).
4. Quota khung thật: 40 (contract) hay 16 = 5/4/3/4 (presets/admin); body JSON ~8,5 KB có còn đúng hiện tại không; canvas nhỏ hơn 1080 có được chấp nhận bền vững không (code web đang bắt 1080×1080).
5. Biểu diễn hạn vĩnh viễn của provider; provider có tôn trọng `Idempotency-Key` của `/orders` không; rotate DNS có vô hiệu hồ sơ đã cài không; schema `ai-key/test`; đơn vị đếm 46 ký tự ghi chú.
6. Trạng thái live: migration access-links đã chạy chưa, các SQL setup nào đã chạy trên Supabase thật, cấu hình email CTV — theo danh sách xác nhận `phase0-inventory.md` mục 7.
7. Hướng dẫn Android cho Gold/DNS (có hay không, nội dung đã duyệt).

### 7.2. Quyết định chỉ chủ web chốt được

1. **Tài khoản Zalo phụ riêng cho bot** (số điện thoại riêng, không dùng số chính, không mở Zalo Web bằng tài khoản này) và chấp nhận rủi ro khóa tài khoản.
2. **Zalo user ID của chủ web** để nhận thông báo đơn/cần kiểm tra/listener chết (lấy từ lần nhắn thử đầu tiên với bot, không cần gửi số điện thoại vào chat).
3. Điện thoại chạy Termux: máy nào, cắm sạc/Wi-Fi thế nào, chấp nhận bot có thể chết khi máy hết pin/bị giết nền; có cài Termux:Boot + tắt tối ưu pin không.
4. Phạm vi bot đợt đầu: chỉ trial 24 giờ + cá nhân hóa cho khách đã xác minh, hay gồm cả bán gói trả phí qua chat (thanh toán/duyệt tiền vận hành thế nào — hiện shop công khai đóng, mua/gia hạn qua liên hệ thủ công/admin).
5. Chính sách trial qua Zalo: tính quota/chống lạm dụng theo gì, username đã trial qua kênh khác có được trial lại không (hiện bị chặn vĩnh viễn bởi unique).
6. Gắn kết Zalo ↔ username: một Zalo gắn mấy username, một username gắn mấy Zalo, cách chứng minh sở hữu chấp nhận (mã truy cập/link/mã đơn), thu hồi khi nào.
7. Nội dung hướng dẫn Gold gửi trong chat: dùng nguyên 5 bước iPhone hiện có không, Android xử lý sao, ai duyệt nội dung mới.
8. Giờ hoạt động/kỳ vọng trả lời khi bot chết (tin nhắn chờ, thông báo bảo trì), và ngưỡng chuyển sang VPS dự phòng.
9. Duyệt mọi thay đổi Supabase (bảng gắn kết, hàng đợi, cột channel) sau sao lưu — không tự chạy migration.

---

## 8. Nguồn

Local (đường dẫn tuyệt đối khi cần tra lại):

- `~/workspace/locket-spec-audit/AUDIT.md`, `~/workspace/locket-spec-audit/notes-provider-data.md`
- `~/workspace/locket-upgrade/reports/phase0-inventory.md`, `phase1-notes.md`, `phase2-notes.md`
- `~/workspace/custom-connectors/custom.caidat/CONNECTOR.md`
- `~/workspace/locket-upgrade/phase2/customer/config/api-contract.verified.json`, `config/retail-catalog.json`, `docs/API-CONTRACT.md`, `docs/API-FEATURES.md`, `docs/FEATURE-MATRIX.md`, `docs/LIMITATIONS.md`, `docs/SHOP.md`, `docs/SHOP-DELIVERY.md`, `docs/partners.md`, `docs/API-REFERENCE-REVIEW.md`, `src/data/api-reference.json`, `src/lib/server/` (operations, upstream, shop-fulfilment, partner-trials, access-link, auth, frame-upload, frame-inspection, studio-input, music-note, bonus-apps, trial-ai, ai-preference), `src/lib/shop/catalog.ts`, `src/lib/delivery-text.ts`, `src/lib/validation.ts`
- `~/workspace/locket-upgrade/phase2/admin/README.md`, `lib/admin/` (shop, partners, customer-kind, server), `docs/MUSIC-NOTE.md`, `docs/QA-KEY-SYNC-CUSTOMER-KINDS.md`
- `~/workspace/locket-upgrade/phase3/admin/lib/admin/partners.ts`, `phase3/admin/supabase-migrations-draft/202612160002*.sql`, `202612160003*.sql`, `202612160004*.sql`
- `~/workspace/hinariii-termux/TERMUX-fixed-draft.md`

Web (truy cập 16/12/2026, chỉ đọc trang công khai):

- https://github.com/RFS-ADRENO/zca-js
- https://github.com/RFS-ADRENO/zca-js/blob/main/examples/echobot.ts
- https://zca-js.tdung.com/
- https://hysenlabs.com/projects/rfs-adreno-zca-js
- https://npm.io/package/@hwqnq/zca-js
- https://github.com/nquangdungg/zapind
- https://github.com/cuongdev/hermes-zalo-plugin
- https://github.com/tinovn/hermes-zalo-plugin/blob/HEAD/README.md
- https://github.com/caochitam/zalo-personal/commit/722da86c1f53f706b3fe88e13e7b64717ddc05e5
- Termux nền/wake-lock/boot: https://github.com/quantumclaw/qclaw/blob/HEAD/docs/INSTALL_ANDROID.md ; https://github.com/ebey317/hermes-android/blob/HEAD/docs/PERMISSIONS.md ; https://www.bigiron.cc/guides/termux-services-that-survive-the-phantom-process-killer

// Gold/DNS guide content, verbatim from
// phase2/customer/src/data/api-reference.json (guides). Inject via bot
// config (`managementGuide` or core `guide`); the bot must never invent
// steps, DNS links or Android instructions. No Android guide exists in
// the repo — that gap is reported, not filled.

export const GUIDE_IPHONE = Object.freeze({
  title: 'Cài Gold trên iPhone / iPad',
  steps: Object.freeze([
    'Bước 1: Mở link cài đặt được cấp cho tài khoản của bạn bằng Safari trên iPhone/iPad. Nếu đúng hồ sơ do dịch vụ cấp, chọn Cho phép để tải hồ sơ.',
    'Bước 2: Kiểm tra máy có đang bật VPN hoặc cấu hình DNS khác gây xung đột hay không. Nếu hướng dẫn của dịch vụ yêu cầu, tạm ngắt cấu hình gây xung đột trong lúc kiểm tra. Không xóa hồ sơ cơ quan, trường học hoặc cấu hình bạn chưa xác định được.',
    'Bước 3: Mở Cài đặt và tìm mục hồ sơ đã tải về. Nếu chưa thấy, mở Cài đặt chung → Quản lý VPN & Thiết bị. Chọn hồ sơ vừa tải, kiểm tra thông tin rồi làm theo yêu cầu cài đặt trên thiết bị. Không gửi mật mã thiết bị cho bot hoặc người khác.',
    'Bước 4: Nếu hồ sơ được cấp yêu cầu tin cậy chứng nhận, mở Cài đặt → Cài đặt chung → Giới thiệu → Cài đặt tin cậy chứng nhận và chỉ thực hiện với đúng chứng nhận đã được xác nhận trong hướng dẫn của dịch vụ. Không bật cho chứng nhận không rõ nguồn.',
    'Bước 5: Đóng hẳn Locket rồi mở lại để kiểm tra Gold. Nếu tài khoản có ứng dụng đi kèm, thực hiện theo hướng dẫn riêng của ứng dụng đó.',
  ]),
});

export const GUIDE_TROUBLESHOOTING = Object.freeze({
  title: 'Xử lý sự cố',
  steps: Object.freeze([
    'Chưa thấy Gold: kiểm tra đúng username, trạng thái gói và hồ sơ đã cài theo hướng dẫn; kiểm tra VPN/DNS/chứng nhận theo bản hướng dẫn đã duyệt, rồi đóng hẳn Locket và mở lại. Nếu vẫn chưa được, liên hệ hỗ trợ.',
    'Thay đổi cá nhân hóa chưa hiển thị: xác nhận thay đổi đã được lưu thành công, tải lại thông tin tài khoản rồi đóng hẳn Locket và mở lại.',
    'Link cài đặt bị lộ: không đăng lại link trong nhóm; liên hệ hỗ trợ hoặc mở chức năng tạo link mới trong bot.',
  ]),
});

export const GUIDE_AI = Object.freeze({
  title: 'Hướng dẫn cấu hình AI',
  steps: Object.freeze([
    'Tạo hoặc đăng nhập tài khoản Cloudflare.',
    'Thực hiện theo hướng dẫn Workers AI đã duyệt trên website để tạo khóa riêng cho đúng tài khoản.',
    'Quay lại trang quản lý, vào mục AI, nhập Account ID và Token trên website rồi lưu. Không gửi các thông tin này qua Zalo.',
  ]),
});

/** Default guide config for the integrator to pass in bot config. */
export const DEFAULT_MANAGEMENT_GUIDE = Object.freeze({
  iphone: GUIDE_IPHONE,
  troubleshooting: GUIDE_TROUBLESHOOTING,
  ai: GUIDE_AI,
  android: null, // missing in repo; do not invent
});

export const ANDROID_GUIDE_MISSING =
  'Locket Gold hiện chỉ hỗ trợ iPhone/iPad, chưa hỗ trợ Android. ' +
  'Bạn dùng iPhone/iPad để cài nhé, hoặc gõ "hỗ trợ" để admin tư vấn thêm.';

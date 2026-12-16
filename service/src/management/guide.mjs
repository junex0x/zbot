// Gold/DNS guide content, verbatim from
// phase2/customer/src/data/api-reference.json (guides). Inject via bot
// config (`managementGuide` or core `guide`); the bot must never invent
// steps, DNS links or Android instructions. No Android guide exists in
// the repo — that gap is reported, not filled.

export const GUIDE_IPHONE = Object.freeze({
  title: 'Cài đặt DNS',
  steps: Object.freeze([
    'Bước 1: Mở link dns_url (.mobileconfig) bằng trình duyệt Safari trên iPhone/iPad -> bấm Cho phép tải hồ sơ.',
    'Bước 2: Gỡ sạch các hồ sơ DNS cũ/khác đang có trên máy và tắt hẳn VPN.',
    'Bước 3: Vào Cài đặt -> Đã tải về hồ sơ (hoặc Cài đặt chung -> Quản lý VPN & Thiết bị) -> Cài đặt Locket Gold.',
    'Bước 4: Vào Cài đặt -> Cài đặt chung -> Giới thiệu -> Cài đặt tin cậy chứng nhận -> BẬT công tắc tin cậy Locket Private CA.',
    'Bước 5: Vuốt đóng hẳn ứng dụng Locket (và YouTube) rồi mở lại để nhận trọn bộ tính năng.',
  ]),
});

export const GUIDE_TROUBLESHOOTING = Object.freeze({
  title: 'Xử lý sự cố',
  steps: Object.freeze([
    'Mất Locket Gold / không thấy Filter AI / không quay được 60s: Kiểm tra đã TẮT VPN, gỡ các DNS khác (AdGuard/NextDNS/1.1.1.1), bật tin cậy Locket Private CA, sau đó đóng hẳn app mở lại hoặc Đăng xuất -> Đăng nhập lại Locket.',
    'Đổi Note / Khung riêng / Sinh nhật / Ngày yêu / Widget chưa hiện: Vuốt đóng hẳn app Locket rồi mở lại để tải cấu hình mới.',
    'Nếu link DNS bị lộ, liên hệ hina để được đổi hồ sơ.',
  ]),
});

export const GUIDE_AI = Object.freeze({
  title: 'AI HD',
  steps: Object.freeze([
    'Tạo hoặc đăng nhập tài khoản Cloudflare.',
    'Mở Workers AI và tạo khóa riêng cho đúng tài khoản.',
    'Sao chép ID tài khoản và Token vừa tạo.',
    'Quay lại AI HD, nhập hai thông tin rồi nhấn Lưu.',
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
  'Hiện chưa có hướng dẫn cài Gold cho Android trong hệ thống nên mình không tự gửi các bước cài đặt. ' +
  'Bạn gõ "hỗ trợ" để admin hướng dẫn trực tiếp nhé.';

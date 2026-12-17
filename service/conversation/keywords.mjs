// Shared keyword shortcuts. Purchase-only bot (owner 2026-12-17): only
// buying/install/AI-key/account keywords remain. Personalization
// (notes/frames/widget/reaction/streak/music/bonus/gold date) happens on
// the website, so those keywords intentionally do not exist here.
// Input is normalized (no diacritics) before lookup.
export const GROUP_KEYWORDS = {
  'dns': 'dns', 'cai dns': 'dns', 'ho so cai': 'dns', 'ho so cai gold': 'dns', 'link cai': 'dns',
  'ai': 'ai', 'khoa ai': 'ai', 'cai ai': 'ai', 'filter ai': 'ai',
  'ma truy cap': 'access-code', 'xem ma': 'access-code', 'ma dang nhap': 'access-code',
  'huong dan': 'guide', 'cai gold': 'guide', 'cach cai': 'guide', 'huong dan cai': 'guide',
  'thong tin': 'account', 'tai khoan': 'account', 'thong tin tai khoan': 'account',
  'han dung': 'account', 'het han': 'account',
};
export const GROUP_KEYWORD_LABEL = {
  dns: 'dns', ai: 'ai', 'access-code': 'mã truy cập',
  guide: 'hướng dẫn', account: 'thông tin',
};

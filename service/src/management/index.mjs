// In-bot Locket management module. See docs/MANAGEMENT.md.
export { ManagementHandler, MANAGEMENT_GROUPS } from './handler.mjs';
export { MockManagementBackend, HttpManagementBackend, ManagementBackendError, MANAGEMENT_METHODS } from './backend-client.mjs';
export {
  validateNoteText, parseDateVN, formatDateVN, formatTimeVN,
  validatePreferenceField, inspectPng, validateFrameImage,
  validatePreviewImage, validateAttachmentUrl, frameBodyBytes,
  validateEmojiSet, validateMusicFile, NOTE_THEMES, noteThemeLabel,
  MUSIC_UPLOAD_MAX_BYTES,
  NOTE_MAX_COUNT, NOTE_MAX_CHARS, FRAME_BODY_LIMIT_BYTES,
} from './validate.mjs';
export {
  GUIDE_IPHONE, GUIDE_TROUBLESHOOTING, GUIDE_AI,
  DEFAULT_MANAGEMENT_GUIDE, ANDROID_GUIDE_MISSING,
} from './guide.mjs';

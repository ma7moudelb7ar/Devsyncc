export const S3_DISK = Symbol('DEVSYNC_S3_DISK');
export const IMAGE_MAX_BYTES = 2 * 1024 * 1024;
export const IMAGE_MAX_BATCH = 5;
export const IMAGE_EXTENSIONS = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
} as const;

export const s3ErrorMessages = {
  S3_INVALID_KEY: 'Invalid storage key',
  S3_INVALID_URL: 'URL does not belong to application storage',
  S3_INVALID_OPTIONS: 'Invalid storage options',
  S3_FILE_NOT_FOUND: 'Stored file was not found',
  S3_OPERATION_FAILED: 'Storage operation failed',
  S3_UPLOAD_ROLLBACK_FAILED: 'Upload failed and cleanup could not be completed',
  IMAGE_INVALID: 'Image must be JPG, PNG or WebP',
  IMAGE_TOO_LARGE: 'Image must be no larger than 2 MB',
  TOO_MANY_IMAGES: 'You can upload up to 5 images',
} as const;

export class S3ServiceError extends Error {
  constructor(readonly code: keyof typeof s3ErrorMessages) {
    super(s3ErrorMessages[code]);
    this.name = 'S3ServiceError';
  }
}

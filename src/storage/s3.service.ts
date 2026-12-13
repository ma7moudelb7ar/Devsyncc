import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  detectContentType,
  StorageDisk,
  StorageFileNotFoundError,
  StorageInvalidKeyError,
  type StorageBody,
  type StorageGetOptions,
  type StorageListOptions,
  type StoragePutOptions,
  type StorageWriteResult,
} from '@nestjs/storage';
import { randomUUID } from 'node:crypto';
import {
  IMAGE_EXTENSIONS,
  IMAGE_MAX_BATCH,
  IMAGE_MAX_BYTES,
  S3_DISK,
} from './s3.constants.js';
import { S3ServiceError } from './s3.errors.js';

export interface UploadFileInput extends Omit<
  StoragePutOptions,
  'contentType'
> {
  body: StorageBody;
  contentType: string;
  folder?: string;
  extension?: string;
}
export interface UploadedFile extends StorageWriteResult {
  url: string;
}
export interface ImageFile {
  buffer: Buffer;
  mimetype?: string;
}
export interface SignedUploadInput {
  folder?: string;
  extension?: string;
  contentType: string;
  contentLength: number;
  expiresInSeconds?: number;
}

/** Internal application service. Feature controllers must enforce ownership. */
@Injectable()
export class S3Service {
  private readonly logger = new Logger(S3Service.name);
  constructor(@Inject(S3_DISK) private readonly disk: StorageDisk) {}

  createKey(folder = 'files', extension?: string): string {
    this.assertKey(folder);
    if (
      extension !== undefined &&
      (typeof extension !== 'string' || !/^[a-zA-Z0-9]{1,10}$/.test(extension))
    )
      throw new S3ServiceError('S3_INVALID_OPTIONS');
    const key = `${folder}/${randomUUID()}${extension ? `.${extension.toLowerCase()}` : ''}`;
    this.assertKey(key);
    return key;
  }

  async uploadFile(input: UploadFileInput): Promise<UploadedFile> {
    const { body, folder, extension, ...options } = input;
    this.assertContentType(options.contentType);
    const key = this.createKey(folder, extension);
    // Validate URL configuration before any write, so a URL failure cannot orphan an upload.
    const url = this.getPublicUrl(key);
    const stored = await this.perform(() => this.disk.put(key, body, options));
    return { ...stored, url };
  }
  /** Internal, server-generated keys only. Used with a durable upload journal. */
  async putFile(
    key: string,
    input: Omit<UploadFileInput, 'folder' | 'extension'>,
  ): Promise<UploadedFile> {
    this.assertKey(key);
    this.assertContentType(input.contentType);
    const url = this.getPublicUrl(key);
    const { body, ...options } = input;
    return {
      ...(await this.perform(() => this.disk.put(key, body, options))),
      url,
    };
  }

  async uploadFiles(
    files: readonly UploadFileInput[],
  ): Promise<UploadedFile[]> {
    if (files.length > 100) throw new S3ServiceError('S3_INVALID_OPTIONS');
    // Validate every input before writing the first object.
    for (const file of files) {
      this.assertContentType(file.contentType);
      this.createKey(file.folder, file.extension);
    }
    const uploaded: UploadedFile[] = [];
    try {
      for (const file of files) uploaded.push(await this.uploadFile(file));
      return uploaded;
    } catch (error) {
      if (uploaded.length) {
        try {
          await this.deleteFiles(uploaded.map((file) => file.key));
        } catch {
          this.logger.error(
            'Storage upload rollback failed; orphan cleanup is required.',
          );
          throw new S3ServiceError('S3_UPLOAD_ROLLBACK_FAILED');
        }
      }
      throw error;
    }
  }

  async uploadImage(file: ImageFile, folder = 'images'): Promise<UploadedFile> {
    return this.uploadFile(this.imageInput(file, folder));
  }

  async uploadImages(
    files: readonly ImageFile[],
    folder = 'images',
  ): Promise<UploadedFile[]> {
    if (files.length > IMAGE_MAX_BATCH)
      throw new S3ServiceError('TOO_MANY_IMAGES');
    return this.uploadFiles(files.map((file) => this.imageInput(file, folder)));
  }

  getPublicUrl(key: string): string {
    this.assertKey(key);
    try {
      return this.disk.url(key);
    } catch {
      throw new S3ServiceError('S3_INVALID_URL');
    }
  }

  /** Accepts public URLs produced by this service, never arbitrary bucket URLs. */
  getKeyFromUrl(value: string): string {
    try {
      const url = new URL(value);
      const marker = 'devsync-url-marker';
      const sample = new URL(this.getPublicUrl(marker));
      const prefix = sample.pathname.slice(0, -marker.length);
      if (
        url.origin !== sample.origin ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        !url.pathname.startsWith(prefix)
      )
        throw new Error();
      const key = decodeURIComponent(url.pathname.slice(prefix.length));
      this.assertKey(key);
      if (this.getPublicUrl(key) !== url.toString()) throw new Error();
      return key;
    } catch {
      throw new S3ServiceError('S3_INVALID_URL');
    }
  }

  async getFile(key: string, options?: StorageGetOptions) {
    this.assertKey(key);
    return this.perform(() => this.disk.get(key, options));
  }

  async getFileBuffer(key: string) {
    this.assertKey(key);
    return this.perform(() => this.disk.getBuffer(key));
  }

  async getFileMetadata(key: string) {
    this.assertKey(key);
    return this.perform(() => this.disk.stat(key));
  }

  async fileExists(key: string) {
    this.assertKey(key);
    return this.perform(() => this.disk.exists(key));
  }

  async deleteFile(key: string): Promise<void> {
    return this.deleteFiles([key]);
  }

  async deleteFiles(keys: readonly string[]): Promise<void> {
    for (const key of keys) this.assertKey(key);
    return this.perform(() => this.disk.delete([...new Set(keys)]));
  }

  async listFiles(options: StorageListOptions = {}) {
    if (options.prefix)
      this.assertKey(
        options.prefix.endsWith('/')
          ? options.prefix.slice(0, -1)
          : options.prefix,
      );
    if (
      options.limit !== undefined &&
      (!Number.isInteger(options.limit) ||
        options.limit < 1 ||
        options.limit > 1000)
    )
      throw new S3ServiceError('S3_INVALID_OPTIONS');
    return this.perform(() => this.disk.list(options));
  }

  async copyFile(from: string, to: string): Promise<UploadedFile> {
    this.assertKey(from);
    this.assertKey(to);
    const url = this.getPublicUrl(to);
    return { ...(await this.perform(() => this.disk.copy(from, to))), url };
  }

  async moveFile(from: string, to: string): Promise<UploadedFile> {
    this.assertKey(from);
    this.assertKey(to);
    const url = this.getPublicUrl(to);
    return { ...(await this.perform(() => this.disk.move(from, to))), url };
  }

  async getSignedDownloadUrl(
    key: string,
    options: { expiresInSeconds?: number; filename?: string } = {},
  ) {
    this.assertKey(key);
    const expiresIn = this.expiry(options.expiresInSeconds);
    return this.perform(() =>
      this.disk.signedUrl(key, { expiresIn, filename: options.filename }),
    );
  }

  async getSignedUploadUrl(input: SignedUploadInput) {
    this.assertContentType(input.contentType);
    if (!Number.isSafeInteger(input.contentLength) || input.contentLength <= 0)
      throw new S3ServiceError('S3_INVALID_OPTIONS');
    const expiresIn = this.expiry(input.expiresInSeconds);
    const key = this.createKey(input.folder ?? 'incoming', input.extension);
    const signed = await this.perform(() =>
      this.disk.signedUpload(key, {
        contentType: input.contentType,
        contentLength: input.contentLength,
        expiresIn,
      }),
    );
    return { key, ...signed };
  }

  private imageInput(file: ImageFile, folder: string): UploadFileInput {
    if (!Buffer.isBuffer(file.buffer) || !file.buffer.length)
      throw new S3ServiceError('IMAGE_INVALID');
    if (file.buffer.length > IMAGE_MAX_BYTES)
      throw new S3ServiceError('IMAGE_TOO_LARGE');
    const detected = detectContentType(file.buffer);
    if (!detected || !Object.hasOwn(IMAGE_EXTENSIONS, detected))
      throw new S3ServiceError('IMAGE_INVALID');
    if (file.mimetype && file.mimetype !== detected)
      throw new S3ServiceError('IMAGE_INVALID');
    return {
      body: file.buffer,
      folder,
      extension: IMAGE_EXTENSIONS[detected as keyof typeof IMAGE_EXTENSIONS],
      contentType: detected,
      contentLength: file.buffer.length,
      // User images can be replaced/deleted; do not keep old copies in shared caches.
      cacheControl: 'no-store',
    };
  }

  private assertKey(key: string) {
    // Generated ASCII keys leave room for the configured application prefix
    // within S3's 1024-byte limit. Paths are never normalized or decoded.
    if (
      typeof key !== 'string' ||
      key.length > 800 ||
      !/^[A-Za-z0-9._/-]+$/.test(key) ||
      key.split('/').some((part) => !part || part === '.' || part === '..')
    )
      throw new S3ServiceError('S3_INVALID_KEY');
  }

  private assertContentType(value: string) {
    if (
      typeof value !== 'string' ||
      !/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(value)
    )
      throw new S3ServiceError('S3_INVALID_OPTIONS');
  }

  private expiry(seconds = 300) {
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 3600)
      throw new S3ServiceError('S3_INVALID_OPTIONS');
    return seconds * 1000; // Nest Storage durations are milliseconds.
  }

  private async perform<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof StorageFileNotFoundError)
        throw new S3ServiceError('S3_FILE_NOT_FOUND');
      if (error instanceof StorageInvalidKeyError)
        throw new S3ServiceError('S3_INVALID_KEY');
      // No raw errors/causes: they may contain signed URLs, keys or credentials.
      throw new S3ServiceError('S3_OPERATION_FAILED');
    }
  }
}

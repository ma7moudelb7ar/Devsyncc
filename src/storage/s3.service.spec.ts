import { Logger } from '@nestjs/common';
import { InMemoryDisk } from '@nestjs/storage';
import { IMAGE_MAX_BYTES } from './s3.constants.js';
import { S3Service } from './s3.service.js';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const image = () => ({ buffer: PNG, mimetype: 'image/png' });

describe('S3Service (isolated storage)', () => {
  let disk: InMemoryDisk;
  let service: S3Service;
  beforeEach(() => {
    disk = new InMemoryDisk({
      publicUrl: 'https://media.example.com/dev-sync',
      signedUrls: {
        baseUrl: 'https://api.example.com/files',
        keys: ['test-only-signing-key-at-least-32-bytes'],
      },
    });
    service = new S3Service(disk);
  });
  afterEach(() => vi.restoreAllMocks());

  it('uploads an image under a generated key and reads its data and metadata back', async () => {
    const uploaded = await service.uploadImage(
      image(),
      'developers/user-1/avatar',
    );
    expect(uploaded).toMatchObject({
      contentType: 'image/png',
      size: PNG.length,
    });
    expect(uploaded.key).toMatch(
      /^developers\/user-1\/avatar\/[a-f0-9-]{36}\.png$/,
    );
    expect(uploaded.url).toBe(
      `https://media.example.com/dev-sync/${uploaded.key}`,
    );
    expect(await service.getFileBuffer(uploaded.key)).toEqual(PNG);
    expect(await service.getFileMetadata(uploaded.key)).toMatchObject({
      cacheControl: 'no-store',
    });
    expect(await service.fileExists(uploaded.key)).toBe(true);
    const stream = await service.getFile(uploaded.key, {
      range: { start: 0, end: 3 },
    });
    const chunks: Buffer[] = [];
    for await (const chunk of stream.body) chunks.push(Buffer.from(chunk));
    expect(Buffer.concat(chunks)).toEqual(PNG.subarray(0, 4));
  });

  it('uploads arbitrary files with explicit types and unique names without overwriting existing objects', async () => {
    const input = {
      body: 'hello',
      contentType: 'text/plain',
      folder: 'references',
      extension: 'TXT',
    };
    const first = await service.uploadFile(input);
    const second = await service.uploadFile(input);
    expect(first.key).not.toBe(second.key);
    expect(first.key).toMatch(/\.txt$/);
    expect(await service.getFileBuffer(first.key)).toEqual(
      Buffer.from('hello'),
    );
  });

  it.each([
    {
      buffer: Buffer.from('<svg><script>unsafe</script></svg>'),
      mimetype: 'image/png',
    },
    { buffer: PNG, mimetype: 'image/jpeg' },
    { buffer: Buffer.from('GIF89a'), mimetype: 'image/gif' },
    { buffer: Buffer.alloc(0), mimetype: 'image/png' },
  ])(
    'rejects disallowed, forged or empty images before writing: %j',
    async (file) => {
      await expect(service.uploadImage(file)).rejects.toThrow();
      expect(disk.keys()).toEqual([]);
    },
  );

  it('accepts the 2 MiB boundary and rejects larger images', async () => {
    const valid = Buffer.alloc(IMAGE_MAX_BYTES);
    PNG.copy(valid);
    await service.uploadImage({ buffer: valid });
    const invalid = Buffer.alloc(IMAGE_MAX_BYTES + 1);
    PNG.copy(invalid);
    await expect(service.uploadImage({ buffer: invalid })).rejects.toThrow(
      'Image must be no larger than 2 MB',
    );
    expect(disk.keys()).toHaveLength(1);
  });

  it('keeps the selected image order for portfolio covers and accepts five images', async () => {
    const inputs = Array.from({ length: 5 }, (_, index) => ({
      buffer: Buffer.concat([PNG, Buffer.from([index])]),
      mimetype: 'image/png',
    }));
    const files = await service.uploadImages(inputs);
    expect(files).toHaveLength(5);
    expect(new Set(files.map((file) => file.key)).size).toBe(5);
    const bodies = await Promise.all(
      files.map((file) => service.getFileBuffer(file.key)),
    );
    expect(bodies).toEqual(inputs.map((file) => file.buffer));
  });

  it('rejects a sixth image or an invalid later image before storing any file', async () => {
    await expect(
      service.uploadImages(Array.from({ length: 6 }, image)),
    ).rejects.toThrow('You can upload up to 5 images');
    await expect(
      service.uploadImages([image(), { buffer: Buffer.from('not an image') }]),
    ).rejects.toThrow();
    expect(disk.keys()).toEqual([]);
  });

  it('rolls back earlier files when a batch upload fails', async () => {
    const actualPut = disk.put.bind(disk);
    vi.spyOn(disk, 'put')
      .mockImplementationOnce(actualPut)
      .mockRejectedValueOnce(new Error('private upstream token and URL'));
    await expect(
      service.uploadImages([image(), image()]),
    ).rejects.toMatchObject({ code: 'S3_OPERATION_FAILED' });
    expect(disk.keys()).toEqual([]);
  });

  it('reports cleanup failure without swallowing it or exposing upstream data', async () => {
    const errorLog = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    const actualPut = disk.put.bind(disk);
    vi.spyOn(disk, 'put')
      .mockImplementationOnce(actualPut)
      .mockRejectedValueOnce(new Error('private-upload-value'));
    vi.spyOn(disk, 'delete').mockRejectedValue(
      new Error('private-delete-value'),
    );
    await expect(
      service.uploadImages([image(), image()]),
    ).rejects.toMatchObject({ code: 'S3_UPLOAD_ROLLBACK_FAILED' });
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain('private');
  });

  it('copies, moves and deletes objects, retaining their data and metadata', async () => {
    const first = await service.uploadImage(image());
    const copy = await service.copyFile(first.key, 'images/copy.png');
    expect(await service.getFileBuffer(copy.key)).toEqual(PNG);
    const moved = await service.moveFile(copy.key, 'images/moved.png');
    expect(await service.fileExists(copy.key)).toBe(false);
    expect(await service.fileExists(moved.key)).toBe(true);
    await service.deleteFiles([first.key, moved.key, moved.key]);
    await service.deleteFile('images/missing.png');
    expect(disk.keys()).toEqual([]);
  });

  it('lists application files in pages and preserves continuation cursors', async () => {
    await service.uploadImages([image(), image()]);
    const first = await service.listFiles({ prefix: 'images/', limit: 1 });
    expect(first.entries).toHaveLength(1);
    expect(first.cursor).toBeDefined();
    const second = await service.listFiles({
      prefix: 'images/',
      limit: 1,
      cursor: first.cursor,
    });
    expect(second.entries).toHaveLength(1);
    expect(second.entries[0]!.key).not.toBe(first.entries[0]!.key);
  });

  it.each([
    '../outside.png',
    '/absolute.png',
    'a//b.png',
    'a/./b.png',
    'https://other.example/file',
    'a\\b.png',
    'file\n.png',
  ])('rejects unsafe keys before any storage operation: %j', async (key) => {
    const remove = vi.spyOn(disk, 'delete');
    await expect(service.deleteFile(key)).rejects.toMatchObject({
      code: 'S3_INVALID_KEY',
    });
    expect(remove).not.toHaveBeenCalled();
  });

  it('only converts canonical public URLs within the configured application to keys', () => {
    expect(
      service.getKeyFromUrl(service.getPublicUrl('images/avatar.png')),
    ).toBe('images/avatar.png');
    for (const value of [
      'https://evil.example/dev-sync/images/a.png',
      'https://media.example.com/other-app/a.png',
      'https://media.example.com/dev-sync-other/a.png',
      'https://media.example.com/dev-sync/../private.png',
      'https://media.example.com/dev-sync/a.png?token=private',
      'https://user:secret@media.example.com/dev-sync/a.png',
    ]) {
      expect(() => service.getKeyFromUrl(value)).toThrow(
        'URL does not belong to application storage',
      );
    }
  });

  it('distinguishes missing files from permission/connection failures and sanitizes causes', async () => {
    await expect(
      service.getFileBuffer('images/missing.png'),
    ).rejects.toMatchObject({ code: 'S3_FILE_NOT_FOUND' });
    expect(await service.fileExists('images/missing.png')).toBe(false);
    vi.spyOn(disk, 'exists').mockRejectedValue(
      new Error('private credential and signed-url'),
    );
    let caught: unknown;
    try {
      await service.fileExists('images/private.png');
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({
      code: 'S3_OPERATION_FAILED',
      message: 'Storage operation failed',
    });
    expect(caught).not.toHaveProperty('cause');
    expect((caught as Error).stack).not.toMatch(/credential|signed-url/);
  });

  it('binds temporary uploads to the generated key, content type, byte size and expiry', async () => {
    const signed = await service.getSignedUploadUrl({
      contentType: 'image/png',
      contentLength: PNG.length,
      extension: 'png',
      expiresInSeconds: 60,
    });
    const claims = disk.verifySignedUrl(signed.url, 'PUT');
    expect(claims).toMatchObject({
      key: signed.key,
      contentType: 'image/png',
      contentLength: PNG.length,
    });
    expect(signed.key).toMatch(/^incoming\//);
    expect(signed.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(60_000);
  });

  it('uses five-minute download links by default, and rejects unsafe expiry or size', async () => {
    const url = await service.getSignedDownloadUrl('images/avatar.png');
    const claims = disk.verifySignedUrl(url, 'GET');
    expect(claims.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(
      300_000,
    );
    expect(claims.expiresAt.getTime() - Date.now()).toBeGreaterThan(295_000);
    await expect(
      service.getSignedDownloadUrl('images/avatar.png', {
        expiresInSeconds: 3601,
      }),
    ).rejects.toThrow();
    await expect(
      service.getSignedUploadUrl({
        contentType: 'image/png',
        contentLength: 0,
      }),
    ).rejects.toMatchObject({ code: 'S3_INVALID_OPTIONS' });
  });
});

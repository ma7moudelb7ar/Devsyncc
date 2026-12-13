import { GovernanceService } from '../governance/governance.service.js';
import { defaultLimits } from '../governance/governance.schemas.js';
import { Optional } from '@nestjs/common';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import sharp from 'sharp';
import { fromBuffer } from 'yauzl';
import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import {
  ProjectFilesService,
  type ReferenceUpload,
} from '../projects/project-files.service.js';
import { ClamAvService } from '../projects/clamav.service.js';
import { S3Service } from '../storage/s3.service.js';
import { AssetCleanupService } from '../profiles/asset-cleanup.service.js';
import {
  CHAT_MESSAGE,
  CHAT_UPLOAD,
  type ChatMessage,
  type ChatFile,
  type ChatUploadJournal,
} from './chat.schema.js';
import { apiError } from '../common/api-messages.js';
@Injectable()
export class ChatFilesService {
  constructor(
    @Inject(ProjectFilesService) private references: ProjectFilesService,
    @Inject(ClamAvService) private scanner: ClamAvService,
    @Inject(S3Service) readonly s3: S3Service,
    @Inject(ConfigService) private config: ConfigService,
    @Inject(AssetCleanupService) private cleanup: AssetCleanupService,
    @InjectModel(CHAT_MESSAGE) private messages: Model<ChatMessage>,
    @InjectModel(CHAT_UPLOAD) private uploads: Model<ChatUploadJournal>,
    @Optional()
    @Inject(GovernanceService)
    private governance?: GovernanceService,
  ) {}
  private async limits() {
    return this.governance ? this.governance.limits() : defaultLimits();
  }
  onModuleInit() {
    this.cleanup.registerReferences(async (keys) => {
      const rows = await this.messages
        .find({
          $or: [
            { 'files.key': { $in: keys } },
            { 'files.previewKey': { $in: keys } },
          ],
        })
        .select('files')
        .lean();
      return rows
        .flatMap((r) =>
          r.files.flatMap((f) => [
            f.key,
            ...(f.previewKey ? [f.previewKey] : []),
          ]),
        )
        .filter((k) => keys.includes(k));
    });
  }
  private async zip(buffer: Buffer) {
    await new Promise<void>((resolve, reject) =>
      fromBuffer(
        buffer,
        { lazyEntries: true, validateEntrySizes: true },
        (error, zip) => {
          if (error || !zip) return reject(new Error('archive'));
          let count = 0,
            total = 0,
            settled = false;
          const names = new Set<string>();
          const fail = () => {
            if (!settled) {
              settled = true;
              zip.close();
              reject(new Error('archive'));
            }
          };
          zip.on('error', fail);
          zip.on('end', () => {
            if (!settled) {
              settled = true;
              resolve();
            }
          });
          zip.on('entry', (entry) => {
            const name = entry.fileName.toLowerCase(),
              ext = name.split('.').at(-1);
            total += entry.uncompressedSize;
            if (
              ++count > 200 ||
              total > 50 * 1024 * 1024 ||
              entry.uncompressedSize > 10 * 1024 * 1024 ||
              entry.generalPurposeBitFlag & 1 ||
              names.has(name) ||
              name.includes('..') ||
              name.includes('\\') ||
              name.startsWith('/') ||
              ((entry.externalFileAttributes >>> 16) & 0xf000) === 0xa000 ||
              (!name.endsWith('/') &&
                ![
                  'jpg',
                  'jpeg',
                  'png',
                  'webp',
                  'gif',
                  'pdf',
                  'docx',
                  'xlsx',
                  'pptx',
                  'txt',
                  'csv',
                ].includes(ext ?? '')) ||
              (entry.compressedSize &&
                entry.uncompressedSize / entry.compressedSize > 100)
            )
              return fail();
            names.add(name);
            if (name.endsWith('/')) return zip.readEntry();
            zip.openReadStream(entry, (err, stream) => {
              if (err || !stream) return fail();
              let size = 0;
              const chunks: Buffer[] = [];
              stream.on('error', fail);
              stream.on('data', (b: Buffer) => {
                size += b.length;
                if (size > 10 * 1024 * 1024) {
                  stream.destroy();
                  fail();
                } else chunks.push(b);
              });
              stream.on('end', () => {
                if (settled) return;
                void this.validate(
                  {
                    originalname: basename(name),
                    buffer: Buffer.concat(chunks),
                  },
                  false,
                )
                  .then(() => zip.readEntry())
                  .catch(fail);
              });
            });
          });
          zip.readEntry();
        },
      ),
    );
  }
  async validate(input: ReferenceUpload, allowZip = true) {
    const raw = basename(input.originalname.replace(/\\/g, '/'))
      .normalize('NFC')
      // eslint-disable-next-line no-control-regex -- strip unsafe filename controls
      .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_');
    const extension = raw.split('.').at(-1)?.toLowerCase() ?? '';
    const filename =
      raw.length > 100
        ? raw.slice(0, 99 - extension.length) + '.' + extension
        : raw;
    if (
      !input.buffer?.length ||
      input.buffer.length > (await this.limits()).chatFileMiB * 1024 * 1024 ||
      !filename
    )
      throw apiError(400, 'CHAT_FILES_INVALID');
    const file = { ...input, originalname: filename };
    let contentType: string, preview: Buffer | undefined;
    try {
      if (extension === 'zip' && allowZip) {
        await this.zip(file.buffer);
        contentType = 'application/zip';
        await this.scanner.scan(file.buffer);
      } else if (['gif', 'webp', 'png', 'jpg', 'jpeg'].includes(extension)) {
        const image = sharp(file.buffer, { limitInputPixels: 40000000 });
        const meta = await image.metadata();
        if (
          meta.format !==
            (
              {
                jpg: 'jpeg',
                jpeg: 'jpeg',
                png: 'png',
                gif: 'gif',
                webp: 'webp',
              } as Record<string, string>
            )[extension] ||
          (meta.pages ?? 1) > 100
        )
          throw Error();
        await image.stats();
        await this.scanner.scan(file.buffer);
        preview = await sharp(file.buffer, { limitInputPixels: 40000000 })
          .resize(480, 480, { fit: 'inside', withoutEnlargement: true })
          .webp()
          .toBuffer();
        contentType = `image/${meta.format}`;
      } else if (extension === 'csv') {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(
          file.buffer,
        );
        // eslint-disable-next-line no-control-regex -- reject binary controls in text
        if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text))
          throw Error();
        await this.scanner.scan(file.buffer);
        contentType = 'text/csv';
      } else {
        const checked = await this.references.validate(
          file,
          (await this.limits()).chatFileMiB * 1048576,
        );
        contentType = checked.contentType;
      }
    } catch (error) {
      if (error && typeof error === 'object' && 'getStatus' in error)
        throw error;
      throw apiError(400, 'CHAT_FILES_INVALID');
    }
    return {
      filename,
      extension,
      contentType,
      size: file.buffer.length,
      preview,
      buffer: file.buffer,
    };
  }
  async write<T>(
    roomId: string,
    files: ReferenceUpload[],
    operation: (files: ChatFile[]) => Promise<T>,
  ) {
    if (files.length > (await this.limits()).chatFiles)
      throw apiError(400, 'CHAT_FILES_INVALID');
    if (
      files.length &&
      this.config.get('CHAT_FILES_PRIVATE') !== true &&
      this.config.get('CHAT_FILES_PRIVATE') !== 'true'
    )
      throw apiError(503, 'CHAT_FILES_PRIVATE');
    const checked = [];
    for (const file of files) checked.push(await this.validate(file));
    const keys: string[] = [],
      prepared: ChatFile[] = [];
    for (const file of checked) {
      const key = this.s3.createKey(
          `private/chat/${roomId.replace(':', '/')}`,
          file.extension,
        ),
        previewKey = file.preview
          ? this.s3.createKey(
              `private/chat/${roomId.replace(':', '/')}/previews`,
              'webp',
            )
          : undefined;
      keys.push(key, ...(previewKey ? [previewKey] : []));
      prepared.push({
        id: randomUUID(),
        key,
        previewKey,
        filename: file.filename,
        contentType: file.contentType,
        size: file.size,
        storedBytes: file.size + (file.preview?.length ?? 0),
      });
    }
    const journalId = randomUUID();
    if (keys.length)
      await this.uploads.create({
        _id: journalId,
        keys,
        expiresAt: new Date(Date.now() + 3600000),
      });
    try {
      for (let i = 0; i < checked.length; i++) {
        const f = checked[i]!,
          p = prepared[i]!;
        await this.s3.putFile(p.key, {
          body: f.buffer,
          contentType: f.contentType,
          contentLength: f.buffer.length,
          cacheControl: 'no-store',
        });
        if (f.preview && p.previewKey)
          await this.s3.putFile(p.previewKey, {
            body: f.preview,
            contentType: 'image/webp',
            contentLength: f.preview.length,
            cacheControl: 'no-store',
          });
      }
      const result = await operation(prepared);
      // A simultaneous idempotent retry may have committed different generated
      // keys. Keep only keys referenced by the actual saved message.
      const referenced = await this.messages
        .find({ 'files.key': { $in: keys } })
        .select('files')
        .lean();
      const retained = new Set(
        referenced.flatMap((r) =>
          r.files.flatMap((f) => [
            f.key,
            ...(f.previewKey ? [f.previewKey] : []),
          ]),
        ),
      );
      const unused = keys.filter((k) => !retained.has(k));
      if (unused.length)
        await this.cleanup.remove(unused, 'chat-unused:' + journalId);
      if (keys.length) await this.uploads.deleteOne({ _id: journalId });
      return result;
    } catch (error) {
      if (await this.cleanup.remove(keys))
        await this.uploads.deleteOne({ _id: journalId });
      throw error;
    }
  }
  async sweep() {
    for await (const job of this.uploads
      .find({ expiresAt: { $lte: new Date() } })
      .lean()
      .cursor()) {
      if (await this.cleanup.remove(job.keys, `chat-upload:${job._id}`))
        await this.uploads.deleteOne({ _id: job._id });
    }
  }
}

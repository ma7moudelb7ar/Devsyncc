import { GovernanceService } from '../governance/governance.service.js';
import { defaultLimits } from '../governance/governance.schemas.js';
import { Optional } from '@nestjs/common';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { detectContentType } from '@nestjs/storage';
import { fromBuffer, type Entry } from 'yauzl';
import sharp from 'sharp';
import { randomUUID } from 'node:crypto';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ClamAvService } from './clamav.service.js';
import { S3Service } from '../storage/s3.service.js';
import { AssetCleanupService } from '../profiles/asset-cleanup.service.js';
import { apiError } from '../common/api-messages.js';
import {
  PROJECT_UPLOAD_MODEL,
  type ProjectUpload,
  type Project,
  type ProjectFile,
} from './project.schema.js';
export interface ReferenceUpload {
  buffer: Buffer;
  originalname: string;
  mimetype?: string;
}
export const REFERENCE_MAX_BYTES = 10 * 1024 * 1024;
function hasBinaryControls(value: string) {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 32 && code !== 9 && code !== 10 && code !== 13) return true;
  }
  return false;
}
const types: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
};
@Injectable()
export class ProjectFilesService {
  constructor(
    @Inject(ClamAvService) private scanner: ClamAvService,
    @Inject(S3Service) private s3: S3Service,
    @Inject(AssetCleanupService) private cleanup: AssetCleanupService,
    @Inject(ConfigService) private config: ConfigService,
    @InjectModel(PROJECT_UPLOAD_MODEL) private uploads: Model<ProjectUpload>,
    @Optional()
    @Inject(GovernanceService)
    private governance?: GovernanceService,
  ) {}
  private async limits() {
    return this.governance ? this.governance.limits() : defaultLimits();
  }
  private async office(buffer: Buffer, extension: string) {
    // Parse the actual ZIP directory and bounded decompressed entries; no extraction to disk.
    await new Promise<void>((resolve, reject) => {
      fromBuffer(
        buffer,
        { lazyEntries: true, validateEntrySizes: true },
        (error, zip) => {
          if (error || !zip) return reject(new Error('Invalid Office package'));
          const names = new Set<string>();
          const xml = new Map<string, string>();
          let settled = false;
          let total = 0,
            count = 0;
          const fail = () => {
            if (settled) return;
            settled = true;
            zip.close();
            reject(new Error('Invalid Office package'));
          };
          zip.on('error', fail);
          zip.on('end', () => {
            const root = {
              docx: 'word/document.xml',
              xlsx: 'xl/workbook.xml',
              pptx: 'ppt/presentation.xml',
            }[extension];
            if (
              !root ||
              !names.has('[Content_Types].xml') ||
              !names.has('_rels/.rels') ||
              !names.has(root) ||
              !/<(?:[\w-]+:)?Types\b/.test(
                xml.get('[Content_Types].xml') ?? '',
              ) ||
              !/<(?:[\w-]+:)?Relationships\b/.test(
                xml.get('_rels/.rels') ?? '',
              ) ||
              !new RegExp(
                '<(?:[\\w-]+:)?' +
                  { docx: 'document', xlsx: 'workbook', pptx: 'presentation' }[
                    extension
                  ] +
                  '\\b',
              ).test(xml.get(root) ?? '')
            )
              fail();
            else {
              settled = true;
              zip.close();
              resolve();
            }
          });
          zip.on('entry', (entry: Entry) => {
            if (settled) return;
            total += entry.uncompressedSize;
            count++;
            if (
              count > 2000 ||
              total > 50 * 1024 * 1024 ||
              entry.isEncrypted() ||
              names.has(entry.fileName) ||
              /(?:vbaProject|activeX|embeddings)\b/i.test(entry.fileName)
            )
              return fail();
            names.add(entry.fileName);
            if (entry.fileName.endsWith('/')) {
              zip.readEntry();
              return;
            }
            zip.openReadStream(entry, (err, stream) => {
              if (err || !stream) return fail();
              let bytes = 0;
              const prefix: Buffer[] = [];
              let prefixSize = 0;
              stream.on('data', (chunk) => {
                bytes += chunk.length;
                if (prefixSize < 32768) {
                  const part = chunk.subarray(0, 32768 - prefixSize);
                  prefix.push(part);
                  prefixSize += part.length;
                }
                if (
                  bytes > entry.uncompressedSize ||
                  bytes > 50 * 1024 * 1024
                ) {
                  stream.destroy();
                  fail();
                }
              });
              stream.on('error', fail);
              stream.on('end', () => {
                if (settled) return;
                xml.set(entry.fileName, Buffer.concat(prefix).toString('utf8'));
                zip.readEntry();
              });
            });
          });
          zip.readEntry();
        },
      );
    });
  }
  async validate(file: ReferenceUpload, maximumBytes?: number) {
    let original = file.originalname;
    // Multipart header filenames may arrive as Latin-1 decoded UTF-8 bytes.
    if (original.split('').every((c) => c.charCodeAt(0) <= 255)) {
      try {
        original = new TextDecoder('utf-8', { fatal: true }).decode(
          Buffer.from(original, 'latin1'),
        );
      } catch {
        /* Already a genuine Latin-1 filename. */
      }
    }
    const name = original.normalize('NFC');
    const ext = name.split('.').at(-1)?.toLowerCase() ?? '';
    if (
      !types[ext] ||
      !Buffer.isBuffer(file.buffer) ||
      !file.buffer.length ||
      file.buffer.length >
        (maximumBytes ?? (await this.limits()).projectFileMiB * 1024 * 1024) ||
      name.length > 180 ||
      name
        .split('')
        .some(
          (c) =>
            c.charCodeAt(0) < 32 ||
            c.charCodeAt(0) === 127 ||
            c === '/' ||
            c === '\\',
        )
    )
      throw apiError(400, 'PROJECT_FILES_INVALID');
    try {
      if (['docx', 'xlsx', 'pptx'].includes(ext))
        await this.office(file.buffer, ext);
      else if (ext === 'txt') {
        const value = new TextDecoder('utf-8', { fatal: true }).decode(
          file.buffer,
        );
        if (hasBinaryControls(value)) throw new Error();
      } else if (ext === 'pdf') {
        if (
          !file.buffer.subarray(0, 5).equals(Buffer.from('%PDF-')) ||
          !file.buffer.subarray(-2048).includes(Buffer.from('%%EOF'))
        )
          throw new Error();
      } else {
        if (detectContentType(file.buffer) !== types[ext]) throw new Error();
        const image = sharp(file.buffer, { limitInputPixels: 40000000 });
        const metadata = await image.metadata();
        if ((metadata.pages ?? 1) !== 1) throw new Error();
        await image.stats();
      }
    } catch {
      throw apiError(400, 'PROJECT_FILES_INVALID');
    }
    await this.scanner.scan(file.buffer);
    return {
      filename: name,
      contentType: types[ext],
      extension: ext,
      size: file.buffer.length,
    };
  }
  async preview(files: ReferenceUpload[]) {
    if (!files.length || files.length > (await this.limits()).projectFiles)
      throw apiError(400, 'PROJECT_FILES_LIMIT', {
        limit: (await this.limits()).projectFiles,
      });
    const results = [];
    for (const file of files) {
      try {
        results.push({ ...(await this.validate(file)), accepted: true });
      } catch (error) {
        if (typeof error === 'object' && error && 'getResponse' in error) {
          const body = (
            error as { getResponse(): { code: string; message: unknown } }
          ).getResponse();
          results.push({
            filename: file.originalname,
            accepted: false,
            code: body.code,
            message: body.message,
          });
        } else throw error;
      }
    }
    return { files: results, stored: false, rescanOnSave: true };
  }
  async write<T>(
    ownerId: string,
    files: ReferenceUpload[],
    operation: (files: ProjectFile[]) => Promise<T>,
  ) {
    if (files.length > (await this.limits()).projectFiles)
      throw apiError(400, 'PROJECT_FILES_LIMIT', {
        limit: (await this.limits()).projectFiles,
      });
    if (
      files.length &&
      this.config.get('PROJECT_FILES_PRIVATE') !== true &&
      this.config.get('PROJECT_FILES_PRIVATE') !== 'true'
    )
      throw apiError(503, 'PROJECT_PRIVATE_STORAGE_REQUIRED');
    const checked = [];
    for (const file of files) checked.push(await this.validate(file));
    const uploaded: ProjectFile[] = [];
    const journalId = randomUUID(),
      keys = checked.map((info) =>
        this.s3.createKey(`private/projects/${ownerId}`, info.extension),
      );
    if (keys.length)
      await this.uploads.create({
        _id: journalId,
        keys,
        expiresAt: new Date(Date.now() + 3600000),
      });
    try {
      for (let i = 0; i < files.length; i++) {
        const info = checked[i];
        const stored = await this.s3.putFile(keys[i], {
          body: files[i].buffer,
          contentType: info.contentType,
          contentLength: info.size,
          cacheControl: 'no-store',
        });
        uploaded.push({
          id: randomUUID(),
          key: stored.key,
          filename: info.filename,
          contentType: info.contentType,
          size: info.size,
        });
      }
      const result = await operation(uploaded);
      if (keys.length)
        await this.uploads
          .deleteOne({ _id: journalId })
          .exec()
          .catch(() => {});
      return result;
    } catch (error) {
      if (await this.cleanup.remove(keys))
        await this.uploads
          .deleteOne({ _id: journalId })
          .exec()
          .catch(() => {});
      throw error;
    }
  }
  async drain() {
    const rows = this.uploads
      .find({ expiresAt: { $lte: new Date() } })
      .limit(100)
      .lean()
      .cursor();
    for await (const row of rows)
      if (await this.cleanup.remove(row.keys, `project-upload:${row._id}`))
        await this.uploads.deleteOne({ _id: row._id }).exec();
  }
  async merge(
    project: Project,
    retained: string[] | undefined,
    uploaded: ProjectFile[],
  ) {
    const old = project.files ?? [],
      ids = retained ?? old.map((v) => v.id);
    if (ids.some((id) => !old.some((v) => v.id === id)))
      throw apiError(409, 'PROJECT_CHANGED');
    const files = [
      ...ids.map((id) => old.find((v) => v.id === id)!),
      ...uploaded,
    ];
    if (
      files.length > (await this.limits()).projectFiles &&
      uploaded.length > 0
    )
      throw apiError(400, 'PROJECT_FILES_LIMIT', {
        limit: (await this.limits()).projectFiles,
      });
    return {
      files,
      removed: old.filter((v) => !ids.includes(v.id)).map((v) => v.key),
    };
  }
  view(file: ProjectFile, projectId: string) {
    return {
      id: file.id,
      filename: file.filename,
      contentType: file.contentType,
      size: file.size,
      downloadPath: `/projects/${projectId}/files/${file.id}`,
    };
  }
}

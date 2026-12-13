import { ConfigService } from '@nestjs/config';
import type { Model } from 'mongoose';
import { crc32 } from 'node:zlib';
import sharp from 'sharp';
import { ProjectFilesService } from './project-files.service.js';
import { ClamAvService } from './clamav.service.js';
import { S3Service } from '../storage/s3.service.js';
import { AssetCleanupService } from '../profiles/asset-cleanup.service.js';
import type { ProjectUpload } from './project.schema.js';
// Tiny real ZIP fixtures with central directory, local headers and CRCs.
function zip(entries: [string, string][]) {
  const locals: Buffer[] = [],
    central: Buffer[] = [];
  let offset = 0;
  for (const [name, value] of entries) {
    const filename = Buffer.from(name),
      data = Buffer.from(value),
      header = Buffer.alloc(30),
      record = Buffer.alloc(46),
      crc = crc32(data);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(filename.length, 26);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt16LE(20, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt32LE(crc, 16);
    record.writeUInt32LE(data.length, 20);
    record.writeUInt32LE(data.length, 24);
    record.writeUInt16LE(filename.length, 28);
    record.writeUInt32LE(offset, 42);
    locals.push(header, filename, data);
    central.push(record, filename);
    offset += header.length + filename.length + data.length;
  }
  const directory = Buffer.concat(central),
    end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
describe('Reference validation before private storage', () => {
  const scan = vi.fn().mockResolvedValue(undefined),
    put = vi.fn();
  const service = new ProjectFilesService(
    { scan } as unknown as ClamAvService,
    { putFile: put } as unknown as S3Service,
    {} as AssetCleanupService,
    new ConfigService({ PROJECT_FILES_PRIVATE: false }),
    {} as Model<ProjectUpload>,
  );
  beforeEach(() => {
    scan.mockReset().mockResolvedValue(undefined);
    put.mockReset();
  });
  it.each([
    ['docx', 'word/document.xml', 'document'],
    ['xlsx', 'xl/workbook.xml', 'workbook'],
    ['pptx', 'ppt/presentation.xml', 'presentation'],
  ])(
    'accepts a structurally valid %s Office package and scans original bytes',
    async (extension, root, tag) => {
      const buffer = zip([
        ['[Content_Types].xml', '<Types/>'],
        ['_rels/.rels', '<Relationships/>'],
        [root, `<${tag}/>`],
      ]);
      expect(
        await service.validate({
          buffer,
          originalname: `reference.${extension}`,
        }),
      ).toMatchObject({ extension, size: buffer.length });
      expect(scan).toHaveBeenCalledWith(buffer);
    },
  );
  it('rejects renamed ZIPs, incomplete Office packages, macros and duplicate entries', async () => {
    const entries: [string, string][] = [
      ['[Content_Types].xml', '<Types/>'],
      ['_rels/.rels', '<Relationships/>'],
      ['word/document.xml', '<document/>'],
    ];
    for (const buffer of [
      zip([['data.txt', 'arbitrary ZIP']]),
      zip([...entries, ['word/vbaProject.bin', 'macro']]),
      zip([...entries, entries[2]]),
      zip([
        ['[Content_Types].xml', 'bad'],
        ['_rels/.rels', 'bad'],
        ['word/document.xml', 'bad'],
      ]),
    ])
      await expect(
        service.validate({ buffer, originalname: 'reference.docx' }),
      ).rejects.toMatchObject({ response: { code: 'PROJECT_FILES_INVALID' } });
    expect(scan).not.toHaveBeenCalled();
  });
  it.each([
    ['empty.txt', Buffer.alloc(0)],
    ['too-large.txt', Buffer.alloc(10 * 1024 * 1024 + 1)],
    ['executable.exe', Buffer.from('MZ')],
    ['fake.pdf', Buffer.from('text')],
    ['fake.png', Buffer.from('text')],
    ['binary.txt', Buffer.from([0, 1, 2])],
    ['utf8.txt', Buffer.from([255, 254])],
    ['path/brief.txt', Buffer.from('text')],
    ['bad\r\nname.txt', Buffer.from('text')],
  ])(
    'rejects invalid reference %s before scanning',
    async (originalname, buffer) => {
      await expect(
        service.validate({ originalname, buffer }),
      ).rejects.toMatchObject({ response: { code: 'PROJECT_FILES_INVALID' } });
      expect(scan).not.toHaveBeenCalled();
    },
  );
  it.each(['png', 'jpg'])('fully decodes and scans %s images', async (ext) => {
    const pipeline = sharp({
      create: { width: 3, height: 3, channels: 3, background: 'blue' },
    });
    const buffer = await (
      ext === 'png' ? pipeline.png() : pipeline.jpeg()
    ).toBuffer();
    await service.validate({ buffer, originalname: `reference.${ext}` });
    expect(scan).toHaveBeenCalledWith(buffer);
  });
  it('accepts UTF8 text and a PDF header/trailer, without trusting client MIME', async () => {
    await service.validate({
      originalname: 'brief.txt',
      buffer: Buffer.from('متطلبات المشروع'),
      mimetype: 'application/x-msdownload',
    });
    await service.validate({
      originalname: 'brief.pdf',
      buffer: Buffer.from('%PDF-1.7\n%%EOF'),
    });
    expect(scan).toHaveBeenCalledTimes(2);
  });
  it('refuses actual uploads until private storage is configured', async () => {
    await expect(
      service.write(
        'owner',
        [{ originalname: 'brief.txt', buffer: Buffer.from('Text') }],
        async () => ({}),
      ),
    ).rejects.toMatchObject({
      response: { code: 'PROJECT_PRIVATE_STORAGE_REQUIRED' },
    });
    expect(scan).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });
});

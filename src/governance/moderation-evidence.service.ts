import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Interval } from '@nestjs/schedule';
import { ConfigService } from '@nestjs/config';
import { Model, type Connection } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { S3Service } from '../storage/s3.service.js';
import { AssetCleanupService } from '../profiles/asset-cleanup.service.js';
import {
  ProjectFilesService,
  type ReferenceUpload,
} from '../projects/project-files.service.js';
import { CASE_MODEL, type ModerationCase } from './moderation.schema.js';
import { GovernanceService, governanceError } from './governance.service.js';
type Evidence = ModerationCase['evidence'][number];
@Injectable()
export class ModerationEvidenceService {
  private running?: Promise<void>;
  private logger = new Logger(ModerationEvidenceService.name);
  constructor(
    @InjectConnection() private connection: Connection,
    @InjectModel(CASE_MODEL) private cases: Model<ModerationCase>,
    @Inject(S3Service) private s3: S3Service,
    @Inject(AssetCleanupService) private cleanup: AssetCleanupService,
    @Inject(ProjectFilesService) private validator: ProjectFilesService,
    @Inject(ConfigService) private config: ConfigService,
    @Inject(GovernanceService) private governance: GovernanceService,
  ) {}
  async onModuleInit() {
    this.cleanup.registerReferences(async (keys) => {
      const cases = await this.cases
        .find({
          'evidence.key': { $in: keys },
          evidencePurgedAt: { $exists: false },
        })
        .select('evidence')
        .lean();
      const journals = await this.connection
        .db!.collection('moderationuploadjournals')
        .find({
          expiresAt: { $gt: new Date() },
          $or: [{ keys: { $in: keys } }, { sourceKeys: { $in: keys } }],
        })
        .toArray();
      return [
        ...new Set([
          ...cases.flatMap((row) => row.evidence.map((e) => e.key)),
          ...journals.flatMap((row) => [...row.keys, ...row.sourceKeys]),
        ]),
      ].filter((key) => keys.includes(key));
    });
  }
  private requirePrivate() {
    if (this.config.get('MODERATION_FILES_PRIVATE') !== true)
      throw governanceError(
        503,
        'MODERATION_STORAGE_PRIVATE_REQUIRED',
        'Private moderation storage must be configured before saving evidence files',
        'يجب إعداد التخزين الخاص قبل حفظ ملفات الأدلة',
      );
  }
  async capture(data: Record<string, unknown>) {
    const snapshot = structuredClone(data),
      assets: {
        key: string;
        filename?: string;
        contentType?: string;
        previewKey?: string;
      }[] = [];
    const visit = (value: unknown) => {
      if (!value || typeof value !== 'object') return;
      if (Array.isArray(value)) {
        value.forEach(visit);
        return;
      }
      const object = value as Record<string, unknown>;
      if (typeof object.key === 'string')
        assets.push(object as { key: string });
      for (const [name, item] of Object.entries(object))
        if (name !== 'key' && name !== 'previewKey') visit(item);
    };
    visit(snapshot);
    const evidence: Evidence[] = [];
    if (!assets.length) return { snapshot, evidence };
    this.requirePrivate();
    const journalId = randomUUID(),
      keys = assets.map(() => this.s3.createKey('private/moderation/evidence'));
    await this.connection.db!.collection('moderationuploadjournals').insertOne({
      _id: journalId as never,
      keys,
      sourceKeys: assets.map((a) => a.key),
      expiresAt: new Date(Date.now() + 3600000),
    });
    for (let index = 0; index < assets.length; index++) {
      const asset = assets[index],
        original = asset.key,
        id = randomUUID();
      await this.s3.copyFile(original, keys[index]);
      evidence.push({
        id,
        key: keys[index],
        filename: asset.filename ?? 'Evidence file',
        contentType: asset.contentType ?? 'application/octet-stream',
      });
      asset.key = keys[index];
      delete asset.previewKey;
      Object.assign(asset, { evidenceId: id });
    }
    return { snapshot, evidence };
  }
  async upload(files: ReferenceUpload[]) {
    if (files.length > 5)
      throw governanceError(
        400,
        'EVIDENCE_LIMIT',
        'At most five evidence files are allowed',
        'الحد الأقصى خمسة ملفات أدلة',
      );
    if (!files.length) return [] as Evidence[];
    this.requirePrivate();
    const valid = await Promise.all(
        files.map((file) => this.validator.validate(file, 10 * 1048576)),
      ),
      keys = files.map(() => this.s3.createKey('private/moderation/evidence'));
    await this.connection.db!.collection('moderationuploadjournals').insertOne({
      _id: randomUUID() as never,
      keys,
      sourceKeys: [],
      expiresAt: new Date(Date.now() + 3600000),
    });
    const evidence: Evidence[] = [];
    for (let index = 0; index < files.length; index++) {
      await this.s3.putFile(keys[index], {
        body: files[index].buffer,
        contentType: valid[index].contentType,
      });
      evidence.push({
        id: randomUUID(),
        key: keys[index],
        filename: valid[index].filename,
        contentType: valid[index].contentType,
      });
    }
    return evidence;
  }
  safe(value: unknown): unknown {
    if (Array.isArray(value)) return value.map((item) => this.safe(item));
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(
      Object.entries(value)
        .filter(
          ([key]) =>
            !['key', 'previewKey', 'internalNote', 'adminId'].includes(key),
        )
        .map(([key, item]) => [key, this.safe(item)]),
    );
  }
  async download(adminId: string, caseId: string, fileId: string) {
    const row = await this.cases
      .findOne({
        _id: caseId,
        adminId,
        evidencePurgedAt: { $exists: false },
        $or: [
          { evidenceExpiresAt: { $exists: false } },
          { evidenceExpiresAt: { $gt: new Date() } },
        ],
      })
      .lean();
    if (
      !row ||
      (row.status !== 'Resolved' &&
        (!row.leaseUntil || row.leaseUntil <= new Date()))
    )
      throw governanceError(
        404,
        'EVIDENCE_UNAVAILABLE',
        'Claim this case before reading its evidence',
        'استلم القضية قبل قراءة أدلتها',
      );
    const file = row.evidence.find((file) => file.id === fileId);
    if (!file)
      throw governanceError(
        404,
        'EVIDENCE_UNAVAILABLE',
        'Evidence unavailable',
        'الدليل غير متاح',
      );
    await this.governance.record(adminId, 'evidence.opened', caseId, {
      fileId,
    });
    return { file, stream: await this.s3.getFile(file.key) };
  }
  @Interval(30000) tick() {
    if (!this.running)
      this.running = this.sweep()
        .catch(() => this.logger.warn('Evidence cleanup will retry'))
        .finally(() => {
          this.running = undefined;
        });
  }
  async sweep() {
    for await (const row of this.cases
      .find({
        kind: 'Verification',
        status: { $in: ['Resolved', 'Cancelled'] },
        evidenceExpiresAt: { $lte: new Date() },
        evidencePurgedAt: { $exists: false },
      })
      .lean()
      .cursor()) {
      // Remove the logical reference before cleanup; the durable cleanup job owns retries.
      const keys = row.evidence.map((file) => file.key);
      await this.connection.transaction(async (session) => {
        await this.connection.db!.collection('profileassetcleanups').updateOne(
          { _id: `evidence-purge:${row._id}` as never },
          {
            $setOnInsert: {
              keys,
              attempts: 0,
              nextAt: new Date(0),
              leaseUntil: new Date(0),
              createdAt: new Date(),
            },
          },
          { upsert: true, session },
        );
        await this.cases.updateOne(
          { _id: row._id },
          {
            $set: {
              evidence: [],
              snapshot: { purged: true },
              evidencePurgedAt: new Date(),
            },
          },
          { session },
        );
      });
    }
    for await (const row of this.connection
      .db!.collection('moderationuploadjournals')
      .find({ expiresAt: { $lte: new Date() } }))
      if (
        await this.cleanup.remove(
          row.keys,
          `moderation-journal:${String(row._id)}`,
        )
      )
        await this.connection
          .db!.collection('moderationuploadjournals')
          .deleteOne({ _id: row._id });
  }
}

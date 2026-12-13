import { Types, type Model } from 'mongoose';
import { UserRole, UserStatus, type User } from './user.schema.js';
import { UsersRepository, type PendingUserInput } from './users.repository.js';

describe('UsersRepository', () => {
  const now = new Date('2026-11-06T12:00:00.000Z');
  const tokenHash = 'a'.repeat(64);
  let model: {
    init: ReturnType<typeof vi.fn>;
    exists: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    updateOne: ReturnType<typeof vi.fn>;
    updateMany: ReturnType<typeof vi.fn>;
    findOneAndUpdate: ReturnType<typeof vi.fn>;
  };
  let repository: UsersRepository;

  beforeEach(() => {
    model = {
      init: vi.fn().mockResolvedValue(undefined),
      exists: vi.fn(),
      create: vi.fn(),
      updateOne: vi.fn(),
      updateMany: vi.fn().mockReturnValue({
        exec: vi.fn().mockResolvedValue({ modifiedCount: 0 }),
      }),
      findOneAndUpdate: vi.fn(),
    };
    repository = new UsersRepository(model as unknown as Model<User>);
  });

  it('does not finish startup until the unique email index is ready', async () => {
    let finishInitialization!: () => void;
    model.init.mockReturnValue(
      new Promise<void>((resolve) => {
        finishInitialization = resolve;
      }),
    );
    let ready = false;
    const startup = repository.onModuleInit().then(() => {
      ready = true;
    });

    await Promise.resolve();
    expect(model.init).toHaveBeenCalledOnce();
    expect(ready).toBe(false);
    finishInitialization();
    await startup;
    expect(ready).toBe(true);
    expect(model.updateMany).toHaveBeenCalledOnce();
  });

  it('fails startup when the required index cannot be built', async () => {
    model.init.mockRejectedValue(new Error('index creation failed'));
    await expect(repository.onModuleInit()).rejects.toThrow(
      'index creation failed',
    );
    expect(model.updateMany).not.toHaveBeenCalled();
  });

  it('backfills only missing legacy identity fields without overwriting established provider or privileges', async () => {
    await repository.onModuleInit();
    expect(model.updateMany).toHaveBeenCalledExactlyOnceWith(
      {
        $or: [
          { provider: { $exists: false } },
          { authVersion: { $exists: false } },
          { accountType: { $exists: false } },
          { twoFactorEnabled: { $exists: false } },
        ],
      },
      [
        {
          $set: {
            provider: { $ifNull: ['$provider', 'password'] },
            authVersion: { $ifNull: ['$authVersion', 0] },
            accountType: { $ifNull: ['$accountType', 'User'] },
            twoFactorEnabled: { $ifNull: ['$twoFactorEnabled', false] },
          },
        },
      ],
      { updatePipeline: true },
    );
  });

  it('does not finish startup before legacy records become usable by conditional identity updates', async () => {
    let finishMigration!: () => void;
    model.updateMany.mockReturnValue({
      exec: vi.fn().mockReturnValue(
        new Promise<void>((resolve) => {
          finishMigration = resolve;
        }),
      ),
    });
    let ready = false;
    const startup = repository.onModuleInit().then(() => {
      ready = true;
    });
    await Promise.resolve();
    expect(model.updateMany).toHaveBeenCalledOnce();
    expect(ready).toBe(false);
    finishMigration();
    await startup;
    expect(ready).toBe(true);
  });

  it('fails startup rather than serving incompatible legacy records if migration fails', async () => {
    model.updateMany.mockReturnValue({
      exec: vi.fn().mockRejectedValue(new Error('migration failed')),
    });
    await expect(repository.onModuleInit()).rejects.toThrow('migration failed');
  });

  it.each([null, { _id: new Types.ObjectId() }])(
    'reports email existence without returning a document (%j)',
    async (found) => {
      model.exists.mockReturnValue({ exec: vi.fn().mockResolvedValue(found) });

      await expect(
        repository.existsByEmail('visitor@example.com'),
      ).resolves.toBe(Boolean(found));
      expect(model.exists).toHaveBeenCalledWith({
        email: 'visitor@example.com',
      });
    },
  );

  it('creates a pending account and returns only public user fields', async () => {
    const input: PendingUserInput = {
      fullName: 'Visitor Name',
      email: 'visitor@example.com',
      passwordHash: 'secret-password-hash',
      role: UserRole.Developer,
      termsAcceptedAt: now,
      verificationTokenHash: tokenHash,
      verificationExpiresAt: new Date(now.getTime() + 86_400_000),
    };
    const id = new Types.ObjectId();
    model.create.mockResolvedValue({
      ...input,
      _id: id,
      status: UserStatus.PendingVerification,
      internalOnly: 'must never escape',
    });

    const user = await repository.createPending(input);

    expect(model.create).toHaveBeenCalledWith({
      ...input,
      status: UserStatus.PendingVerification,
    });
    expect(user).toEqual({
      id: id.toString(),
      fullName: input.fullName,
      email: input.email,
      role: UserRole.Developer,
      status: UserStatus.PendingVerification,
    });
    expect(JSON.stringify(user)).not.toContain(input.passwordHash);
    expect(JSON.stringify(user)).not.toContain(tokenHash);
  });

  it('atomically consumes only an unexpired token belonging to a pending account', async () => {
    model.updateOne.mockReturnValue({
      exec: vi.fn().mockResolvedValue({ modifiedCount: 1 }),
    });

    await expect(
      repository.activateByVerificationToken(tokenHash, now),
    ).resolves.toBe(true);

    expect(model.updateOne).toHaveBeenCalledOnce();
    expect(model.updateOne).toHaveBeenCalledWith(
      {
        verificationTokenHash: tokenHash,
        verificationExpiresAt: { $gt: now },
        status: UserStatus.PendingVerification,
      },
      {
        $set: { status: UserStatus.Active, emailVerifiedAt: now },
        $unset: { verificationTokenHash: '', verificationExpiresAt: '' },
      },
    );
    expect(model.exists).not.toHaveBeenCalled();
  });

  it('does not report successful activation when no account was changed', async () => {
    model.updateOne.mockReturnValue({
      exec: vi.fn().mockResolvedValue({ modifiedCount: 0 }),
    });
    await expect(
      repository.activateByVerificationToken(tokenHash, now),
    ).resolves.toBe(false);
  });

  it.each([null, { _id: new Types.ObjectId() }])(
    'checks expiry at the exact boundary only for a matching pending account (%j)',
    async (found) => {
      model.exists.mockReturnValue({ exec: vi.fn().mockResolvedValue(found) });

      await expect(
        repository.isVerificationExpired(tokenHash, now),
      ).resolves.toBe(Boolean(found));

      expect(model.exists).toHaveBeenCalledWith({
        verificationTokenHash: tokenHash,
        verificationExpiresAt: { $lte: now },
        status: UserStatus.PendingVerification,
      });
      expect(model.updateOne).not.toHaveBeenCalled();
    },
  );

  it('converts pending manual accounts using a conditional write that discards password and both kinds of pending links', async () => {
    const query = {
      select: vi.fn().mockReturnThis(),
      exec: vi.fn().mockResolvedValue(null),
    };
    model.findOneAndUpdate.mockReturnValue(query);
    await expect(
      repository.linkPendingGoogleIdentity(
        '0123456789abcdef01234567',
        'google-subject',
        'visitor@example.com',
      ),
    ).resolves.toBeNull();
    expect(model.findOneAndUpdate).toHaveBeenCalledWith(
      {
        _id: '0123456789abcdef01234567',
        email: 'visitor@example.com',
        status: UserStatus.PendingVerification,
        provider: 'password',
      },
      {
        $set: {
          googleSubject: 'google-subject',
          provider: 'google',
          status: UserStatus.Active,
          emailVerifiedAt: expect.any(Date),
        },
        $inc: { authVersion: 1 },
        $unset: {
          passwordHash: '',
          verificationTokenHash: '',
          verificationExpiresAt: '',
          resetTokenHash: '',
          resetExpiresAt: '',
        },
      },
      { returnDocument: 'after' },
    );
  });

  it('fills immutable Google registration fields only once through a guarded server-side update', async () => {
    const query = {
      select: vi.fn().mockReturnThis(),
      exec: vi.fn().mockResolvedValue(null),
    };
    model.findOneAndUpdate.mockReturnValue(query);
    await expect(
      repository.completeGoogleRegistration(
        '0123456789abcdef01234567',
        UserRole.Client,
      ),
    ).resolves.toBeNull();
    expect(model.findOneAndUpdate).toHaveBeenCalledWith(
      {
        _id: '0123456789abcdef01234567',
        provider: 'google',
        status: UserStatus.Active,
        role: { $exists: false },
        termsAcceptedAt: { $exists: false },
      },
      { $set: { role: UserRole.Client, termsAcceptedAt: expect.any(Date) } },
      {
        returnDocument: 'after',
        overwriteImmutable: true,
        runValidators: true,
      },
    );
  });
});

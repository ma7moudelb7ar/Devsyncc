import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { S3Module } from '../src/storage/s3.module.js';
import { S3Service } from '../src/storage/s3.service.js';

// The real Nest S3Disk signs and builds requests, but fetch is replaced. Never
// load .env, contact AWS, mutate bucket policies, or upload real user files.
describe('S3 module and AWS request contract', () => {
  let module: TestingModule;
  let service: S3Service;
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(async () => {
    fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response('', { status: 200, headers: { etag: '"test-etag"' } }),
      );
    vi.stubGlobal('fetch', fetchMock);
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          ignoreEnvFile: true,
          load: [
            () => ({
              AWS_REGION: 'eu-west-1',
              AWS_ACCESS_KEY_ID: 'test-access-id',
              AWS_SECRET_ACCESS_KEY_ID: 'test-secret-id',
              AWS_BUCKET: 'devsync-test',
              AWS_APPLICATION: 'dev-sync',
              S3_BASE_URL: 'https://media.example.com',
            }),
          ],
        }),
        S3Module,
      ],
    }).compile();
    service = module.get(S3Service);
  });
  afterEach(async () => {
    await module.close();
    vi.unstubAllGlobals();
  });

  it('starts without an AWS request and applies the application prefix and encrypted upload headers', async () => {
    expect(fetchMock).not.toHaveBeenCalled();
    const uploaded = await service.uploadFile({
      body: Buffer.from('test data'),
      contentType: 'text/plain',
      folder: 'references',
      extension: 'txt',
    });
    const [rawUrl, init] = fetchMock.mock.lastCall! as [URL, RequestInit];
    const url = new URL(rawUrl);
    expect(url.hostname).toBe('devsync-test.s3.eu-west-1.amazonaws.com');
    expect(url.pathname).toBe(`/dev-sync/${uploaded.key}`);
    expect(uploaded.url).toBe(
      `https://media.example.com/dev-sync/${uploaded.key}`,
    );
    const headers = new Headers(init.headers);
    expect(headers.get('authorization')).toContain(
      'Credential=test-access-id/',
    );
    expect(headers.get('x-amz-server-side-encryption')).toBe('AES256');
    expect(headers.get('content-type')).toBe('text/plain');
  });

  it('generates correctly scoped signed URLs without contacting AWS', async () => {
    const upload = await service.getSignedUploadUrl({
      contentType: 'image/png',
      contentLength: 100,
      extension: 'png',
    });
    const uploadUrl = new URL(upload.url);
    expect(uploadUrl.pathname).toBe(`/dev-sync/${upload.key}`);
    expect(uploadUrl.searchParams.get('X-Amz-Expires')).toBe('300');
    expect(uploadUrl.searchParams.get('X-Amz-SignedHeaders')).toContain(
      'content-length',
    );
    expect(upload.headers['x-amz-server-side-encryption']).toBe('AES256');
    const download = new URL(
      await service.getSignedDownloadUrl('images/avatar.png', {
        expiresInSeconds: 60,
      }),
    );
    expect(download.pathname).toBe('/dev-sync/images/avatar.png');
    expect(download.searchParams.get('X-Amz-Expires')).toBe('60');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('scopes listings to this application and ignores foreign-prefix results', async () => {
    fetchMock.mockResolvedValue(
      new Response(
        '<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>next-page</NextContinuationToken><Contents><Key>dev-sync/images/one.png</Key><Size>10</Size><LastModified>2026-11-01T00:00:00Z</LastModified></Contents><Contents><Key>other-app/private.png</Key><Size>20</Size></Contents></ListBucketResult>',
      ),
    );
    const page = await service.listFiles({ prefix: 'images/', limit: 5 });
    const url = new URL(fetchMock.mock.lastCall![0]);
    expect(url.searchParams.get('prefix')).toBe('dev-sync/images/');
    expect(page.entries.map((entry) => entry.key)).toEqual(['images/one.png']);
    expect(page.cursor).toBe('next-page');
  });

  it('does not mistake a partially rejected bulk delete for success', async () => {
    fetchMock.mockResolvedValue(
      new Response(
        '<DeleteResult><Error><Key>dev-sync/images/two.png</Key><Code>AccessDenied</Code><Message>private upstream diagnostic</Message></Error></DeleteResult>',
      ),
    );
    await expect(
      service.deleteFiles(['images/one.png', 'images/two.png']),
    ).rejects.toMatchObject({
      code: 'S3_OPERATION_FAILED',
      message: 'Storage operation failed',
    });
    expect(fetchMock.mock.lastCall![1].body.toString()).toContain(
      '<Key>dev-sync/images/one.png</Key>',
    );
  });

  it('treats missing objects as absent but keeps access denial as an error', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }));
    expect(await service.fileExists('images/missing.png')).toBe(false);
    fetchMock.mockResolvedValueOnce(
      new Response(
        '<Error><Code>AccessDenied</Code><Message>secret</Message></Error>',
        { status: 403 },
      ),
    );
    await expect(
      service.fileExists('images/private.png'),
    ).rejects.toMatchObject({ code: 'S3_OPERATION_FAILED' });
  });
});

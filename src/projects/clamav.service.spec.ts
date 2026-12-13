import { createServer, type Server } from 'node:net';
import { ConfigService } from '@nestjs/config';
import { ClamAvService } from './clamav.service.js';

describe('ClamAV INSTREAM exchange', () => {
  let server: Server;
  afterEach(async () => {
    if (server)
      await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  async function scanner(
    reply: string | null,
    receive?: (data: Buffer) => void,
  ) {
    server = createServer((socket) => {
      const chunks: Buffer[] = [];
      socket.on('data', (chunk) => {
        chunks.push(chunk);
        const data = Buffer.concat(chunks);
        if (data.length >= 14 && data.subarray(-4).equals(Buffer.alloc(4))) {
          receive?.(data);
          if (reply !== null) socket.end(reply);
        }
      });
      socket.on('error', () => {});
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error();
    return new ClamAvService(
      new ConfigService({
        CLAMAV_HOST: '127.0.0.1',
        CLAMAV_PORT: address.port,
        CLAMAV_TIMEOUT_MS: 100,
      }),
    );
  }
  it('streams exact binary bytes with big-endian lengths and accepts a complete clean reply', async () => {
    const buffer = Buffer.alloc(150000, 200),
      received: Buffer[] = [];
    const service = await scanner('stream: OK\0', (data) => {
      expect(data.subarray(0, 10).toString()).toBe('zINSTREAM\0');
      let position = 10;
      while (position < data.length) {
        const length = data.readUInt32BE(position);
        position += 4;
        if (!length) break;
        received.push(data.subarray(position, position + length));
        position += length;
      }
    });
    await service.scan(buffer);
    expect(Buffer.concat(received)).toEqual(buffer);
  });
  it.each([
    'stream: Eicar-Signature FOUND\0',
    'stream: Heuristics.Limits.Exceeded FOUND\0',
  ])('rejects detected/limited scans: %s', async (reply) => {
    await expect(
      (await scanner(reply)).scan(Buffer.from('sample')),
    ).rejects.toMatchObject({ response: { code: 'PROJECT_FILE_UNSAFE' } });
  });
  it.each([
    'stream: error ERROR\0',
    'stream: OK',
    'other: OK\0',
    'stream: OK\n',
  ])(
    'fails closed for errors or incomplete/unexpected protocol replies: %s',
    async (reply) => {
      await expect(
        (await scanner(reply)).scan(Buffer.from('sample')),
      ).rejects.toMatchObject({
        response: { code: 'PROJECT_SCAN_UNAVAILABLE' },
      });
    },
  );
  it('fails closed on deadline', async () => {
    await expect(
      (await scanner(null)).scan(Buffer.from('sample')),
    ).rejects.toMatchObject({ response: { code: 'PROJECT_SCAN_UNAVAILABLE' } });
  });
});

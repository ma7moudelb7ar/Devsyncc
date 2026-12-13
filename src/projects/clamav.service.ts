import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createConnection } from 'node:net';
import { apiError } from '../common/api-messages.js';

/** One bounded INSTREAM exchange per file. Never treats timeout/error as clean. */
@Injectable()
export class ClamAvService {
  constructor(@Inject(ConfigService) private config: ConfigService) {}
  async scan(buffer: Buffer): Promise<void> {
    const host = this.config.get<string>('CLAMAV_HOST') ?? '127.0.0.1';
    const port = Number(this.config.get('CLAMAV_PORT') ?? 3310);
    const timeout = Number(this.config.get('CLAMAV_TIMEOUT_MS') ?? 30000);
    return new Promise((resolve, reject) => {
      const socket = createConnection({ host, port });
      let settled = false,
        reply = '',
        offset = 0;
      const finish = (
        code?: 'PROJECT_FILE_UNSAFE' | 'PROJECT_SCAN_UNAVAILABLE',
      ) => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        socket.destroy();
        if (code)
          reject(apiError(code === 'PROJECT_FILE_UNSAFE' ? 400 : 503, code));
        else resolve();
      };
      const deadline = setTimeout(
        () => finish('PROJECT_SCAN_UNAVAILABLE'),
        timeout,
      );
      socket.on('error', () => finish('PROJECT_SCAN_UNAVAILABLE'));
      socket.on('close', () => {
        if (!settled) finish('PROJECT_SCAN_UNAVAILABLE');
      });
      socket.on('data', (chunk) => {
        reply += chunk.toString('utf8');
        if (reply.length > 2048) return finish('PROJECT_SCAN_UNAVAILABLE');
        if (!reply.includes('\0')) return;
        const record = reply.slice(0, reply.indexOf('\0'));
        if (record === 'stream: OK') finish();
        else
          finish(
            record.endsWith(' FOUND')
              ? 'PROJECT_FILE_UNSAFE'
              : 'PROJECT_SCAN_UNAVAILABLE',
          );
      });
      const send = () => {
        while (offset < buffer.length && !settled) {
          const part = buffer.subarray(offset, offset + 65536),
            length = Buffer.alloc(4);
          length.writeUInt32BE(part.length);
          offset += part.length;
          if (!socket.write(Buffer.concat([length, part]))) {
            socket.once('drain', send);
            return;
          }
        }
        if (!settled) socket.write(Buffer.alloc(4));
      };
      socket.once('connect', () => {
        socket.write('zINSTREAM\0');
        send();
      });
    });
  }
}

import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
await writeFile(resolve('.local/dev-mongo-rs/stop.request'), 'stop\n');
console.log(
  'Requested a graceful stop of the local development replica. Data files are retained.',
);

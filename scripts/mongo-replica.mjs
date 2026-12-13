// Local development only. Keeps the original database untouched and verifies every
// BSON document/index before activating DB_URI. Refuses activation while API is up.
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { MongoClient, BSON } from 'mongodb';
import dotenv from 'dotenv';
import { readFile, writeFile, mkdir, access, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { createConnection } from 'node:net';
const root = resolve('.local/dev-mongo-rs'),
  envPath = resolve('.env'),
  text = await readFile(envPath, 'utf8'),
  env = dotenv.parse(text),
  copy = process.argv.includes('--copy-current'),
  activate = process.argv.includes('--activate');
let replica,
  source,
  target,
  stopping = false;
async function listening(port) {
  return new Promise((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    socket.setTimeout(700);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
    socket.once('timeout', () => {
      socket.destroy();
      resolve(false);
    });
  });
}
async function digest(collection) {
  const hash = createHash('sha256');
  for await (const document of collection.find({}).sort({ _id: 1 }))
    hash.update(BSON.serialize(document));
  return hash.digest('hex');
}
async function stop() {
  if (stopping) return;
  stopping = true;
  await source?.close();
  await target?.close();
  await replica?.stop({ doCleanup: false, force: false });
  process.exit(0);
}
try {
  if (activate && (await listening(Number(env.PORT ?? 3000))))
    throw new Error('API_RUNNING');
  if (await listening(27018)) throw new Error('REPLICA_PORT_IN_USE');
  if (
    copy &&
    !/^(?:mongodb:\/\/)(?:[^@/]+@)?(?:localhost|127\.0\.0\.1)(?=[:/])/.test(
      env.DB_URI ?? '',
    )
  )
    throw new Error('LOCAL_SOURCE_REQUIRED');
  await mkdir(resolve(root, 'data'), { recursive: true });
  await unlink(resolve(root, 'stop.request')).catch(() => {});
  const binary = resolve(
    'node_modules/.cache/mongodb-memory-server/mongod-x64-win32-8.2.6.exe',
  );
  let cached = false;
  try {
    await access(binary);
    cached = true;
  } catch {}
  replica = await MongoMemoryReplSet.create({
    instanceOpts: [{ port: 27018, dbPath: resolve(root, 'data') }],
    binary: {
      version: process.platform === 'win32' ? '8.2.6' : '8.0.18',
      ...(cached ? { systemBinary: binary } : {}),
      downloadDir: resolve('.tmp/mongodb-binaries'),
    },
    replSet: {
      count: 1,
      name: 'devsync-rs',
      storageEngine: 'wiredTiger',
      ip: '127.0.0.1',
      spawn: { windowsHide: true },
    },
  });
  let database = 'dev-sync';
  if (copy) {
    source = await MongoClient.connect(env.DB_URI, {
      serverSelectionTimeoutMS: 5000,
      promoteValues: false,
    });
    database = source.db().databaseName;
    const sourceDb = source.db(database),
      uri = replica.getUri(database);
    target = await MongoClient.connect(uri, { promoteValues: false });
    const targetDb = target.db(database);
    const destinationCollections = await targetDb.listCollections().toArray();
    if (destinationCollections.length) throw new Error('TARGET_NOT_EMPTY');
    const collections = await sourceDb.listCollections().toArray();
    for (const entry of collections) {
      if (entry.type !== 'collection')
        throw new Error('UNSUPPORTED_COLLECTION');
      const destination = await targetDb.createCollection(
          entry.name,
          entry.options,
        ),
        origin = sourceDb.collection(entry.name);
      let batch = [];
      for await (const document of origin.find({})) {
        batch.push(document);
        if (batch.length >= 500) {
          await destination.insertMany(batch);
          batch = [];
        }
      }
      if (batch.length) await destination.insertMany(batch);
      for (const index of await origin.indexes())
        if (index.name !== '_id_') {
          const { key, name, ...options } = index;
          delete options.v;
          delete options.ns;
          await destination.createIndex(key, { ...options, name });
        }
      if ((await digest(origin)) !== (await digest(destination)))
        throw new Error('DATA_CHANGED_DURING_COPY');
    }
    if (
      (await sourceDb.listCollections().toArray()).length !== collections.length
    )
      throw new Error('DATA_CHANGED_DURING_COPY');
    for (const entry of collections)
      if (
        (await digest(sourceDb.collection(entry.name))) !==
        (await digest(targetDb.collection(entry.name)))
      )
        throw new Error('DATA_CHANGED_DURING_COPY');
    console.log(
      JSON.stringify({
        replicaReady: true,
        copiedCollections: collections.length,
        bsonVerified: true,
        originalUnchanged: true,
      }),
    );
    await source.close();
    source = undefined;
    await target.close();
    target = undefined;
  }
  if (activate) {
    if (!copy) throw new Error('COPY_REQUIRED_BEFORE_ACTIVATION');
    if (await listening(Number(env.PORT ?? 3000)))
      throw new Error('API_RUNNING');
    if ((await readFile(envPath, 'utf8')) !== text)
      throw new Error('ENV_CHANGED_DURING_COPY');
    await writeFile(resolve(root, 'original.env'), text, { flag: 'wx' });
    await writeFile(
      envPath,
      text.replace(/^\s*DB_URI\s*=.*$/m, `DB_URI=${replica.getUri(database)}`),
    );
    console.log(
      JSON.stringify({
        updatedVariable: 'DB_URI',
        backup: '.local/dev-mongo-rs/original.env',
        restartBackend: true,
      }),
    );
  }
  await writeFile(resolve(root, 'helper.pid'), String(process.pid));
  console.log(
    'Local development replica is running on loopback port27018. Keep this process running.',
  );
  process.once('SIGINT', () => void stop());
  process.once('SIGTERM', () => void stop());
  setInterval(() => {
    void access(resolve(root, 'stop.request'))
      .then(() => stop())
      .catch(() => {});
  }, 1000).unref();
  await new Promise(() => {});
} catch (error) {
  const known = new Set([
    'API_RUNNING',
    'REPLICA_PORT_IN_USE',
    'LOCAL_SOURCE_REQUIRED',
    'TARGET_NOT_EMPTY',
    'UNSUPPORTED_COLLECTION',
    'DATA_CHANGED_DURING_COPY',
    'ENV_CHANGED_DURING_COPY',
    'COPY_REQUIRED_BEFORE_ACTIVATION',
  ]);
  console.error(
    known.has(error?.message) ? error.message : 'LOCAL_REPLICA_SETUP_FAILED',
  );
  await source?.close();
  await target?.close();
  await replica?.stop({ doCleanup: false, force: false });
  process.exitCode = 1;
}

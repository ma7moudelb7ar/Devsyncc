import { readFile } from 'node:fs/promises';
import { MongoClient } from 'mongodb';
import dotenv from 'dotenv';
const env = dotenv.parse(await readFile('.env', 'utf8'));
let connection;
try {
  connection = await MongoClient.connect(env.DB_URI, {
    serverSelectionTimeoutMS: 3000,
  });
  const hello = await connection.db('admin').command({ hello: 1 });
  console.log(
    JSON.stringify({
      connected: true,
      transactionsSupported: Boolean(hello.setName || hello.msg === 'isdbgrid'),
    }),
  );
} catch {
  console.log(
    JSON.stringify({ connected: false, transactionsSupported: false }),
  );
  process.exitCode = 1;
} finally {
  await connection?.close();
}

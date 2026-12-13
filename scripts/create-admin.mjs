import { parseArgs } from 'node:util';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { hash } from 'bcrypt';
import { z } from 'zod';
// Explicit operator command only. Never invoked by application startup or tests.
const { values } = parseArgs({
  options: {
    email: { type: 'string' },
    name: { type: 'string' },
    'password-stdin': { type: 'boolean' },
  },
});
if (!values['password-stdin'] || !values.email || !values.name)
  throw new Error(
    'Usage: node scripts/create-admin.mjs --email owner@example.com --name "Platform Owner" --password-stdin',
  );
process.loadEnvFile('.env');
let input = '';
for await (const chunk of process.stdin) {
  input += chunk;
  if (input.length > 4096) throw new Error('Password input is too long');
}
const password = input.replace(/\r?\n$/, '');
const email = z.email().parse(values.email.trim().toLowerCase()),
  name = z.string().trim().min(1).max(100).parse(values.name);
if (
  password.length < 8 ||
  password.length > 128 ||
  !/[A-Z]/.test(password) ||
  !/[a-z]/.test(password) ||
  !/[0-9]/.test(password)
)
  throw new Error(
    'Password must be 8–128 characters and include upper/lowercase letters and a number',
  );
if (!process.env.DB_URI) throw new Error('DB_URI is required');
await mongoose.connect(process.env.DB_URI, { serverSelectionTimeoutMS: 5000 });
try {
  const db = mongoose.connection.db;
  const users = db.collection('users');
  if (await users.findOne({ email }))
    throw new Error(
      'An account with this email already exists; this command never promotes or overwrites accounts',
    );
  await users.createIndex({ email: 1 }, { unique: true });
  const now = new Date(),
    _id = new mongoose.Types.ObjectId();
  const passwordHash = await hash(
    password,
    Number(process.env.SALT_ROUND ?? 12),
  );
  await users.insertOne({
    _id,
    fullName: name,
    email,
    passwordHash,
    role: 'Client',
    provider: 'password',
    accountType: 'Admin',
    authVersion: 0,
    twoFactorEnabled: false,
    status: 'Active',
    termsAcceptedAt: now,
    emailVerifiedAt: now,
    profileRevision: 0,
    profileComplete: false,
    createdAt: now,
    updatedAt: now,
  });
  await db
    .collection('administrationaudits')
    .insertOne({
      _id: randomUUID(),
      actorId: 'operator',
      action: 'admin.created',
      targetId: String(_id),
      at: now,
      detail: { method: 'explicit-local-command' },
    });
  process.stdout.write(`Administrator created: ${String(_id)}\n`);
} finally {
  await mongoose.disconnect();
}

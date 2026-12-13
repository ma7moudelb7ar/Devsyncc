# S3 service

`S3Module` exports an injectable `S3Service` built on the official Nest `S3Disk`. The root app imports the module. Feature modules that use the service must import `S3Module` too. Construction validates configuration but makes no AWS request. This storage module itself adds no public upload/delete operations; [profile endpoints](developer-profiles.md) wrap it with permissions and stronger image processing.

## Existing configuration

| Existing variable          | Usage                                                              |
| -------------------------- | ------------------------------------------------------------------ |
| `AWS_REGION`               | AWS signing region and regional S3 endpoint                        |
| `AWS_ACCESS_KEY_ID`        | Access key passed explicitly to the disk                           |
| `AWS_SECRET_ACCESS_KEY_ID` | Secret passed explicitly; the name is preserved exactly            |
| `AWS_BUCKET`               | Bucket for all operations                                          |
| `AWS_APPLICATION`          | Prefix isolating this application's objects inside the bucket      |
| `S3_BASE_URL`              | HTTPS public bucket/CDN base for file URLs, not an S3 API endpoint |

For example, with application `dev-sync`, a stored key `developers/user-1/avatar/random.png` corresponds to S3 object `dev-sync/developers/user-1/avatar/random.png`. Persist the **relative key** returned by the service for future reads/deletion. Public URLs append the application prefix once, including when `S3_BASE_URL` already ends in that prefix. Optional leading/trailing slashes in `AWS_APPLICATION` are normalized.

No environment variable was renamed and no real `.env` value was changed. All six values are validated by the disk factory during startup, and diagnostics contain names only. Writes request `AES256` server-side encryption. Requests have a 20-second timeout per attempt and three attempts for transient failures, provided by Nest Storage.

## Methods

| Method                                      | Behavior                                                                                                                                                   |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createKey(folder?, extension?)`            | Generates a UUID key under a controlled folder; never uses a client filename                                                                               |
| `uploadFile(input)`                         | Uploads a buffer, string or stream with an explicit MIME type; returns key, URL, size, type and optional ETag                                              |
| `uploadFiles(inputs)`                       | Uploads up to 100 files in input order; attempts to delete earlier uploads if a later write fails                                                          |
| `uploadImage(file, folder?)`                | Checks JPEG/PNG/WebP signature, declared MIME type if supplied, and maximum 2 MiB; derives the extension from the detected type                            |
| `uploadImages(files, folder?)`              | Validates all images before writing, accepts up to five, and preserves selection order for covers                                                          |
| `getFile(key, options?)`                    | Returns metadata and a readable stream; supports byte ranges                                                                                               |
| `getFileBuffer(key)`                        | Reads the entire object into memory; use `getFile` for larger files                                                                                        |
| `getFileMetadata(key)`                      | Returns size, MIME type, metadata and modification details                                                                                                 |
| `fileExists(key)`                           | Returns false for a missing object; permissions/connection failures remain errors                                                                          |
| `deleteFile(key)` / `deleteFiles(keys)`     | Deletes one or several relative keys; missing objects are ignored; partial S3 rejection raises an error                                                    |
| `listFiles({ prefix?, cursor?, limit? })`   | Lists one page within the application prefix; limits are 1–1000 and cursor is passed to the next call                                                      |
| `copyFile(from, to)` / `moveFile(from, to)` | Copies/moves within the application; callers control the destination and must avoid overwriting referenced objects                                         |
| `getPublicUrl(key)`                         | Builds a URL under the configured public base                                                                                                              |
| `getKeyFromUrl(url)`                        | Converts only canonical URLs under that public base back to relative keys; rejects other hosts/applications, credentials and query strings                 |
| `getSignedDownloadUrl(key, options?)`       | Signs a temporary GET URL; optional `filename` and `expiresInSeconds`                                                                                      |
| `getSignedUploadUrl(input)`                 | Generates an `incoming/` UUID key by default and signs a PUT URL bound to the provided MIME type and exact byte size; returns key, URL, headers and expiry |

Signed links default to five minutes and accept integer lifetimes from one second to one hour. Public expiry options are **seconds**; the service converts them to Nest Storage's milliseconds. Signing makes no AWS request and does not prove an object exists. All methods that perform I/O reject promises with sanitized `S3ServiceError` codes; pure key/URL helpers throw synchronously. Error codes are in `src/storage/s3.errors.ts`; future feature controllers translate them into their localized API messages.

## Integration rules

Import `S3Module` and inject `S3Service`. Build folders from authenticated user IDs and server-owned item IDs. The storage prefix isolates applications, but it does **not** authorize users: feature endpoints must check ownership before accessing a stored key or issuing a signed URL. Do not accept an arbitrary client key or URL for deletion.

```ts
const uploaded = await this.s3.uploadImage(file, `developers/${userId}/avatar`);
// Persist uploaded.key with the profile after validation.
// If that database save fails, delete uploaded.key before reporting failure.
```

Read returned streams to completion or destroy them to release connections. Batch rollback is compensating cleanup, not a transaction across S3 and MongoDB. If cleanup itself fails, the service reports `S3_UPLOAD_ROLLBACK_FAILED` and emits a sanitized diagnostic; reconciliation/lifecycle cleanup is still needed for failed/abandoned uploads and ambiguous network timeouts. S3 moves are copy followed by delete and can leave both objects if deletion fails.

Image validation checks signatures and size; it is not full image decoding or antivirus scanning. Generic `uploadFile` is not restricted to images. A direct signed PUT must be verified after upload (actual content, size, owner and target key) before attaching it to a public profile. A MIME header alone does not establish the file's real format. Do not expose incoming uploads as validated profile assets.

The module does not change bucket ACLs/policies, public access, CORS, lifecycle rules, or IAM. `getPublicUrl` only constructs a URL: the bucket/CDN must already allow the intended reads. Direct browser PUTs additionally need bucket CORS and must send the returned headers, including encryption headers. Use appropriate IAM permissions for Put/Get/Delete/List operations. Neither a prefix nor a signed URL establishes that a bucket's `incoming/` objects are private; bucket policy must enforce the intended visibility. Signed URLs are temporary credentials and should not be logged.

## Verification

Unit tests use `InMemoryDisk`. `test/s3.e2e-spec.ts` wires the real module and S3 signer with mocked `fetch`, verifying namespace, credentials mapping, encryption headers, URL expiry, listing and partial deletion errors. No test reads the real `.env`, contacts AWS or modifies the real bucket.

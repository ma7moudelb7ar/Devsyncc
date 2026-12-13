# Profile preparation US10 to US12

US10–US12 are now implemented. See [developer profiles](developer-profiles.md) for API routes, request formats, permissions, completion flags, storage and integration boundaries.

## Approved limits

| Area                   | Limit                                                            |
| ---------------------- | ---------------------------------------------------------------- |
| Full name              | Required, up to 100 characters                                   |
| Professional headline  | Required, up to 80 characters                                    |
| About                  | Optional, up to 1000 characters                                  |
| Profile skills         | Required, 1-20 entries from the shared catalog                   |
| Years of experience    | Required whole number, 0-50; zero is valid                       |
| Country                | Optional dropdown value                                          |
| Profile links          | Optional, up to 3 HTTP/HTTPS URLs                                |
| Profile photo          | Optional JPEG/PNG/WebP, up to 2 MiB                              |
| Portfolio title        | Required, up to 100 characters                                   |
| Portfolio description  | Optional, up to 1000 characters                                  |
| Portfolio technologies | Required, 1-10 entries from the same skill catalog               |
| Portfolio links        | Optional HTTP/HTTPS project and source-code URLs                 |
| Portfolio images       | Optional, up to 5 images of 2 MiB each; first image is the cover |
| Portfolio items        | Maximum 20 per developer; newest first                           |

## Initial skill catalog

The catalog contains 67 entries with stable IDs. The authoritative data is in [initial-skills.ts](../src/skills/initial-skills.ts). `SkillsModule` seeds missing IDs during application startup; existing catalog edits/deactivation are preserved. Profiles and portfolio technologies use this shared catalog.

| Category                  | Entries                                                                                                                      |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Languages                 | JavaScript, TypeScript, Python, Java, C#, C++, C, PHP, Go, Rust, Dart, Kotlin, Swift                                         |
| Frontend                  | HTML, CSS, React, Angular, Vue.js, Next.js, Nuxt, Svelte, Tailwind CSS, Bootstrap, Sass                                      |
| Backend and APIs          | Node.js, NestJS, Express, Fastify, Django, FastAPI, Flask, Spring Boot, ASP.NET Core, Laravel, GraphQL, REST API, WebSockets |
| Mobile                    | Flutter, React Native, Android, iOS                                                                                          |
| Databases and data access | MongoDB, Mongoose, PostgreSQL, MySQL, SQLite, SQL Server, Redis, Firebase, Prisma                                            |
| Cloud and DevOps          | Docker, Kubernetes, AWS, Microsoft Azure, Google Cloud, Linux, GitHub Actions, Terraform                                     |
| Testing                   | Vitest, Jest, Playwright, Cypress, Selenium, pytest                                                                          |
| Tools                     | Git, Figma, Postman                                                                                                          |

Storage behavior and methods are documented in [S3 service](s3-service.md); feature endpoints and authorization are implemented by `ProfilesModule`.

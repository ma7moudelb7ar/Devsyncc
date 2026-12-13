export type SkillCategory =
  | 'languages'
  | 'frontend'
  | 'backend'
  | 'mobile'
  | 'databases'
  | 'cloud-devops'
  | 'testing'
  | 'tools';
export interface InitialSkill {
  readonly id: string;
  readonly name: string;
  readonly category: SkillCategory;
}

// Initial catalog, shared by profile skills and portfolio
// technologies. IDs are stable; labels can change without breaking references.
// SkillsRepository seeds missing IDs at startup without overwriting edits.
export const INITIAL_SKILLS: readonly InitialSkill[] = Object.freeze([
  { id: 'javascript', name: 'JavaScript', category: 'languages' },
  { id: 'typescript', name: 'TypeScript', category: 'languages' },
  { id: 'python', name: 'Python', category: 'languages' },
  { id: 'java', name: 'Java', category: 'languages' },
  { id: 'csharp', name: 'C#', category: 'languages' },
  { id: 'cpp', name: 'C++', category: 'languages' },
  { id: 'c', name: 'C', category: 'languages' },
  { id: 'php', name: 'PHP', category: 'languages' },
  { id: 'go', name: 'Go', category: 'languages' },
  { id: 'rust', name: 'Rust', category: 'languages' },
  { id: 'dart', name: 'Dart', category: 'languages' },
  { id: 'kotlin', name: 'Kotlin', category: 'languages' },
  { id: 'swift', name: 'Swift', category: 'languages' },
  { id: 'html', name: 'HTML', category: 'frontend' },
  { id: 'css', name: 'CSS', category: 'frontend' },
  { id: 'react', name: 'React', category: 'frontend' },
  { id: 'angular', name: 'Angular', category: 'frontend' },
  { id: 'vue', name: 'Vue.js', category: 'frontend' },
  { id: 'nextjs', name: 'Next.js', category: 'frontend' },
  { id: 'nuxt', name: 'Nuxt', category: 'frontend' },
  { id: 'svelte', name: 'Svelte', category: 'frontend' },
  { id: 'tailwindcss', name: 'Tailwind CSS', category: 'frontend' },
  { id: 'bootstrap', name: 'Bootstrap', category: 'frontend' },
  { id: 'sass', name: 'Sass', category: 'frontend' },
  { id: 'nodejs', name: 'Node.js', category: 'backend' },
  { id: 'nestjs', name: 'NestJS', category: 'backend' },
  { id: 'express', name: 'Express', category: 'backend' },
  { id: 'fastify', name: 'Fastify', category: 'backend' },
  { id: 'django', name: 'Django', category: 'backend' },
  { id: 'fastapi', name: 'FastAPI', category: 'backend' },
  { id: 'flask', name: 'Flask', category: 'backend' },
  { id: 'spring-boot', name: 'Spring Boot', category: 'backend' },
  { id: 'aspnet-core', name: 'ASP.NET Core', category: 'backend' },
  { id: 'laravel', name: 'Laravel', category: 'backend' },
  { id: 'graphql', name: 'GraphQL', category: 'backend' },
  { id: 'rest-api', name: 'REST API', category: 'backend' },
  { id: 'websockets', name: 'WebSockets', category: 'backend' },
  { id: 'flutter', name: 'Flutter', category: 'mobile' },
  { id: 'react-native', name: 'React Native', category: 'mobile' },
  { id: 'android', name: 'Android', category: 'mobile' },
  { id: 'ios', name: 'iOS', category: 'mobile' },
  { id: 'mongodb', name: 'MongoDB', category: 'databases' },
  { id: 'mongoose', name: 'Mongoose', category: 'databases' },
  { id: 'postgresql', name: 'PostgreSQL', category: 'databases' },
  { id: 'mysql', name: 'MySQL', category: 'databases' },
  { id: 'sqlite', name: 'SQLite', category: 'databases' },
  { id: 'sql-server', name: 'SQL Server', category: 'databases' },
  { id: 'redis', name: 'Redis', category: 'databases' },
  { id: 'firebase', name: 'Firebase', category: 'databases' },
  { id: 'prisma', name: 'Prisma', category: 'databases' },
  { id: 'docker', name: 'Docker', category: 'cloud-devops' },
  { id: 'kubernetes', name: 'Kubernetes', category: 'cloud-devops' },
  { id: 'aws', name: 'AWS', category: 'cloud-devops' },
  { id: 'azure', name: 'Microsoft Azure', category: 'cloud-devops' },
  { id: 'google-cloud', name: 'Google Cloud', category: 'cloud-devops' },
  { id: 'linux', name: 'Linux', category: 'cloud-devops' },
  { id: 'github-actions', name: 'GitHub Actions', category: 'cloud-devops' },
  { id: 'terraform', name: 'Terraform', category: 'cloud-devops' },
  { id: 'vitest', name: 'Vitest', category: 'testing' },
  { id: 'jest', name: 'Jest', category: 'testing' },
  { id: 'playwright', name: 'Playwright', category: 'testing' },
  { id: 'cypress', name: 'Cypress', category: 'testing' },
  { id: 'selenium', name: 'Selenium', category: 'testing' },
  { id: 'pytest', name: 'pytest', category: 'testing' },
  { id: 'git', name: 'Git', category: 'tools' },
  { id: 'figma', name: 'Figma', category: 'tools' },
  { id: 'postman', name: 'Postman', category: 'tools' },
]);

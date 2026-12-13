import type { IdentityUser } from '../../users/user.schema.js';
export interface AuthContext {
  user: IdentityUser;
  sessionId: string;
}

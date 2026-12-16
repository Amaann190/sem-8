import type { AuthResponse, User } from "@workspace/api-client-react";

/**
 * The generated `User` type is missing fields the server really sends. This local extension
 * (the generated files are not edited) lets the app read them without `as any` casts.
 */
export type AppUser = User & {
  mustChangePassword?: boolean;
  /** Legacy role text; `systemRole` is the canonical value. */
  role?: string | null;
  isDelegatedAdmin?: boolean;
  portalMode?: string | null;
};

/** Login / refresh response: the server also reports `mustChangePassword` at the top level. */
export type AppAuthResponse = Omit<AuthResponse, "user"> & {
  user: AppUser;
  mustChangePassword?: boolean;
};

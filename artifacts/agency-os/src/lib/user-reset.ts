/**
 * Who sees the "Reset password" action on the Team page (Phase 6 follow-up).
 *
 * The server decides in the end (`POST /api/users/:id/reset-password` needs `users.manage`, refuses your own
 * account and answers 403 for an administrator target unless the caller is a Super Admin). This only decides
 * whether to offer the button, so a person is not shown an action that is certain to be refused. The server also
 * refuses a target with more access than the caller; that depends on roles this page does not load, so the page
 * shows the server's message then.
 */
import { isManagerRole, isSuperAdminRole } from "@workspace/permissions";

interface AccountLike {
  id?: string | null;
  systemRole?: string | null;
  role?: string | null;
  isDelegatedAdmin?: boolean | null;
}

/** A root account is a Super Admin by `systemRole` or by the legacy `role` text. */
export function isRootAccount(account: AccountLike | null | undefined): boolean {
  return Boolean(account) && (isSuperAdminRole(account?.systemRole) || isSuperAdminRole(account?.role));
}

/** True when the viewer should be offered "Reset password" for `target`. */
export function canResetPassword(viewer: AccountLike | null | undefined, target: AccountLike | null | undefined): boolean {
  if (!viewer || !target) return false;
  if (viewer.id && viewer.id === target.id) return false; // use "Change password" for your own account
  if (isRootAccount(viewer)) return true;
  // Everyone else (a delegated administrator) cannot reset a root, delegated or manager-class account.
  if (!viewer.isDelegatedAdmin) return false;
  if (isRootAccount(target) || target.isDelegatedAdmin) return false;
  if (isManagerRole(target.systemRole) || isManagerRole(target.role)) return false;
  return true;
}

/** What `POST /api/users/:id/reset-password` answers. */
export interface ResetPasswordResult {
  userId: string;
  temporaryPassword: string;
  mustChangePassword?: boolean;
}

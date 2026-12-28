import {
  getListAssignableUsersQueryKey, getListUsersQueryKey, useListAssignableUsers, useListUsers,
} from "@workspace/api-client-react";
import type { AssignableUser } from "@workspace/api-client-react";
import { useAuth } from "@/App";
import { canManageModule, isManagerOrAdminRole } from "@/lib/permissions";

/**
 * People to offer in an "assign to" picker. Accounts that manage the team read the team list; everyone else reads the
 * names-only list, because GET /users answers them with 403.
 */
export function useAssignableUsers({ enabled = true }: { enabled?: boolean } = {}): AssignableUser[] | undefined {
  const { user } = useAuth();
  const canViewTeam = isManagerOrAdminRole(user) || canManageModule(user, "team");
  const active = enabled && Boolean(user);
  const { data: team } = useListUsers({
    query: { queryKey: getListUsersQueryKey(), enabled: active && canViewTeam },
  });
  const { data: names } = useListAssignableUsers({
    query: { queryKey: getListAssignableUsersQueryKey(), enabled: active && !canViewTeam },
  });
  return canViewTeam ? team : names;
}

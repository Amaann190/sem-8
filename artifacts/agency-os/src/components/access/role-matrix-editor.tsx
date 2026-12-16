import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  useGetRoleMatrix,
  useSetRolePermissions,
  getGetRoleMatrixQueryKey,
} from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Key } from "lucide-react";
import { cn } from "@/lib/utils";
import { serverMessage } from "@/lib/server-error";

const SCOPES = ["OWN", "ASSIGNED", "TEAM", "DEPARTMENT", "PROJECT", "ORG"] as const;

/** permissionId -> scope. */
type DraftMap = Record<string, string>;

/**
 * Owner-editable role permission matrix.
 * `draft === null` means "untouched": the grid shows the saved permissions of the selected role. Once the
 * user changes anything the draft (even an empty one) is what gets saved, so the last permission of a role
 * can be switched off.
 */
export function RoleMatrixEditor({ isRootAdmin, onSaved }: { isRootAdmin: boolean; onSaved: () => void }) {
  const qc = useQueryClient();
  const [selectedRoleId, setSelectedRoleId] = useState<string>("");
  const [draft, setDraft] = useState<DraftMap | null>(null);

  const { data: matrix, isLoading } = useGetRoleMatrix();
  const saveMutation = useSetRolePermissions();

  const roles = matrix?.roles ?? [];
  const permissions = matrix?.permissions ?? [];
  const activeRoleId = selectedRoleId || roles[0]?.id || "";

  const savedMap = useMemo<DraftMap>(() => {
    const map: DraftMap = {};
    for (const rp of matrix?.rolePermissions ?? []) {
      if (rp.roleId === activeRoleId) map[rp.permissionId] = rp.scope || "ORG";
    }
    return map;
  }, [matrix, activeRoleId]);

  const effectiveMap = draft ?? savedMap;
  const modules = Array.from(new Set(permissions.map((p) => p.module ?? "other")));

  const selectRole = (roleId: string) => {
    setSelectedRoleId(roleId);
    setDraft(null);
  };

  async function saveMatrix() {
    if (!activeRoleId || saveMutation.isPending) return;
    const payload = Object.entries(effectiveMap).map(([permissionId, scope]) => ({ permissionId, scope }));
    try {
      await saveMutation.mutateAsync({ id: activeRoleId, data: { permissions: payload } });
      toast.success("Role permission matrix saved & sessions refreshed");
      setDraft(null);
      await qc.invalidateQueries({ queryKey: getGetRoleMatrixQueryKey() });
      onSaved();
    } catch (err: unknown) {
      toast.error(serverMessage(err, "Failed to save role permissions"));
    }
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <CardTitle className="text-sm flex items-center gap-2">
              <Key className="h-4 w-4 text-primary" /> Owner-Editable Role Permission Matrix
            </CardTitle>
            <CardDescription className="text-xs">
              Configure granular action permissions and scopes per role. Changes revoke active sessions immediately.
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <select
              value={activeRoleId}
              onChange={(e) => selectRole(e.target.value)}
              aria-label="Role"
              className="h-8 rounded-md border border-border bg-background px-2.5 text-xs font-medium"
            >
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
            <Button
              type="button"
              size="sm"
              className="h-8 text-xs"
              disabled={!isRootAdmin || saveMutation.isPending || !activeRoleId}
              onClick={saveMatrix}
            >
              {saveMutation.isPending ? "Saving…" : "Save Role Matrix"}
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="py-8 text-center text-xs text-muted-foreground">Loading permission matrix…</div>
        ) : (
          <div className="overflow-x-auto border rounded-lg">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-muted/50 border-b">
                  <th className="py-2 px-3 text-left font-semibold">Module</th>
                  <th className="py-2 px-3 text-left font-semibold">Action Permissions & Scope</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {modules.map((mod) => {
                  const modPerms = permissions.filter((p) => (p.module ?? "other") === mod);
                  return (
                    <tr key={mod} className="hover:bg-muted/20">
                      <td className="py-2.5 px-3 font-semibold uppercase tracking-wide text-[11px] text-muted-foreground align-top w-36">
                        {mod.replace(/_/g, " ")}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="flex flex-wrap gap-2">
                          {modPerms.map((perm) => {
                            const enabled = Boolean(effectiveMap[perm.id]);
                            const scope = effectiveMap[perm.id] || "ORG";
                            return (
                              <div
                                key={perm.id}
                                className={cn(
                                  "flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px]",
                                  enabled ? "border-primary/40 bg-primary/5" : "border-border bg-background",
                                )}
                              >
                                <input
                                  type="checkbox"
                                  checked={enabled}
                                  disabled={!isRootAdmin}
                                  aria-label={`${mod} ${perm.action ?? perm.code}`}
                                  onChange={(e) => {
                                    const next = { ...effectiveMap };
                                    if (e.target.checked) next[perm.id] = scope;
                                    else delete next[perm.id];
                                    setDraft(next);
                                  }}
                                />
                                <span className="font-medium">{perm.action ?? perm.code}</span>
                                {enabled && (
                                  <select
                                    value={scope}
                                    disabled={!isRootAdmin}
                                    aria-label={`${perm.code} scope`}
                                    onChange={(e) => setDraft({ ...effectiveMap, [perm.id]: e.target.value })}
                                    className="bg-transparent text-[10px] font-mono text-primary outline-none"
                                  >
                                    {SCOPES.map((sc) => (
                                      <option key={sc} value={sc}>
                                        {sc}
                                      </option>
                                    ))}
                                  </select>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

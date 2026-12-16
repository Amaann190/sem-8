// Module switches and their permission bundles are defined once in @workspace/permissions
// (lib/permissions/src/index.ts). This file only re-exports them under the names the routes already use.
export {
  DEFAULT_EMPLOYEE_MODULES,
  normalizeModuleKey,
  parseConfiguredModules,
  getEffectiveModules,
  getModulePermissions,
  hasConfiguredModule,
  canManageModuleSection,
  canManageTaskWorkspace,
} from "@workspace/permissions";

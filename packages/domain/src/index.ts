export const tenantRoles = ["admin", "member"] as const;
export type TenantRole = (typeof tenantRoles)[number];

export function canManageCompany(role: TenantRole): boolean {
  return role === "admin";
}

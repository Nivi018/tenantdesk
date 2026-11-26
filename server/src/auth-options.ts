import type { BetterAuthOptions } from "better-auth";

export const authOptions = {
  appName: "TenantDesk",
  emailAndPassword: { enabled: true, disableSignUp: true },
} satisfies BetterAuthOptions;

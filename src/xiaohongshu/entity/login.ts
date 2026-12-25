import { z } from "zod";

export const loginStatusResult = z.strictObject({
  status: z.enum(["authenticated", "guest", "login_required", "verification_required", "access_restricted", "rate_limited", "unknown"]),
  message: z.string(),
});

export type LoginStatus = z.infer<typeof loginStatusResult>;

export const loginCheckResult = loginStatusResult.extend({
  homepageNote: z.enum(["readable", "unavailable", "skipped", "unknown"]),
});

export type LoginCheckResult = z.infer<typeof loginCheckResult>;

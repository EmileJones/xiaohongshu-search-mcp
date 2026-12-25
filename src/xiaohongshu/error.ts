export type ErrorCode =
  | "invalid_input" | "stale_page"
  | "login_required" | "verification_required" | "access_restricted" | "rate_limited"
  | "comment_unavailable" | "note_unavailable" | "image_index_out_of_range" | "image_index_unavailable"
  | "image_source_rejected" | "image_too_large" | "unsupported_image_type" | "image_unavailable"
  | "timeout" | "unknown_access_state" | "internal_error";

export class XiaohongshuError extends Error {
  constructor(readonly code: ErrorCode, message: string) {
    super(message);
  }
}

export function mapError(error: unknown): { code: ErrorCode; message: string } {
  return error instanceof XiaohongshuError
    ? { code: error.code, message: error.message }
    : { code: "internal_error", message: "小红书工具未能完成操作。" };
}

export function remainingTime(deadline: number): number {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new XiaohongshuError("timeout", "小红书网页操作超时。");
  return remaining;
}

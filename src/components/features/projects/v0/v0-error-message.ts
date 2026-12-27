import type { TFunction } from "i18next";
import { V0ServiceError } from "#/api/v0-service/v0-service.api";
import { I18nKey } from "#/i18n/declaration";

/** One sentence for whatever a v0 call threw, in the user's language. */
export function v0ErrorMessage(error: unknown, t: TFunction): string {
  if (error instanceof V0ServiceError) {
    if (error.code === "unauthorized") return t(I18nKey.V0$TOKEN_INVALID);
    if (error.code === "not_connected") return t(I18nKey.V0$NOT_CONNECTED);
    if (error.code === "timeout") return t(I18nKey.V0$TIMEOUT);
    if (error.code === "aborted") return t(I18nKey.V0$STOPPED);
    return t(I18nKey.V0$FAILED, { reason: error.message });
  }
  const reason = error instanceof Error ? error.message : String(error);
  return t(I18nKey.V0$FAILED, { reason });
}

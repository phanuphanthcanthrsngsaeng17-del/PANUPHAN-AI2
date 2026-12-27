import React from "react";
import { useTranslation } from "react-i18next";
import { BrandButton } from "#/components/features/settings/brand-button";
import { I18nKey } from "#/i18n/declaration";
import { formControlFieldClassName } from "#/utils/form-control-classes";
import { cn } from "#/utils/utils";

interface V0ConnectFormProps {
  isConnecting: boolean;
  errorMessage: string | null;
  onConnect: (apiKey: string) => void;
}

/** Paste a v0 API key: the server checks it with v0 and keeps it there. */
export function V0ConnectForm({
  isConnecting,
  errorMessage,
  onConnect,
}: V0ConnectFormProps) {
  const { t } = useTranslation("openhands");
  const [apiKey, setApiKey] = React.useState("");
  const trimmed = apiKey.trim();

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!trimmed || isConnecting) return;
    onConnect(trimmed);
  };

  return (
    <form
      data-testid="v0-connect-form"
      className="flex flex-col gap-2 rounded-lg border border-control bg-base-secondary px-4 py-3"
      onSubmit={submit}
    >
      <label
        htmlFor="v0-api-key"
        className="text-sm font-medium text-foreground"
      >
        {t(I18nKey.V0$TOKEN_LABEL)}
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <input
          id="v0-api-key"
          data-testid="v0-api-key-input"
          type="password"
          autoComplete="off"
          spellCheck={false}
          className={cn(formControlFieldClassName, "max-w-96 flex-1")}
          value={apiKey}
          disabled={isConnecting}
          onChange={(event) => setApiKey(event.target.value)}
        />
        <BrandButton
          testId="v0-connect"
          type="submit"
          variant="primary"
          isDisabled={!trimmed || isConnecting}
          aria-busy={isConnecting}
        >
          {t(I18nKey.V0$CONNECT)}
        </BrandButton>
      </div>
      <p className="text-xs text-muted">{t(I18nKey.V0$TOKEN_HELP)}</p>
      {errorMessage ? (
        <p role="alert" className="text-sm text-danger">
          {errorMessage}
        </p>
      ) : null}
    </form>
  );
}

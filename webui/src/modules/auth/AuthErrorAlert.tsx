import { AlertCircle } from 'lucide-react';

type AuthErrorAlertProps = {
  errorMessage: string;
};

/** Rendered by the auth module's LoginForm and SetupForm to surface submit and session errors. */
export default function AuthErrorAlert({ errorMessage }: AuthErrorAlertProps) {
  const safeMessage =
    typeof errorMessage === 'string'
      ? errorMessage
      : errorMessage && typeof errorMessage === 'object' && 'message' in (errorMessage as Record<string, unknown>)
        ? String((errorMessage as Record<string, unknown>).message ?? '')
        : '';

  if (!safeMessage) {
    return null;
  }

  return (
    <div
      role="alert"
      className="flex items-start gap-2.5 rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-destructive"
    >
      <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
      <p className="text-sm leading-relaxed">{safeMessage}</p>
    </div>
  );
}

import { zodResolver } from "@hookform/resolvers/zod";
import { LogIn } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { useNavigate, useSearchParams } from "react-router";
import { z } from "zod";

import { Button } from "@/components/ui/button";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { useLogin } from "@/features/auth/api";
import { AuthLayout } from "@/features/auth/components/AuthLayout";
import { safeNextPath } from "@/features/auth/rules";
import { errorMessage, isApiError } from "@/lib/api/client";
import { useNow } from "@/lib/hooks";
import { ar } from "@/lib/i18n/ar";

/** 429 too_many_attempts → when the next attempt is allowed (detail.retry_after_seconds, else Retry-After ≈ 15 min). */
function retryUntil(err: unknown): number | null {
  if (!isApiError(err) || err.status !== 429) return null;
  const detail = (err.detail && typeof err.detail === "object" ? err.detail : {}) as { retry_after_seconds?: unknown };
  const secs = Number(detail.retry_after_seconds);
  return Date.now() + (Number.isFinite(secs) && secs > 0 ? secs : 15 * 60) * 1000;
}

const schema = z.object({
  email: z.string().trim().min(1, ar.validation.required),
  password: z.string().min(1, ar.validation.required),
});
type LoginValues = z.infer<typeof schema>;

export default function LoginPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const login = useLogin();
  const form = useForm<LoginValues>({ resolver: zodResolver(schema), defaultValues: { email: "", password: "" } });
  const [lockedUntil, setLockedUntil] = useState<number | null>(null);
  const now = useNow(lockedUntil ? 1000 : 60_000);
  const lockMinutes = lockedUntil && lockedUntil > now ? Math.max(1, Math.ceil((lockedUntil - now) / 60_000)) : 0;

  const onSubmit = form.handleSubmit((values) =>
    login.mutate(values, {
      onSuccess: () => void navigate(safeNextPath(params.get("next")), { replace: true }),
      onError: (err) => setLockedUntil(retryUntil(err)),
    }),
  );
  const message = !login.isError
    ? null
    : lockedUntil
      ? lockMinutes
        ? ar.auth.tooManyAttempts(lockMinutes)
        : ar.auth.canRetryNow
      : errorMessage(login.error);

  return (
    <AuthLayout title={ar.auth.loginTitle} subtitle={ar.auth.loginSubtitle}>
      <Form {...form}>
        <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
          <FormField
            control={form.control}
            name="email"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{ar.auth.email}</FormLabel>
                <FormControl>
                  <Input type="email" autoComplete="username" autoFocus {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="password"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{ar.auth.password}</FormLabel>
                <FormControl>
                  <Input type="password" autoComplete="current-password" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          {message ? (
            <p role="alert" className="rounded-md bg-bad-soft px-3 py-2 text-sm text-bad" data-testid="login-error">
              {message}
            </p>
          ) : null}
          <Button type="submit" disabled={login.isPending || lockMinutes > 0} className="mt-2">
            <LogIn className="rtl:-scale-x-100" aria-hidden />
            {login.isPending ? ar.auth.submitting : ar.auth.submit}
          </Button>
        </form>
      </Form>
    </AuthLayout>
  );
}

import { zodResolver } from "@hookform/resolvers/zod";
import { UserRoundPlus } from "lucide-react";
import { useForm } from "react-hook-form";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { z } from "zod";

import { Button } from "@/components/ui/button";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { useBootstrap } from "@/features/auth/api";
import { AuthLayout } from "@/features/auth/components/AuthLayout";
import { PASSWORD_MIN } from "@/features/auth/rules";
import { errorMessage } from "@/lib/api/client";
import { ar } from "@/lib/i18n/ar";



const schema = z
  .object({
    name: z.string().trim().min(1, ar.validation.required),
    email: z.string().trim().min(1, ar.validation.required).pipe(z.email(ar.validation.email)),
    password: z.string().min(PASSWORD_MIN, ar.validation.passwordMin(PASSWORD_MIN)),
    confirm: z.string(),
  })
  .refine((v) => v.password === v.confirm, { path: ["confirm"], error: ar.validation.passwordMismatch });
type SetupValues = z.infer<typeof schema>;

/** First run (needs_bootstrap): create the admin account, sign in, open the app. */
export default function SetupPage() {
  const navigate = useNavigate();
  const bootstrap = useBootstrap();
  const form = useForm<SetupValues>({
    resolver: zodResolver(schema),
    defaultValues: { name: "", email: "", password: "", confirm: "" },
  });

  const onSubmit = form.handleSubmit(({ name, email, password }) =>
    bootstrap.mutate(
      { name, email, password },
      {
        onSuccess: () => {
          toast.success(ar.setup.done);
          void navigate("/", { replace: true });
        },
      },
    ),
  );

  return (
    <AuthLayout title={ar.setup.title} subtitle={ar.setup.subtitle}>
      <Form {...form}>
        <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
          <FormField
            control={form.control}
            name="name"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{ar.setup.name}</FormLabel>
                <FormControl>
                  <Input autoComplete="name" autoFocus className="bidi-auto" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="email"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{ar.setup.email}</FormLabel>
                <FormControl>
                  <Input type="email" autoComplete="username" {...field} />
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
                <FormLabel>{ar.setup.password}</FormLabel>
                <FormControl>
                  <Input type="password" autoComplete="new-password" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="confirm"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{ar.setup.confirmPassword}</FormLabel>
                <FormControl>
                  <Input type="password" autoComplete="new-password" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          {bootstrap.isError ? (
            <p role="alert" className="rounded-md bg-bad-soft px-3 py-2 text-sm text-bad">
              {errorMessage(bootstrap.error)}
            </p>
          ) : null}
          <Button type="submit" disabled={bootstrap.isPending} className="mt-2">
            <UserRoundPlus aria-hidden />
            {bootstrap.isPending ? ar.setup.submitting : ar.setup.submit}
          </Button>
        </form>
      </Form>
    </AuthLayout>
  );
}

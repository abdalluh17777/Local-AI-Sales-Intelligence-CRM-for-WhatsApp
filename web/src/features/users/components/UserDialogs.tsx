import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { PASSWORD_MIN } from "@/features/auth/rules";
import { useCreateUser, useUpdateUser } from "@/features/users/api";
import { errorMessage } from "@/lib/api/client";
import type { Role, User } from "@/lib/api/contract";
import { ar } from "@/lib/i18n/ar";

const role = z.enum(["admin", "operator"]);
const password = z.string().min(PASSWORD_MIN, ar.validation.passwordMin(PASSWORD_MIN));

const createSchema = z.object({
  name: z.string().trim().min(1, ar.validation.required),
  email: z.string().trim().min(1, ar.validation.required).pipe(z.email(ar.validation.email)),
  password,
  role,
});
type CreateValues = z.infer<typeof createSchema>;

const editSchema = z.object({
  name: z.string().trim().min(1, ar.validation.required),
  role,
  is_active: z.boolean(),
});
type EditValues = z.infer<typeof editSchema>;

const resetSchema = z
  .object({ password, confirm: z.string() })
  .refine((v) => v.password === v.confirm, { path: ["confirm"], error: ar.validation.passwordMismatch });
type ResetValues = z.infer<typeof resetSchema>;

interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function RoleSelect({ value, onChange }: { value: Role; onChange: (r: Role) => void }) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as Role)}>
      <FormControl>
        <SelectTrigger className="w-full">
          <SelectValue />
        </SelectTrigger>
      </FormControl>
      <SelectContent>
        <SelectItem value="operator">{ar.roles.operator}</SelectItem>
        <SelectItem value="admin">{ar.roles.admin}</SelectItem>
      </SelectContent>
    </Select>
  );
}

function ErrorLine({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <p role="alert" className="rounded-md bg-bad-soft px-3 py-2 text-sm text-bad">
      {errorMessage(error)}
    </p>
  );
}

export function CreateUserDialog({ open, onOpenChange }: DialogProps) {
  const create = useCreateUser();
  const form = useForm<CreateValues>({
    resolver: zodResolver(createSchema),
    defaultValues: { name: "", email: "", password: "", role: "operator" },
  });
  const close = (o: boolean) => {
    if (!o) {
      form.reset();
      create.reset();
    }
    onOpenChange(o);
  };
  const onSubmit = form.handleSubmit((values) =>
    create.mutate(values, {
      onSuccess: () => {
        toast.success(ar.users.created);
        close(false);
      },
    }),
  );

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{ar.users.add}</DialogTitle>
          <DialogDescription>{ar.users.description}</DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{ar.users.name}</FormLabel>
                  <FormControl>
                    <Input className="bidi-auto" autoFocus {...field} />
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
                  <FormLabel>{ar.users.email}</FormLabel>
                  <FormControl>
                    <Input type="email" autoComplete="off" {...field} />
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
                  <FormLabel>{ar.users.password}</FormLabel>
                  <FormControl>
                    <Input type="password" autoComplete="new-password" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="role"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{ar.users.role}</FormLabel>
                  <RoleSelect value={field.value} onChange={field.onChange} />
                  <FormMessage />
                </FormItem>
              )}
            />
            <ErrorLine error={create.error} />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => close(false)}>
                {ar.common.cancel}
              </Button>
              <Button type="submit" disabled={create.isPending}>
                {create.isPending ? ar.common.saving : ar.common.add}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

export function EditUserDialog({ user, onOpenChange }: { user: User | null; onOpenChange: (open: boolean) => void }) {
  const update = useUpdateUser();
  const form = useForm<EditValues>({
    resolver: zodResolver(editSchema),
    values: user ? { name: user.name, role: user.role, is_active: user.is_active } : undefined,
  });
  const close = (o: boolean) => {
    if (!o) update.reset();
    onOpenChange(o);
  };
  const onSubmit = form.handleSubmit((values) => {
    if (!user) return;
    update.mutate(
      { id: user.id, ...values },
      {
        onSuccess: () => {
          toast.success(ar.users.updated);
          close(false);
        },
      },
    );
  });

  return (
    <Dialog open={user !== null} onOpenChange={close}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{ar.users.edit}</DialogTitle>
          <DialogDescription dir="ltr" className="text-end">
            {user?.email}
          </DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{ar.users.name}</FormLabel>
                  <FormControl>
                    <Input className="bidi-auto" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="role"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{ar.users.role}</FormLabel>
                  <RoleSelect value={field.value} onChange={field.onChange} />
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="is_active"
              render={({ field }) => (
                <FormItem className="flex flex-row items-center justify-between gap-4 rounded-lg border p-3">
                  <FormLabel>{ar.users.isActive}</FormLabel>
                  <FormControl>
                    <Switch checked={field.value} onCheckedChange={field.onChange} />
                  </FormControl>
                </FormItem>
              )}
            />
            <ErrorLine error={update.error} />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => close(false)}>
                {ar.common.cancel}
              </Button>
              <Button type="submit" disabled={update.isPending || !form.formState.isDirty}>
                {update.isPending ? ar.common.saving : ar.common.save}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

export function ResetPasswordDialog({ user, onOpenChange }: { user: User | null; onOpenChange: (open: boolean) => void }) {
  const update = useUpdateUser();
  const form = useForm<ResetValues>({ resolver: zodResolver(resetSchema), defaultValues: { password: "", confirm: "" } });
  const close = (o: boolean) => {
    if (!o) {
      form.reset();
      update.reset();
    }
    onOpenChange(o);
  };
  const onSubmit = form.handleSubmit(({ password: pw }) => {
    if (!user) return;
    update.mutate(
      { id: user.id, password: pw },
      {
        onSuccess: () => {
          toast.success(ar.users.passwordReset);
          close(false);
        },
      },
    );
  });

  return (
    <Dialog open={user !== null} onOpenChange={close}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{ar.users.resetPassword}</DialogTitle>
          <DialogDescription>{user?.name}</DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
            <FormField
              control={form.control}
              name="password"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{ar.users.newPassword}</FormLabel>
                  <FormControl>
                    <Input type="password" autoComplete="new-password" autoFocus {...field} />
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
                  <FormLabel>{ar.users.confirmPassword}</FormLabel>
                  <FormControl>
                    <Input type="password" autoComplete="new-password" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <ErrorLine error={update.error} />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => close(false)}>
                {ar.common.cancel}
              </Button>
              <Button type="submit" disabled={update.isPending}>
                {update.isPending ? ar.common.saving : ar.common.save}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

import { getCoreRowModel, getSortedRowModel, useReactTable, type ColumnDef, type SortingState } from "@tanstack/react-table";
import { EllipsisVertical, KeyRound, Pencil, Plus } from "lucide-react";
import { useMemo, useState } from "react";

import { DataTableShell } from "@/components/DataTableShell";
import { EmptyState } from "@/components/EmptyState";
import { Ltr } from "@/components/Ltr";
import { StatusChip } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useCurrentUser } from "@/features/auth/api";
import { AdminNotice } from "@/features/settings/components/SettingsSection";
import { useShifts } from "@/features/shifts/api";
import { useUsers } from "@/features/users/api";
import { CreateUserDialog, EditUserDialog, ResetPasswordDialog } from "@/features/users/components/UserDialogs";
import type { Shift, User } from "@/lib/api/contract";
import { formatDate, formatDateTime, formatDuration, formatRelative } from "@/lib/format";
import { useTableDensity } from "@/lib/hooks";
import { ar } from "@/lib/i18n/ar";

function UsersTable({ isAdmin }: { isAdmin: boolean }) {
  const me = useCurrentUser();
  const users = useUsers(isAdmin);
  const [density, setDensity] = useTableDensity("users");
  const [sorting, setSorting] = useState<SortingState>([]);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<User | null>(null);
  const [resetting, setResetting] = useState<User | null>(null);

  const columns = useMemo<ColumnDef<User>[]>(
    () => [
      {
        accessorKey: "name",
        header: ar.users.name,
        cell: ({ row }) => (
          <span className="flex items-center gap-2 font-medium">
            {row.original.name}
            {me && row.original.id === me.id ? (
              <span className="rounded-sm bg-brand-soft px-1.5 text-meta text-brand">{ar.users.you}</span>
            ) : null}
          </span>
        ),
      },
      { accessorKey: "email", header: ar.users.email, cell: ({ getValue }) => <Ltr>{String(getValue())}</Ltr> },
      { accessorKey: "role", header: ar.users.role, cell: ({ row }) => ar.roles[row.original.role] },
      {
        accessorKey: "is_active",
        header: ar.users.status,
        cell: ({ row }) =>
          row.original.is_active ? (
            <StatusChip tone="ok" label={ar.users.active} />
          ) : (
            <StatusChip tone="neutral" label={ar.users.inactive} />
          ),
      },
      {
        accessorKey: "last_login_at",
        header: ar.users.lastLogin,
        cell: ({ row }) =>
          row.original.last_login_at ? (
            <time dateTime={row.original.last_login_at} title={formatDateTime(row.original.last_login_at)}>
              {formatRelative(row.original.last_login_at)}
            </time>
          ) : (
            <span className="text-faint">{ar.users.never}</span>
          ),
      },
      {
        accessorKey: "created_at",
        header: ar.users.createdAt,
        cell: ({ row }) => <time dateTime={row.original.created_at}>{formatDate(row.original.created_at)}</time>,
      },
      {
        id: "actions",
        header: () => <span className="sr-only">{ar.users.actions}</span>,
        enableSorting: false,
        size: 56,
        cell: ({ row }) => (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={ar.users.rowActions(row.original.name)}>
                <EllipsisVertical aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => setEditing(row.original)}>
                <Pencil aria-hidden />
                {ar.users.edit}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setResetting(row.original)}>
                <KeyRound aria-hidden />
                {ar.users.resetPassword}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ),
      },
    ],
    [me],
  );

  const table = useReactTable({
    data: users.data ?? [],
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  return (
    <section aria-labelledby="users-title" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="users-title" className="text-section font-semibold">
            {ar.users.title}
          </h2>
          <p className="text-sm text-muted-foreground">{ar.users.description}</p>
        </div>
        {isAdmin ? (
          <Button onClick={() => setCreating(true)}>
            <Plus aria-hidden />
            {ar.users.add}
          </Button>
        ) : null}
      </div>
      {isAdmin ? (
        <DataTableShell
          table={table}
          label={ar.users.title}
          isLoading={users.isPending}
          error={users.error}
          onRetry={() => void users.refetch()}
          density={density}
          onDensityChange={setDensity}
          empty={<EmptyState compact title={ar.users.empty} className="border-0" />}
        />
      ) : (
        <AdminNotice />
      )}
      <CreateUserDialog open={creating} onOpenChange={setCreating} />
      <EditUserDialog user={editing} onOpenChange={(o) => !o && setEditing(null)} />
      <ResetPasswordDialog user={resetting} onOpenChange={(o) => !o && setResetting(null)} />
    </section>
  );
}

function ShiftsTable() {
  const shifts = useShifts(50);
  const [density, setDensity] = useTableDensity("shifts");
  const columns = useMemo<ColumnDef<Shift>[]>(
    () => [
      { accessorKey: "user_name", header: ar.shifts.user },
      {
        accessorKey: "started_at",
        header: ar.shifts.startedAt,
        cell: ({ row }) => <time dateTime={row.original.started_at}>{formatDateTime(row.original.started_at)}</time>,
      },
      {
        accessorKey: "ended_at",
        header: ar.shifts.endedAt,
        cell: ({ row }) =>
          row.original.ended_at ? (
            <time dateTime={row.original.ended_at}>{formatDateTime(row.original.ended_at)}</time>
          ) : (
            <StatusChip tone="ok" label={ar.shifts.running} />
          ),
      },
      {
        id: "duration",
        header: ar.shifts.duration,
        cell: ({ row }) => (
          <span dir="ltr">{formatDuration(row.original.started_at, row.original.ended_at ?? new Date().toISOString())}</span>
        ),
      },
      {
        accessorKey: "handover_note",
        header: ar.shifts.note,
        enableSorting: false,
        cell: ({ row }) => (
          <span className="block max-w-[28rem] truncate whitespace-normal line-clamp-2" dir="auto" title={row.original.handover_note ?? ""}>
            {row.original.handover_note || <span className="text-faint">—</span>}
          </span>
        ),
      },
    ],
    [],
  );
  const table = useReactTable({ data: shifts.data ?? [], columns, getCoreRowModel: getCoreRowModel() });

  return (
    <section aria-labelledby="shifts-title" className="flex flex-col gap-3">
      <div>
        <h2 id="shifts-title" className="text-section font-semibold">
          {ar.shifts.title}
        </h2>
        <p className="text-sm text-muted-foreground">{ar.shifts.description}</p>
      </div>
      <DataTableShell
        table={table}
        label={ar.shifts.title}
        isLoading={shifts.isPending}
        error={shifts.error}
        onRetry={() => void shifts.refetch()}
        density={density}
        onDensityChange={setDensity}
        maxHeight="28rem"
        empty={<EmptyState compact title={ar.shifts.empty} className="border-0" />}
      />
    </section>
  );
}

/** /settings/users: accounts (admin) and the shift history. */
export default function UsersSettingsPage() {
  const isAdmin = useCurrentUser()?.role === "admin";
  return (
    <div className="flex flex-col gap-8">
      <UsersTable isAdmin={isAdmin} />
      <ShiftsTable />
    </div>
  );
}

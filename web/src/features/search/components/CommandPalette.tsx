import { Building, Clock, Contact, Keyboard, MessageSquare, Moon, Play, Square } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useNavigate } from "react-router";

import { NAV_ITEMS } from "@/app/nav";
import { ClassBadge } from "@/components/ClassBadge";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useSearch } from "@/features/search/api";
import { useCurrentShift, useStartShift } from "@/features/shifts/api";
import { openShiftPanel } from "@/features/shifts/events";
import type { SearchResults } from "@/lib/api/contract";
import { formatRelative } from "@/lib/format";
import { useDebouncedValue } from "@/lib/hooks";
import { ar } from "@/lib/i18n/ar";
import { readJson, STORAGE_KEYS, writeJson } from "@/lib/storage";
import { matchesQuery } from "@/lib/text";
import { useTheme } from "@/lib/theme";

interface RecentItem {
  kind: "company" | "contact" | "message";
  id: string;
  label: string;
  to: string;
}

const MAX_RECENT = 6;

function pushRecent(item: RecentItem) {
  const list = readJson<RecentItem[]>(STORAGE_KEYS.recentSearch, []).filter(
    (r) => !(r.kind === item.kind && r.id === item.id),
  );
  writeJson(STORAGE_KEYS.recentSearch, [item, ...list].slice(0, MAX_RECENT));
}

/** Renders an FTS snippet: <mark>…</mark> from the server is highlighted; anything else is plain text. */
function Snippet({ text }: { text: string }) {
  const parts = text.split(/(<mark>.*?<\/mark>)/g).filter(Boolean);
  return (
    <span dir="auto" className="line-clamp-1">
      {parts.map((part, i) => {
        const m = /^<mark>(.*)<\/mark>$/.exec(part);
        return m ? (
          <mark key={i} className="rounded-xs bg-warn-soft px-0.5 text-foreground">
            {m[1]}
          </mark>
        ) : (
          <span key={i}>{part}</span>
        );
      })}
    </span>
  );
}

interface Action {
  id: string;
  label: string;
  icon: ReactNode;
  run: () => void;
  hint?: string;
}

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onShowShortcuts: () => void;
}

/**
 * Ctrl+K palette (DESIGN.md 3): actions, then companies, contacts and messages from GET /api/search
 * (120 ms debounce, server-side Arabic normalisation). Empty query shows recent items.
 */
export function CommandPalette({ open, onOpenChange, onShowShortcuts }: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const debounced = useDebouncedValue(query, 120);
  const search = useSearch(open ? debounced : "");
  const navigate = useNavigate();
  const { toggleTheme } = useTheme();
  const shift = useCurrentShift();
  const startShift = useStartShift();
  const [recent, setRecent] = useState<RecentItem[]>([]);

  function close() {
    onOpenChange(false);
    setQuery("");
  }

  function go(to: string, item?: RecentItem) {
    if (item) pushRecent(item);
    close();
    void navigate(to);
  }

  function closeThen(fn: () => void) {
    return () => {
      close();
      fn();
    };
  }

  const actions: Action[] = NAV_ITEMS.map((item) => {
    const Icon = item.icon;
    return { id: `go-${item.key}`, label: ar.search.goTo(item.label), icon: <Icon aria-hidden />, run: () => go(item.to) };
  });
  actions.push(
    shift.data
      ? { id: "shift-end", label: ar.shift.end, icon: <Square aria-hidden />, run: closeThen(openShiftPanel) }
      : { id: "shift-start", label: ar.shift.start, icon: <Play aria-hidden />, run: closeThen(() => startShift.mutate()) },
    { id: "theme", label: ar.search.toggleTheme, icon: <Moon aria-hidden />, run: closeThen(toggleTheme) },
    {
      id: "shortcuts",
      label: ar.search.showShortcuts,
      icon: <Keyboard aria-hidden />,
      hint: "Ctrl+/",
      run: closeThen(onShowShortcuts),
    },
  );

  const term = query.trim();
  const visibleActions = term ? actions.filter((a) => matchesQuery(a.label, term)) : actions;
  const results: SearchResults | undefined = term && search.data ? search.data : undefined;
  const searching = Boolean(term) && search.isFetching;

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) setQuery("");
        onOpenChange(o);
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="top-[15%] translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-[640px]"
        aria-describedby="palette-description"
        onOpenAutoFocus={() => setRecent(readJson<RecentItem[]>(STORAGE_KEYS.recentSearch, []))}
      >
        <DialogTitle className="sr-only">{ar.search.title}</DialogTitle>
        <DialogDescription id="palette-description" className="sr-only">
          {ar.search.description}
        </DialogDescription>
        <Command
          shouldFilter={false}
          loop
          label={ar.search.title}
          className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-meta [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-muted-foreground [&_[cmdk-item]]:py-2"
        >
          <CommandInput
            value={query}
            onValueChange={setQuery}
            placeholder={ar.search.placeholder}
            className="bidi-auto h-12 text-body"
          />
          <CommandList className="max-h-[min(60dvh,480px)]">
            <div aria-live="polite" className="sr-only">
              {searching ? ar.search.searching : ""}
            </div>
            <CommandEmpty>{searching ? ar.search.searching : ar.search.empty}</CommandEmpty>

            {!term && recent.length > 0 ? (
              <CommandGroup heading={ar.search.recent}>
                {recent.map((r) => (
                  <CommandItem key={`recent-${r.kind}-${r.id}`} value={`recent-${r.kind}-${r.id}`} onSelect={() => go(r.to, r)}>
                    <Clock aria-hidden />
                    <span dir="auto">{r.label}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}

            {visibleActions.length > 0 ? (
              <CommandGroup heading={ar.search.actions}>
                {visibleActions.map((a) => (
                  <CommandItem key={a.id} value={a.id} onSelect={a.run}>
                    {a.icon}
                    <span>{a.label}</span>
                    {a.hint ? <CommandShortcut dir="ltr">{a.hint}</CommandShortcut> : null}
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}

            {results && results.companies.length > 0 ? (
              <CommandGroup heading={ar.search.companies}>
                {results.companies.map((c) => (
                  <CommandItem
                    key={`company-${c.id}`}
                    value={`company-${c.id}`}
                    onSelect={() =>
                      go(`/companies/${encodeURIComponent(c.id)}`, { kind: "company", id: c.id, label: c.name, to: `/companies/${encodeURIComponent(c.id)}` })
                    }
                  >
                    <Building aria-hidden />
                    <span className="min-w-0 flex-1 truncate" dir="auto">
                      {c.name}
                    </span>
                    {c.city ? <span className="text-meta text-muted-foreground">{c.city}</span> : null}
                    {c.audit_class ? <ClassBadge value={c.audit_class} /> : null}
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}

            {results && results.contacts.length > 0 ? (
              <CommandGroup heading={ar.search.contacts}>
                {results.contacts.map((p) => (
                  <CommandItem
                    key={`contact-${p.id}`}
                    value={`contact-${p.id}`}
                    onSelect={() =>
                      go(`/contacts?contact=${p.id}`, {
                        kind: "contact",
                        id: p.id,
                        label: p.full_name,
                        to: `/contacts?contact=${p.id}`,
                      })
                    }
                  >
                    <Contact aria-hidden />
                    <span className="min-w-0 flex-1 truncate" dir="auto">
                      {p.full_name}
                      {p.role ? <span className="text-muted-foreground"> · {p.role}</span> : null}
                    </span>
                    {p.company_name ? (
                      <span className="max-w-40 truncate text-meta text-muted-foreground" dir="auto">
                        {p.company_name}
                      </span>
                    ) : null}
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}

            {results && results.messages.length > 0 ? (
              <CommandGroup heading={ar.search.messages}>
                {results.messages.map((m) => {
                  const to = `/inbox?conversation=${m.conversation_id}&message=${m.id}`;
                  return (
                    <CommandItem
                      key={`message-${m.id}`}
                      value={`message-${m.id}`}
                      onSelect={() => go(to, { kind: "message", id: m.id, label: m.snippet.replace(/<\/?mark>/g, ""), to })}
                    >
                      <MessageSquare aria-hidden />
                      <span className="min-w-0 flex-1">
                        <Snippet text={m.snippet} />
                      </span>
                      <time dateTime={m.occurred_at} className="shrink-0 text-meta text-muted-foreground">
                        {formatRelative(m.occurred_at)}
                      </time>
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            ) : null}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}

import { ArrowRight, MousePointerClick, Plus } from "lucide-react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";

import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useCurrentUser } from "@/features/auth/api";
import { useMemoryList } from "@/features/memory/api";
import { AskPanel } from "@/features/memory/components/AskPanel";
import { BundlePanel } from "@/features/memory/components/BundlePanel";
import { MemoryEditor } from "@/features/memory/components/MemoryEditor";
import { MemoryList } from "@/features/memory/components/MemoryList";
import { ReloadButton } from "@/features/memory/components/ReloadDialog";
import { tm } from "@/features/memory/i18n";
import { ar } from "@/lib/i18n/ar";
import { useDebouncedValue, useNow } from "@/lib/hooks";
import { useNewRecordShortcut } from "@/lib/shortcuts/useShortcut";
import { cn } from "@/lib/utils";

const s = ar.screens.memory;
const TABS = ["editor", "ask", "bundle"] as const;
type Tab = (typeof TABS)[number];

/** /memory and /memory/:id — documents by kind (list | editor), versions, «اسأل الذاكرة», bundle preview. */
export default function MemoryPage() {
  const { id } = useParams();
  const selectedId = id ?? null;
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const kind = params.get("kind") || null;
  const q = params.get("q") ?? "";
  const tabParam = params.get("tab");
  const tab: Tab = TABS.includes(tabParam as Tab) ? (tabParam as Tab) : "editor";
  const debouncedQ = useDebouncedValue(q, 250);
  const list = useMemoryList({ kind, q: debouncedQ });
  const isAdmin = useCurrentUser()?.role === "admin";
  const now = useNow(60_000);

  const linkParams = new URLSearchParams();
  if (kind) linkParams.set("kind", kind);
  if (q.trim()) linkParams.set("q", q);
  const linkQs = linkParams.toString();
  const linkSearch = linkQs ? `?${linkQs}` : "";

  const setParam = (key: string, value: string | null) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value) next.set(key, value);
        else next.delete(key);
        return next;
      },
      { replace: true },
    );

  useNewRecordShortcut(() => void navigate(`/memory/new${linkSearch}`));

  return (
    <div className="flex flex-col">
      <PageHeader
        title={s.title}
        description={s.description}
        actions={
          <>
            {isAdmin ? <ReloadButton /> : null}
            <Button asChild>
              <Link to={`/memory/new${linkSearch}`} data-testid="memory-new">
                <Plus aria-hidden />
                {tm.newDoc}
              </Link>
            </Button>
          </>
        }
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        <MemoryList
          className={cn(selectedId && "hidden lg:flex")}
          docs={list.data}
          loading={list.isPending}
          error={list.error}
          onRetry={() => void list.refetch()}
          selectedId={selectedId}
          q={q}
          onQ={(v) => setParam("q", v)}
          kind={kind}
          onKind={(v) => setParam("kind", v)}
          linkSearch={linkSearch}
          now={now}
        />
        <div className="flex min-w-0 flex-col gap-3">
          {selectedId ? (
            <Link
              to={`/memory${linkSearch}`}
              className="inline-flex w-fit items-center gap-1.5 rounded-sm text-sm text-brand hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none lg:hidden"
            >
              <ArrowRight className="size-4" aria-hidden />
              {tm.backToList}
            </Link>
          ) : null}
          <Tabs value={tab} onValueChange={(v) => setParam("tab", v === "editor" ? null : v)} className="gap-4">
            <div className="-mx-1 overflow-x-auto px-1 pb-1">
              <TabsList variant="line" aria-label={tm.tabsLabel} className="h-10 w-max">
                {TABS.map((k) => (
                  <TabsTrigger key={k} value={k} className="px-3" data-testid={`memory-tab-${k}`}>
                    {tm.tabs[k]}
                  </TabsTrigger>
                ))}
              </TabsList>
            </div>
            <TabsContent value="editor">
              {selectedId ? (
                <div className="rounded-xl border bg-card p-4">
                  <MemoryEditor id={selectedId} linkSearch={linkSearch} now={now} />
                </div>
              ) : (
                <EmptyState icon={MousePointerClick} title={tm.pickDoc} description={tm.pickDocHint} compact />
              )}
            </TabsContent>
            <TabsContent value="ask">
              <AskPanel />
            </TabsContent>
            <TabsContent value="bundle">
              <BundlePanel />
            </TabsContent>
          </Tabs>
        </div>
      </div>
    </div>
  );
}

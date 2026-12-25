import { Fragment, type ReactNode } from "react";

import { keyLetter, NAV_ITEMS } from "@/app/nav";
import { Kbd } from "@/components/Kbd";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ar } from "@/lib/i18n/ar";

function Row({ keys, label }: { keys: ReactNode; label: string }) {
  return (
    <div className="flex items-center justify-between gap-4 py-1.5">
      <dt className="text-sm">{label}</dt>
      <dd className="flex shrink-0 items-center gap-1" dir="ltr">
        {keys}
      </dd>
    </div>
  );
}

const then = <span className="px-0.5 text-meta text-muted-foreground">{ar.shortcuts.then}</span>;

/** The keyboard shortcuts sheet (Ctrl+/ or ?), DESIGN.md 7. */
export function ShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const goItems = NAV_ITEMS.filter((i) => i.goKey);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{ar.shortcuts.title}</DialogTitle>
          <DialogDescription>{ar.shortcuts.description}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-6 sm:grid-cols-2">
          <section>
            <h3 className="mb-1 text-meta font-semibold text-muted-foreground">{ar.shortcuts.global}</h3>
            <dl className="divide-y">
              <Row label={ar.shortcuts.palette} keys={<><Kbd>Ctrl</Kbd><Kbd>K</Kbd></>} />
              <Row label={ar.shortcuts.help} keys={<><Kbd>Ctrl</Kbd><Kbd>/</Kbd><span className="px-1 text-meta">·</span><Kbd>?</Kbd></>} />
              <Row label={ar.shortcuts.pageSearch} keys={<Kbd>/</Kbd>} />
              <Row label={ar.shortcuts.sidebar} keys={<Kbd>[</Kbd>} />
              <Row label={ar.shortcuts.newRecord} keys={<Kbd>n</Kbd>} />
              <Row label={ar.shortcuts.close} keys={<Kbd>Esc</Kbd>} />
              {goItems.map((item) => (
                <Row
                  key={item.key}
                  label={ar.shortcuts.goTo(item.label)}
                  keys={
                    <Fragment>
                      <Kbd>g</Kbd>
                      {then}
                      <Kbd>{keyLetter(item.goKey ?? "")}</Kbd>
                    </Fragment>
                  }
                />
              ))}
            </dl>
          </section>
          <section>
            <h3 className="mb-1 text-meta font-semibold text-muted-foreground">{ar.shortcuts.today}</h3>
            <dl className="divide-y">
              <Row label={ar.shortcuts.todayNext} keys={<><Kbd>J</Kbd><Kbd>K</Kbd><Kbd>↓</Kbd><Kbd>↑</Kbd></>} />
              <Row label={ar.shortcuts.todayLane} keys={<><Kbd>Tab</Kbd><Kbd>Shift+Tab</Kbd></>} />
              <Row label={ar.shortcuts.todayOpen} keys={<Kbd>Enter</Kbd>} />
              <Row label={ar.shortcuts.todayApprove} keys={<Kbd>A</Kbd>} />
              <Row label={ar.shortcuts.todaySkip} keys={<Kbd>S</Kbd>} />
              <Row label={ar.shortcuts.todaySnooze} keys={<Kbd>Z</Kbd>} />
            </dl>
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}

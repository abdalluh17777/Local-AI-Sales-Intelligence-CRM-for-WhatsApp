import { Download } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { exportUrl } from "@/features/settings/import-export/api";
import { ti } from "@/features/settings/import-export/i18n";

/** Download links for /api/exports/* (companies with or without the research columns, contacts). */
export function ExportsPanel() {
  const [research, setResearch] = useState(false);
  const links = [
    { href: exportUrl("companies.xlsx", research), label: ti.exports.companiesXlsx },
    { href: exportUrl("companies.csv", research), label: ti.exports.companiesCsv },
    { href: exportUrl("contacts.xlsx"), label: ti.exports.contactsXlsx },
  ];
  return (
    <section aria-labelledby="exports-title" className="flex flex-col gap-3 rounded-xl border bg-card p-4">
      <div className="flex flex-col gap-1">
        <h3 id="exports-title" className="text-title font-semibold">
          {ti.exports.title}
        </h3>
        <p className="text-sm text-muted-foreground">{ti.exports.hint}</p>
      </div>
      <label className="flex max-w-xl items-center justify-between gap-4 rounded-lg border p-3">
        <span className="flex flex-col gap-0.5">
          <span className="text-sm font-medium">{ti.exports.research}</span>
          <span className="text-meta text-muted-foreground">{ti.exports.researchHint}</span>
        </span>
        <Switch checked={research} onCheckedChange={setResearch} />
      </label>
      <div className="flex flex-wrap gap-2">
        {links.map((l) => (
          <Button key={l.label} asChild variant="outline">
            <a href={l.href} download>
              <Download aria-hidden />
              {l.label}
            </a>
          </Button>
        ))}
      </div>
    </section>
  );
}

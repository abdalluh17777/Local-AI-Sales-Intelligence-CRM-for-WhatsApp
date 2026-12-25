import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { ar } from "@/lib/i18n/ar";

interface PlaceholderScreenProps {
  title: string;
  description: string;
  empty: string;
  hint: string;
  phase: string;
  icon: LucideIcon;
  children?: ReactNode;
}

/** Page header plus a meaningful empty state for a screen that a later work package fills. */
export function PlaceholderScreen({ title, description, empty, hint, phase, icon, children }: PlaceholderScreenProps) {
  return (
    <>
      <PageHeader title={title} description={description} />
      {children}
      <EmptyState icon={icon} title={empty} description={hint} badge={ar.common.comingIn(phase)} />
    </>
  );
}

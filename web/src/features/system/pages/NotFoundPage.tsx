import { SearchX } from "lucide-react";
import { Link } from "react-router";

import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { ar } from "@/lib/i18n/ar";

/** Arabic 404 (inside the shell when signed in). */
export default function NotFoundPage() {
  return (
    <div className="mx-auto mt-8 max-w-xl" data-testid="not-found">
      <title>{`${ar.notFound.title} · ${ar.app.name}`}</title>
      <EmptyState
        icon={SearchX}
        title={ar.notFound.title}
        description={ar.notFound.body}
        badge={<span dir="ltr">404</span>}
        action={
          <Button asChild>
            <Link to="/">{ar.notFound.home}</Link>
          </Button>
        }
      />
    </div>
  );
}

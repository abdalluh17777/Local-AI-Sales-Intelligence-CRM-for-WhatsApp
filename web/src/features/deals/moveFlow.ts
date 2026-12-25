// Stage move flow shared by the Kanban (drag and «نقل إلى…»), and the deal page's stage select: open stages move at
// once; a won stage asks for a quick confirmation and a lost stage for a required reason (MoveDialogs).

import { useState } from "react";
import { toast } from "sonner";

import { useBoardMove, type BoardFilter } from "@/features/deals/api";
import { dl } from "@/features/deals/i18n";
import type { Deal, Stage } from "@/features/shared-crm/types";

export interface PendingMove {
  deal: Deal;
  stage: Stage;
}

export interface MoveFlow {
  pending: PendingMove | null;
  request: (deal: Deal, stage: Stage) => void;
  confirm: (lostReason?: string) => Promise<unknown>;
  close: () => void;
  busy: boolean;
}

export function useMoveFlow(boardFilter: BoardFilter | null): MoveFlow {
  const move = useBoardMove(boardFilter);
  const { mutate, mutateAsync } = move;
  const [pending, setPending] = useState<PendingMove | null>(null);

  function request(deal: Deal, stage: Stage) {
    if (deal.stage_id === stage.id) return;
    if (stage.is_won || stage.is_lost) {
      setPending({ deal, stage });
      return;
    }
    mutate({ deal, stage }, { onSuccess: () => toast.success(dl.board.moved(stage.name)) });
  }

  function confirm(lostReason?: string): Promise<unknown> {
    if (!pending) return Promise.resolve();
    const { deal, stage } = pending;
    return mutateAsync({ deal, stage, lost_reason: stage.is_lost ? lostReason : undefined }).then((d) => {
      toast.success(stage.is_won ? dl.status.wonDone : stage.is_lost ? dl.status.lostDone : dl.board.moved(stage.name));
      return d;
    });
  }

  return { pending, request, confirm, close: () => setPending(null), busy: move.isPending };
}

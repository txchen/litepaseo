import type { Ref } from "vue";
import type { Board, BoardCard, CardPatch } from "../shared/wire.ts";
import type { Api } from "./use-api.ts";

export interface BoardActions {
  saveCards: (cards: BoardCard[]) => Promise<boolean>;
  patchCard: (card: BoardCard, change: CardPatch) => Promise<void>;
  commentCard: (card: BoardCard, text: string) => Promise<void>;
  uncommentCard: (card: BoardCard, commentId: string) => Promise<void>;
  removeCard: (card: BoardCard) => Promise<boolean>;
}

export function useBoardActions(
  board: Ref<Board>,
  applyBoard: (next: Board) => void,
  api: Api,
  action: (fn: () => Promise<void>) => Promise<void>,
): BoardActions {
  async function saveCards(cards: BoardCard[]): Promise<boolean> {
    let ok = false;
    await action(async () => {
      try {
        applyBoard(await api("/board", "PUT", { revision: board.value.revision, cards }));
        ok = true;
      } catch (e) {
        try {
          applyBoard(await api("/board"));
        } catch {
          // Keep the original save error if refreshing also fails.
        }
        throw e;
      }
    });
    return ok;
  }
  async function patchCard(card: BoardCard, change: CardPatch) {
    await action(async () => {
      applyBoard(await api(`/board/cards/${encodeURIComponent(card.id)}`, "PATCH", change));
    });
  }
  async function commentCard(card: BoardCard, text: string) {
    await action(async () => {
      applyBoard(await api(`/board/cards/${encodeURIComponent(card.id)}/comments`, "POST", { text }));
    });
  }
  async function uncommentCard(card: BoardCard, commentId: string) {
    await action(async () => {
      applyBoard(
        await api(
          `/board/cards/${encodeURIComponent(card.id)}/comments/${encodeURIComponent(commentId)}`,
          "DELETE",
        ),
      );
    });
  }
  async function removeCard(card: BoardCard): Promise<boolean> {
    return saveCards(board.value.cards.filter((c) => c.id !== card.id));
  }
  return { saveCards, patchCard, commentCard, uncommentCard, removeCard };
}

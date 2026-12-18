import { randomUUID } from "node:crypto";
import { z } from "zod";
import { BOARD_COLUMNS, boardTags, CARD_TAG_MAX, CARD_TAGS_MAX, type Board, type BoardCard, type CardPatch } from "../shared/wire.ts";
import { HttpError } from "./route-context.ts";
import type { Store } from "./store.ts";

const CARDS_MAX = 1000, COMMENTS_MAX = 200;
const commentInput = z.object({ text: z.string().trim().min(1).max(5_000) });
const timestamp = z.number().int().nonnegative();
const tags = z.array(z.string().trim().max(CARD_TAG_MAX)).transform(boardTags)
  .pipe(z.array(z.string()).max(CARD_TAGS_MAX));
const editable = z.object({
  title: z.string().trim().min(1).max(300),
  column: z.enum(BOARD_COLUMNS),
  tags: tags.optional(),
  botWorkspaceId: z.string().trim().min(1).max(200).nullable().optional(),
  description: z.string().max(20_000).optional(),
});
const card = editable.extend({
  id: z.string().uuid(),
  hostId: z.string().nullable(),
  agentId: z.string().nullable(),
  comments: z.array(commentInput.extend({ id: z.string().uuid(), at: timestamp })).max(COMMENTS_MAX).optional(),
  createdAt: timestamp.optional(),
  updatedAt: timestamp.optional(),
}).refine(c => (c.hostId === null) === (c.agentId === null));
const patch = editable.extend({ link: z.object({ hostId: z.string(), agentId: z.string() }).nullable() }).partial();
export const boardSchema = z.object({ revision: timestamp, cards: z.array(card).max(CARDS_MAX) });

export function saveBoard(store: Store, board: Board) {
  if (!store.saveBoard(board.revision, board.cards)) throw new HttpError(409, "Board changed. Reload before editing.");
}

function applyPatch(task: BoardCard, input: CardPatch): BoardCard {
  const { link, ...fields } = patch.parse(input);
  return { ...task, ...fields, ...(link === undefined ? {} : { hostId: link?.hostId ?? null, agentId: link?.agentId ?? null }) };
}

export function addBoardCard(store: Store, input: CardPatch & { title: string }) {
  const board = store.board();
  if (board.cards.length >= CARDS_MAX) throw new HttpError(400, `A board holds up to ${CARDS_MAX} tasks.`);
  const task = applyPatch({ id: randomUUID(), title: input.title, column: "Todo", hostId: null, agentId: null, createdAt: Date.now() }, input);
  board.cards.push(task);
  saveBoard(store, board);
  return task;
}

function locateCard(store: Store, id: string) {
  const board = store.board();
  const index = board.cards.findIndex(c => c.id === id);
  if (index < 0) throw new HttpError(404, "Task not found");
  return { board, index };
}

export function deleteBoardCard(store: Store, id: string) {
  const { board, index } = locateCard(store, id);
  board.cards.splice(index, 1);
  saveBoard(store, board);
  return { ok: true };
}

/** Synchronous read-modify-write at the latest revision: independent field edits never interleave. */
function editCard(store: Store, id: string, change: (task: BoardCard) => BoardCard) {
  const { board, index } = locateCard(store, id);
  const task = { ...change(board.cards[index]), updatedAt: Date.now() };
  board.cards[index] = task;
  saveBoard(store, board);
  return task;
}

export function updateCard(store: Store, id: string, input: CardPatch) {
  return editCard(store, id, task => applyPatch(task, input));
}
export function commentBoardCard(store: Store, id: string, text: string) {
  const comment = { id: randomUUID(), ...commentInput.parse({ text }), at: Date.now() };
  return editCard(store, id, task => {
    const comments = task.comments ?? [];
    if (comments.length >= COMMENTS_MAX) throw new HttpError(400, `A task holds up to ${COMMENTS_MAX} comments.`);
    return { ...task, comments: [...comments, comment] };
  });
}
export function deleteBoardComment(store: Store, id: string, comment: string) {
  return editCard(store, id, task => ({ ...task, comments: (task.comments ?? []).filter(m => m.id !== comment) }));
}

import { boardSchema, commentBoardCard, deleteBoardComment, saveBoard, updateCard } from "./board.ts";
import type { App, RouteContext } from "./route-context.ts";

export function registerBoardRoutes(app: App, { store }: RouteContext) {
  app.get("/api/board", (c) => c.json(store.board()));
  app.put("/api/board", async (c) => {
    const board = boardSchema.parse(await c.req.json());
    if (new Set(board.cards.map(c => c.id)).size !== board.cards.length)
      return c.json({ error: "Duplicate card ID" }, 400);
    saveBoard(store, board);
    return c.json(store.board());
  });
  app.patch("/api/board/cards/:id", async (c) => {
    updateCard(store, c.req.param("id"), await c.req.json());
    return c.json(store.board());
  });
  app.post("/api/board/cards/:id/comments", async (c) => {
    commentBoardCard(store, c.req.param("id"), (await c.req.json())?.text);
    return c.json(store.board(), 201);
  });
  app.delete("/api/board/cards/:id/comments/:comment", (c) => {
    deleteBoardComment(store, c.req.param("id"), c.req.param("comment"));
    return c.json(store.board());
  });
}

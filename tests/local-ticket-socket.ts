import { connect } from "node:net";

export function requestTicket(path: string) {
  return new Promise<{ ticket?: string; expiresIn?: number; error?: string }>((resolve, reject) => {
    const socket = connect(path, () => socket.end("login-ticket"));
    let line = "";
    socket.setTimeout(3000, () => socket.destroy(new Error("Ticket socket timed out")));
    socket.on("data", chunk => line += chunk);
    socket.on("error", reject);
    socket.on("end", () => {
      try { resolve(JSON.parse(line)); } catch { reject(new Error("Invalid ticket socket reply")); }
    });
  });
}

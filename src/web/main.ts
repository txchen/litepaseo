async function boot() {
  const bootstrap = window as Window & { lpLocalTicket?: string };
  const ticket = bootstrap.lpLocalTicket;
  delete bootstrap.lpLocalTicket;
  if (ticket) {
    try {
      const options = { signal: AbortSignal.timeout(5000), credentials: "same-origin", redirect: "error", cache: "no-store" } as const;
      const auth = await fetch("/api/auth", options);
      if (auth.ok && !(await auth.json()).authenticated) {
        await fetch("/api/local-login", { ...options, method: "POST",
          headers: { "Content-Type": "application/json", "X-LitePaseo": "1" }, body: JSON.stringify({ ticket }) });
      }
    } catch { /* Normal app boot handles unavailable or unauthenticated sessions. */ }
  }
  await import("./boot.ts");
}
void boot();

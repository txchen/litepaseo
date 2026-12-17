/** hrtime uses the same monotonic system clock in the supervisor and its fork. */
export const ipcNow = () => Number(process.hrtime.bigint() / 1_000_000n);
export const TICKET_REPLY_MS = 1500;

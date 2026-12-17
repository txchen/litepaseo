import { z } from "zod";

export function openaiBaseUrlSchema(defaultUrl: string) {
  return z
    .string()
    .trim()
    .max(500)
    .transform((v) => (v || defaultUrl).replace(/\/+$/, ""))
    .refine((v) => {
      try {
        return ["http:", "https:"].includes(new URL(v).protocol);
      } catch {
        return false;
      }
    }, "Base URL must be an http(s) address")
    // Stored keys go in headers, never credentials/query/fragments on the base URL.
    .refine((v) => {
      try {
        const url = new URL(v);
        return !url.username && !url.password && !url.search && !url.hash && !/[?#]/.test(v);
      } catch {
        return true;
      }
    }, "Base URL cannot contain credentials, a query or a fragment");
}

export function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

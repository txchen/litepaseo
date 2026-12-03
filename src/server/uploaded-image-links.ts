import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { imageMime, MAX_IMAGE_BYTES } from "./media.ts";

const imageSchema = z.object({
  id: z.string(), fileName: z.string(), mimeType: z.string(),
  size: z.number().int().nonnegative().max(MAX_IMAGE_BYTES),
  path: z.string().min(1).max(4096).refine(path => !path.includes("\0")),
}).refine(image => imageMime(image.path) === image.mimeType);
const payloadSchema = z.object({ host: z.string(), agent: z.string(), image: imageSchema });
// Only timeline enrichment can mint these capabilities. Restarting invalidates old links;
// fetching the timeline again refreshes them. Scope is checked even for a valid signature.
const secret = randomBytes(32);
const sign = (payload: string) => createHmac("sha256", secret).update(payload).digest();
export function uploadedImageLinks(host: string, agent: string, images: unknown): string[] {
  if (!Array.isArray(images)) return [];
  return images.flatMap(value => {
    const parsed = imageSchema.safeParse(value);
    if (!parsed.success) return [];
    const payload = Buffer.from(JSON.stringify({ host, agent, image: parsed.data })).toString("base64url");
    const token = `${payload}.${sign(payload).toString("base64url")}`;
    return [`/api/hosts/${encodeURIComponent(host)}/agents/${encodeURIComponent(agent)}/uploaded-image?token=${token}`];
  });
}
export function verifiedUploadedImage(host: string, agent: string, token: string) {
  if (token.length > 16000) return null;
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra !== undefined) return null;
  const actual = Buffer.from(signature, "base64url");
  const expected = sign(payload);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const result = payloadSchema.safeParse(JSON.parse(Buffer.from(payload, "base64url").toString()));
    return result.success && result.data.host === host && result.data.agent === agent ? result.data.image : null;
  } catch { return null; }
}

import { z } from "zod";

import { env } from "../../config/env.js";

export class UploadError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const responseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    url: z.url().refine((value) => {
      const url = new URL(value);
      return (
        url.protocol === "https:" &&
        url.hostname === "i.ibb.co" &&
        !url.username &&
        !url.password &&
        !url.port &&
        !url.search &&
        !url.hash &&
        /\.(?:jpe?g|png|webp)$/i.test(url.pathname)
      );
    }),
  }),
});

export async function uploadImage(buffer: Buffer): Promise<string> {
  if (!env.IMGBB_API_KEY) {
    throw new UploadError(503, "Image upload is not configured");
  }

  // Keep the credential in the POST body, out of URLs and request logs.
  const body = new FormData();
  body.set("key", env.IMGBB_API_KEY);
  body.set("image", buffer.toString("base64"));
  const signal = AbortSignal.timeout(15_000);

  try {
    const response = await fetch("https://api.imgbb.com/1/upload", {
      method: "POST",
      body,
      signal,
      redirect: "error",
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("Upload rejected");
    }
    const result = responseSchema.safeParse(await response.json());
    if (!result.success) throw new Error("Invalid upload response");
    return result.data.data.url;
  } catch {
    // Never forward raw upstream errors or payloads to handlers or logs.
    if (signal.aborted) throw new UploadError(504, "Image upload timed out");
    throw new UploadError(502, "Image upload failed");
  }
}

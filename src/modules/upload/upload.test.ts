import { afterEach, describe, expect, it, vi } from "vitest";
import express from "express";
import supertest from "supertest";

const { config } = vi.hoisted(() => ({
  config: { IMGBB_API_KEY: "test-secret" },
}));
vi.mock("../../config/env.js", () => ({ env: config }));
vi.mock("../../middlewares/requireAuth.js", () => ({
  requireAuth: ((req, res, next) => {
    if (!req.headers.authorization) {
      res.status(401).json({ success: false });
      return;
    }
    req.user = {
      id: "test",
      email: "test@example.com",
      role: req.headers.authorization === "operator" ? "operator" : "user",
      isVerified: req.headers["x-verified"] === "true",
    };
    next();
  }) satisfies import("express").RequestHandler,
}));

import router from "./upload.route.js";
import { MAX_IMAGE_BYTES } from "./upload.validation.js";

const app = express();
app.use("/api/uploads", router);
const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const imageUrl = "https://i.ibb.co/example/image.png";
function request() {
  return supertest(app)
    .post("/api/uploads/image")
    .set("Authorization", "operator")
    .set("x-verified", "true");
}
function upstream(
  value: unknown = { success: true, data: { url: imageUrl } },
  status = 200,
) {
  return vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response(JSON.stringify(value), { status })),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  config.IMGBB_API_KEY = "test-secret";
});

describe("POST /api/uploads/image (mocked ImgBB; no live uploads)", () => {
  it("authenticates and checks verification before parsing files", async () => {
    await supertest(app).post("/api/uploads/image").expect(401);
    await supertest(app)
      .post("/api/uploads/image")
      .set("Authorization", "user")
      .expect(403);
    await supertest(app)
      .post("/api/uploads/image")
      .set("Authorization", "operator")
      .expect(403);
  });

  it.each([
    ["image/png", png],
    ["image/jpeg", Buffer.from("ffd8ffe00010", "hex")],
    ["image/webp", Buffer.from("52494646100000005745425056503820", "hex")],
  ])(
    "accepts a matching %s signature and returns only the URL",
    async (contentType, buffer) => {
      upstream();
      const response = await request()
        .attach("image", buffer, { filename: "untrusted.svg", contentType })
        .expect(201);
      expect(response.body).toEqual({ success: true, data: { url: imageUrl } });
      const [url, options] = vi.mocked(fetch).mock.calls[0];
      expect(url).toBe("https://api.imgbb.com/1/upload");
      expect((options?.body as FormData).get("key")).toBe("test-secret");
      expect((options?.body as FormData).get("image")).toBe(
        buffer.toString("base64"),
      );
      expect(options?.signal).toBeInstanceOf(AbortSignal);
      expect(options?.redirect).toBe("error");
    },
  );

  it("rejects missing, malformed, empty, unsupported and spoofed files", async () => {
    upstream();
    await request().send({ image: "url" }).expect(400);
    await request()
      .set("Content-Type", "multipart/form-data")
      .send("bad body")
      .expect(400);
    await request().field("image", "not a file").expect(400);
    for (const [buffer, contentType] of [
      [Buffer.alloc(0), "image/png"],
      [Buffer.from("<svg/>"), "image/png"],
      [png, "image/jpeg"],
      [Buffer.from("GIF89a"), "image/gif"],
      [Buffer.from("d24946461000000057454250", "hex"), "image/webp"],
    ] as const) {
      await request()
        .attach("image", buffer, { filename: "image.png", contentType })
        .expect(400);
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects extra fields, wrong file fields and multiple files", async () => {
    upstream();
    await request().attach("other", png, "image.png").expect(400);
    await request()
      .attach("image", png, "image.png")
      .attach("image", png, "second.png")
      .expect(400);
    await request()
      .attach("image", png, "image.png")
      .field("extra", "value")
      .expect(400);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects files over 5 MB before calling ImgBB", async () => {
    upstream();
    await request()
      .attach("image", Buffer.alloc(MAX_IMAGE_BYTES + 1), "large.png")
      .expect(413);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("accepts the 5 MB boundary", async () => {
    upstream();
    const buffer = Buffer.alloc(MAX_IMAGE_BYTES);
    png.copy(buffer);
    await request().attach("image", buffer, "image.png").expect(201);
  });

  it("handles missing optional configuration without calling upstream", async () => {
    upstream();
    config.IMGBB_API_KEY = "";
    await request().attach("image", png, "image.png").expect(503);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    { success: false, error: "test-secret" },
    { success: true, data: { url: "http://i.ibb.co/image.png" } },
    { success: true, data: { url: "https://evil.example/image.png" } },
    { success: true, data: { url: "https://i.ibb.co/image.svg" } },
    { success: true, data: { url: "https://test-secret@i.ibb.co/image.png" } },
    { success: true, data: { url: "not a url" } },
  ])("rejects unsafe or unsuccessful upstream responses", async (body) => {
    upstream(body);
    const response = await request()
      .attach("image", png, "image.png")
      .expect(502);
    expect(response.body).toEqual({
      success: false,
      message: "Image upload failed",
    });
  });

  it("sanitizes HTTP, network and invalid JSON failures", async () => {
    upstream({ error: "test-secret" }, 500);
    await request().attach("image", png, "image.png").expect(502);
    vi.mocked(fetch).mockRejectedValueOnce(new Error("test-secret"));
    const response = await request()
      .attach("image", png, "image.png")
      .expect(502);
    expect(response.body).toEqual({
      success: false,
      message: "Image upload failed",
    });
    vi.mocked(fetch).mockResolvedValueOnce(new Response("test-secret"));
    await request().attach("image", png, "image.png").expect(502);
  });

  it("aborts upstream on timeout and returns a safe 504", async () => {
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort());
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("test-secret")));
    const response = await request()
      .attach("image", png, "image.png")
      .expect(504);
    expect(response.body).toEqual({
      success: false,
      message: "Image upload timed out",
    });
    expect(AbortSignal.timeout).toHaveBeenCalledWith(15_000);
  });
});

describe("POST /api/uploads/profile-image (buyer profile photos)", () => {
  function profileRequest() {
    return supertest(app).post("/api/uploads/profile-image");
  }

  it("requires authentication and accepts a buyer's photo", async () => {
    await profileRequest().expect(401);

    upstream();
    const response = await profileRequest()
      .set("Authorization", "user")
      .attach("image", png, { filename: "photo.png", contentType: "image/png" })
      .expect(201);
    expect(response.body).toEqual({ success: true, data: { url: imageUrl } });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("accepts any signed-in account without operator verification", async () => {
    upstream();
    await profileRequest()
      .set("Authorization", "operator")
      .attach("image", png, { filename: "photo.png", contentType: "image/png" })
      .expect(201);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps batch images restricted to verified operators", async () => {
    // The buyer who may upload a profile photo still cannot upload a batch image.
    upstream();
    await supertest(app)
      .post("/api/uploads/image")
      .set("Authorization", "user")
      .expect(403);
    await supertest(app)
      .post("/api/uploads/image")
      .set("Authorization", "operator")
      .expect(403);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("validates file type and size before calling the upload service", async () => {
    upstream();
    await profileRequest()
      .set("Authorization", "user")
      .attach("image", Buffer.from("<svg/>"), {
        filename: "photo.png",
        contentType: "image/png",
      })
      .expect(400);
    await profileRequest()
      .set("Authorization", "user")
      .attach("image", Buffer.from("GIF89a"), {
        filename: "photo.gif",
        contentType: "image/gif",
      })
      .expect(400);
    await profileRequest()
      .set("Authorization", "user")
      .attach("image", Buffer.alloc(MAX_IMAGE_BYTES + 1), "large.png")
      .expect(413);
    expect(fetch).not.toHaveBeenCalled();
  });
});

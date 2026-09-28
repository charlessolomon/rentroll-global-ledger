import { describe, expect, it } from "vitest";
import Fastify from "fastify";
import { z } from "zod";
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from "fastify-type-provider-zod";
import { datesToIso } from "../lib/serialise-dates.js";

describe("datesToIso", () => {
  it("converts nested dates and leaves everything else alone", () => {
    const when = new Date("2026-09-19T10:00:00.000Z");
    const input = { a: when, b: [when, { c: when }], d: "x", e: 1, f: null };
    expect(datesToIso(input)).toEqual({
      a: "2026-09-19T10:00:00.000Z",
      b: ["2026-09-19T10:00:00.000Z", { c: "2026-09-19T10:00:00.000Z" }],
      d: "x",
      e: 1,
      f: null,
    });
  });

  it("returns the same object when there is nothing to convert", () => {
    const input = { a: "x", b: [1, 2] };
    expect(datesToIso(input)).toBe(input);
  });

  it("turns an invalid date into null rather than throwing", () => {
    expect(datesToIso({ a: new Date("nope") })).toEqual({ a: null });
  });
});

describe("the response hook", () => {
  async function build(withHook: boolean) {
    const app = Fastify();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    if (withHook) {
      app.addHook("preSerialization", async (_request, _reply, payload) => datesToIso(payload));
    }
    app
      .withTypeProvider<ZodTypeProvider>()
      .get("/t", { schema: { response: { 200: z.object({ at: z.string() }) } } }, async () => ({
        at: new Date("2026-09-19T10:00:00.000Z") as unknown as string,
      }));
    return app;
  }

  it("a timestamp from pg fails a string schema without the hook", async () => {
    const app = await build(false);
    const response = await app.inject({ method: "GET", url: "/t" });
    expect(response.statusCode).toBe(500);
    await app.close();
  });

  it("passes with the hook, as an ISO string", async () => {
    const app = await build(true);
    const response = await app.inject({ method: "GET", url: "/t" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ at: "2026-09-19T10:00:00.000Z" });
    await app.close();
  });
});

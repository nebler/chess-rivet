import { expect, it } from "vitest";
import { ReviewQueue } from "../../src/server/analysis/review-queue.ts";

it("gives the open game the next search and resumes interrupted work in order", async () => {
  const queue = new ReviewQueue();
  const order: string[] = [];
  const firstSearch = Promise.withResolvers<void>();
  const first = queue.run("latest", false, async wait => {
    await wait();
    order.push("first search");
    await firstSearch.promise;
    await wait();
    order.push("resumed");
  });
  await Promise.resolve();
  const next = queue.run("next", false, async wait => {
    await wait();
    order.push("next");
  });
  const selected = queue.run("selected", true, async wait => {
    await wait();
    order.push("selected");
    throw new Error("engine failure");
  });
  firstSearch.resolve();
  await expect(selected).rejects.toThrow("engine failure");
  await Promise.all([first, next]);
  expect(order).toEqual(["first search", "selected", "resumed", "next"]);
});

it("promotes a running review without repeating any of its searches", async () => {
  const queue = new ReviewQueue();
  const order: string[] = [];
  const ready = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const a = queue.run("a", false, async wait => {
    await wait();
    order.push("a1");
    ready.resolve();
    await resume.promise;
    await wait();
    order.push("a2");
  });
  await ready.promise;
  const b = queue.run("b", false, async wait => {
    await wait();
    order.push("b");
  });
  queue.promote("b");
  queue.promote("b");
  resume.resolve();
  await Promise.all([a, b]);
  expect(order).toEqual(["a1", "b", "a2"]);
});

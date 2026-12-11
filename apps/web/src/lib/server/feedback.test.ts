import assert from "node:assert/strict";
import { test } from "node:test";
import { FeedbackBody, summariseFeedback } from "./data";

test("summariseFeedback averages, spreads and counts tags", () => {
  const s = summariseFeedback(
    [
      { rating: 5, tags: ["Clear walkthrough", "Easy to follow"] },
      { rating: 4, tags: ["Clear walkthrough"] },
      { rating: 1, tags: ["Too slow"] },
    ],
    6,
  );
  assert.equal(s.average, 10 / 3);
  assert.equal(s.responseRate, 0.5);
  assert.deepEqual(s.ratings, [1, 0, 0, 1, 1]);
  assert.deepEqual(s.tags[0], { tag: "Clear walkthrough", count: 2, good: true });
  assert.equal(s.tags.find((t) => t.tag === "Too slow")?.good, false);
});

test("summariseFeedback with nothing yet", () => {
  const s = summariseFeedback([], 0);
  assert.equal(s.average, null);
  assert.equal(s.responseRate, 0);
});

test("FeedbackBody accepts the popup's shape and rejects junk", () => {
  assert.ok(FeedbackBody.safeParse({ rating: 4, tags: ["Easy to follow"], comment: " ok ", at: Date.now() }).success);
  assert.ok(!FeedbackBody.safeParse({ rating: 6 }).success);
  assert.ok(!FeedbackBody.safeParse({ rating: 3.5 }).success);
  assert.ok(!FeedbackBody.safeParse({ rating: 3, tags: ["<script>"] }).success);
});

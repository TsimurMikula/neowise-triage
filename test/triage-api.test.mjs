import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../app.mjs";

const TOPICS = ["delivery", "pricing", "other"];

async function startServer(options = {}) {
  const server = createApp({ log: () => {}, ...options });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return { server, url: `http://127.0.0.1:${port}` };
}

function postRaw(url, body) {
  return fetch(`${url}/api/triage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });
}

const postText = (url, text) => postRaw(url, JSON.stringify({ text }));

describe("POST /api/triage", () => {
  let server;
  let url;
  before(async () => ({ server, url } = await startServer()));
  after(() => server.close());

  it("возвращает тему и черновик для обычной заявки", async () => {
    const response = await postText(url, "Когда будет доставка заказа?");
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, "ready");
    assert.equal(body.topic, "delivery");
    assert.equal(typeof body.draft, "string");
    assert.ok(body.draft.trim().length > 0);
  });
});

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../app.mjs";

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

  const invalidBodies = {
    "пустая строка": JSON.stringify({ text: "" }),
    "строка из пробелов": JSON.stringify({ text: " \n\t " }),
    "нет поля text": JSON.stringify({}),
    "text — число": JSON.stringify({ text: 42 }),
    "text — массив": JSON.stringify({ text: ["Где заказ?"] }),
    "битый JSON": '{"text": "Где заказ?"',
    "тело null": "null",
    "тело — массив": JSON.stringify([{ text: "Где заказ?" }]),
    "пустое тело": "",
  };

  for (const [name, body] of Object.entries(invalidBodies)) {
    it(`отвечает 400 invalid_input: ${name}`, async () => {
      const response = await postRaw(url, body);
      assert.equal(response.status, 400);
      assert.deepEqual(await response.json(), { status: "invalid_input" });
    });
  }

  for (const label of ["[error]", "[bad-json]", "[bad-topic]", "[empty-draft]"]) {
    it(`переводит заявку в ручной разбор при сбое модели ${label}`, async () => {
      const response = await postText(url, `Сколько стоит доставка? ${label}`);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), {
        status: "manual_review",
        topic: null,
        draft: null,
      });
    });
  }
});

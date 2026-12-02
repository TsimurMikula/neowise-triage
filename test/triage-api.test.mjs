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

  for (const label of ["[error]", "[bad-json]", "[bad-topic]", "[empty-draft]", "[timeout]"]) {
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

  it("не ждёт модель дольше ~300 мс при [timeout]", async () => {
    const startedAt = performance.now();
    const response = await postText(url, "Где мой заказ? [timeout]");
    const elapsed = performance.now() - startedAt;
    assert.deepEqual(await response.json(), {
      status: "manual_review",
      topic: null,
      draft: null,
    });
    // Имитатор отвечает через 1200 мс; ответ должен прийти по таймауту.
    assert.ok(elapsed >= 250 && elapsed < 900, `ответ пришёл через ${Math.round(elapsed)} мс`);
  });
});

describe("статика страницы", () => {
  let server;
  let url;
  before(async () => ({ server, url } = await startServer()));
  after(() => server.close());

  it("отдаёт страницу и модуль экрана с подходящими типами", async () => {
    const page = await fetch(`${url}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type"), /^text\/html/);

    const view = await fetch(`${url}/triage-view.mjs`);
    assert.equal(view.status, 200);
    assert.match(view.headers.get("content-type"), /^text\/javascript/);
    assert.match(await view.text(), /export function receiveReply/);
  });
});

describe("POST /api/triage с моделью, которая игнорирует отмену", () => {
  let server;
  let url;
  let signal;
  const logs = [];
  before(async () => {
    ({ server, url } = await startServer({
      classify: (_text, options) => {
        signal = options.signal;
        return new Promise(() => {}); // никогда не отвечает
      },
      log: (message) => logs.push(message),
    }));
  });
  after(() => server.close());

  it("всё равно отвечает manual_review по таймауту, отменяет запрос и пишет причину в лог", async () => {
    const startedAt = performance.now();
    const response = await postText(url, "Когда доставка?");
    const elapsed = performance.now() - startedAt;
    assert.equal((await response.json()).status, "manual_review");
    assert.ok(elapsed >= 250 && elapsed < 900, `ответ пришёл через ${Math.round(elapsed)} мс`);
    assert.equal(signal.aborted, true);
    assert.equal(logs.length, 1);
  });
});

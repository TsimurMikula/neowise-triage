import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../app.mjs";

const MANUAL_REVIEW = { status: "manual_review", topic: null, draft: null };

/** Поднимает настоящий сервер на свободном порту на время describe. */
function useServer(options = {}) {
  const ctx = { logs: [] };
  before(async () => {
    ctx.server = createApp({ log: (message) => ctx.logs.push(message), ...options });
    await new Promise((resolve) => ctx.server.listen(0, "127.0.0.1", resolve));
    ctx.url = `http://127.0.0.1:${ctx.server.address().port}`;
  });
  after(() => ctx.server.close());
  return ctx;
}

function postRaw(url, body) {
  return fetch(`${url}/api/triage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });
}

const postText = (url, text) => postRaw(url, JSON.stringify({ text }));

async function timed(promise) {
  const startedAt = performance.now();
  const result = await promise;
  return { result, elapsed: performance.now() - startedAt };
}

describe("POST /api/triage", () => {
  const app = useServer();

  it("возвращает тему и черновик для обычной заявки", async () => {
    const response = await postText(app.url, "Когда будет доставка заказа?");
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
    "тело больше 64 КБ": JSON.stringify({ text: "а".repeat(70_000) }),
  };

  for (const [name, body] of Object.entries(invalidBodies)) {
    it(`отвечает 400 invalid_input: ${name}`, async () => {
      const response = await postRaw(app.url, body);
      assert.equal(response.status, 400);
      assert.deepEqual(await response.json(), { status: "invalid_input" });
    });
  }

  for (const label of ["[error]", "[bad-json]", "[bad-topic]", "[empty-draft]", "[timeout]"]) {
    it(`переводит заявку в ручной разбор при сбое модели ${label}`, async () => {
      const response = await postText(app.url, `Сколько стоит доставка? ${label}`);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), MANUAL_REVIEW);
    });
  }

  it("не ждёт модель дольше ~300 мс при [timeout]", async () => {
    const { result, elapsed } = await timed(postText(app.url, "Где мой заказ? [timeout]"));
    assert.deepEqual(await result.json(), MANUAL_REVIEW);
    // Имитатор отвечает через 1200 мс; ответ должен прийти по таймауту.
    assert.ok(elapsed >= 250 && elapsed < 900, `ответ пришёл через ${Math.round(elapsed)} мс`);
  });

  it("пишет причину сбоя в лог без текста заявки и вывода модели", async () => {
    app.logs.length = 0;
    await postText(app.url, "Секретный номер заказа 12345 [bad-topic]");
    assert.equal(app.logs.length, 1);
    assert.match(app.logs[0], /manual_review/);
    assert.doesNotMatch(app.logs[0], /12345|refund/);
  });
});

describe("статика страницы", () => {
  const app = useServer();

  it("отдаёт страницу и модуль экрана с подходящими типами", async () => {
    const page = await fetch(`${app.url}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type"), /^text\/html/);

    const view = await fetch(`${app.url}/triage-view.mjs`);
    assert.equal(view.status, 200);
    assert.match(view.headers.get("content-type"), /^text\/javascript/);
    assert.match(await view.text(), /export function receiveReply/);
  });
});

describe("POST /api/triage с моделью, которая игнорирует отмену", () => {
  let signal;
  const app = useServer({
    classify: (_text, options) => {
      signal = options.signal;
      return new Promise(() => {}); // никогда не отвечает
    },
  });

  it("всё равно отвечает manual_review по таймауту, отменяет запрос и пишет причину в лог", async () => {
    const { result, elapsed } = await timed(postText(app.url, "Когда доставка?"));
    assert.deepEqual(await result.json(), MANUAL_REVIEW);
    assert.ok(elapsed >= 250 && elapsed < 900, `ответ пришёл через ${Math.round(elapsed)} мс`);
    assert.equal(signal.aborted, true);
    assert.equal(app.logs.length, 1);
  });
});

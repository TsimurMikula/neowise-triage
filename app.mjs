import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { classify as mockClassify } from "./mock-ai.mjs";

const MODEL_TIMEOUT_MS = 300;
const MAX_BODY_BYTES = 64 * 1024;
const TOPICS = new Set(["delivery", "pricing", "other"]);
const MANUAL_REVIEW = { status: "manual_review", topic: null, draft: null };

const readStatic = (name) => readFile(new URL(name, import.meta.url));
const STATIC_FILES = {
  "/": { type: "text/html; charset=utf-8", body: await readStatic("./index.html") },
  "/triage-view.mjs": {
    type: "text/javascript; charset=utf-8",
    body: await readStatic("./triage-view.mjs"),
  },
};

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

/** Текст заявки из тела запроса или null, если ввод некорректный. */
async function readText(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk); // лишнее дочитываем, но не храним
  }
  if (size > MAX_BODY_BYTES) return null;
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return null;
  }
  const text = body?.text;
  return typeof text === "string" && text.trim() !== "" ? text.trim() : null;
}

/** Проверяет сырой ответ модели. Бросает ошибку с причиной, если ответ не подходит. */
function parseModelOutput(raw) {
  if (typeof raw !== "string") throw new Error("ответ модели не строка");
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error("ответ модели не JSON");
  }
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("ответ модели не JSON-объект");
  }
  if (!TOPICS.has(data.topic)) throw new Error("тема не из списка");
  if (typeof data.draft !== "string" || data.draft.trim() === "") {
    throw new Error("пустой черновик");
  }
  return { topic: data.topic, draft: data.draft.trim() };
}

/**
 * Вызывает модель не дольше timeoutMs. Сигнал отменяет запрос к модели,
 * а гонка с таймером гарантирует ответ, даже если модель сигнал игнорирует.
 */
async function classifyWithTimeout(classify, text, timeoutMs) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`модель не ответила за ${timeoutMs} мс`);
      controller.abort(error);
      reject(error);
    }, timeoutMs);
  });
  try {
    return await Promise.race([classify(text, { signal: controller.signal }), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function createApp({ classify = mockClassify, log = console.warn } = {}) {
  async function handleTriage(request, response) {
    const text = await readText(request);
    if (text === null) return json(response, 400, { status: "invalid_input" });
    try {
      const result = parseModelOutput(await classifyWithTimeout(classify, text, MODEL_TIMEOUT_MS));
      return json(response, 200, { status: "ready", ...result });
    } catch (error) {
      log(`[triage] manual_review: ${error.message}`);
      return json(response, 200, MANUAL_REVIEW);
    }
  }

  return createServer(async (request, response) => {
    const file = request.method === "GET" && STATIC_FILES[request.url];
    if (file) {
      response.writeHead(200, { "Content-Type": file.type });
      response.end(file.body);
      return;
    }
    if (request.method !== "POST" || request.url !== "/api/triage") {
      return json(response, 404, { status: "not_found" });
    }
    try {
      await handleTriage(request, response);
    } catch {
      json(response, 500, { status: "server_error" });
    }
  });
}

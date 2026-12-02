// Что видит менеджер на странице. Чистые функции без DOM: страница только
// отрисовывает возвращённое состояние, а тесты проверяют его в node:test.

const TOPIC_LABELS = { delivery: "Доставка", pricing: "Цена и стоимость", other: "Другое" };

const MESSAGES = {
  idle: "",
  loading: "Разбираем заявку…",
  ready: "Черновик готов. Проверьте его перед отправкой клиенту.",
  manual_review:
    "AI не смог разобрать эту заявку. Разберите её вручную: определите тему и напишите ответ сами.",
  invalid_input: "Введите текст заявки.",
  network_error: "Не удалось связаться с сервером. Проверьте соединение и отправьте заявку ещё раз.",
  unexpected: "Сервер вернул неожиданный ответ. Попробуйте ещё раз или разберите заявку вручную.",
};

function show(requestId, kind, { topic = null, draft = null, busy = false } = {}) {
  return { requestId, busy, kind, message: MESSAGES[kind], topic, draft };
}

export const initialScreen = Object.freeze(show(0, "idle"));

/** Новый запрос: прежний результат убирается с экрана, отправка блокируется. */
export function startRequest(screen) {
  return show(screen.requestId + 1, "loading", { busy: true });
}

/** Пустой ввод: запрос не отправляется, ответ на прежний запрос больше не нужен. */
export function rejectEmptyInput(screen) {
  return show(screen.requestId + 1, "invalid_input");
}

/** Ответ API на запрос requestId. Ответы на устаревшие запросы игнорируются. */
export function receiveReply(screen, requestId, httpStatus, body) {
  if (requestId !== screen.requestId) return screen;

  const status = body?.status;
  if (httpStatus === 200 && status === "ready" && isUsableResult(body)) {
    return show(requestId, "ready", { topic: TOPIC_LABELS[body.topic], draft: body.draft });
  }
  if (httpStatus === 200 && status === "manual_review") return show(requestId, "manual_review");
  if (httpStatus === 400 && status === "invalid_input") return show(requestId, "invalid_input");
  return show(requestId, "unexpected");
}

/** Запрос requestId не дошёл до сервера. */
export function receiveNetworkError(screen, requestId) {
  if (requestId !== screen.requestId) return screen;
  return show(requestId, "network_error");
}

function isUsableResult({ topic, draft }) {
  return Object.hasOwn(TOPIC_LABELS, topic) && typeof draft === "string" && draft.trim() !== "";
}

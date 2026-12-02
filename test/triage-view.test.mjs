import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  initialScreen,
  startRequest,
  receiveReply,
  receiveNetworkError,
  rejectEmptyInput,
} from "../triage-view.mjs";

const READY = { status: "ready", topic: "delivery", draft: "Спасибо, уточним сроки доставки." };
const MANUAL_REVIEW = { status: "manual_review", topic: null, draft: null };

/** Отправляет запрос и сразу получает на него ответ. */
function roundTrip(screen, httpStatus, body) {
  const pending = startRequest(screen);
  return receiveReply(pending, pending.requestId, httpStatus, body);
}

describe("экран менеджера", () => {
  it("при успехе показывает тему и черновик", () => {
    const screen = roundTrip(initialScreen, 200, READY);
    assert.equal(screen.kind, "ready");
    assert.equal(screen.topic, "Доставка");
    assert.equal(screen.draft, READY.draft);
    assert.equal(screen.busy, false);
  });

  it("при manual_review очищает предыдущий черновик и просит разобрать заявку вручную", () => {
    const afterReady = roundTrip(initialScreen, 200, READY);
    const screen = roundTrip(afterReady, 200, MANUAL_REVIEW);
    assert.equal(screen.kind, "manual_review");
    assert.equal(screen.topic, null);
    assert.equal(screen.draft, null);
    assert.match(screen.message, /вручную/);
  });

  it("на время запроса убирает прежний черновик и блокирует отправку", () => {
    const screen = startRequest(roundTrip(initialScreen, 200, READY));
    assert.equal(screen.busy, true);
    assert.equal(screen.draft, null);
    assert.equal(screen.topic, null);
  });

  it("показывает только ответ на последний запрос", () => {
    const first = startRequest(initialScreen);
    const second = startRequest(first);
    const afterStaleReply = receiveReply(second, first.requestId, 200, READY);
    assert.deepEqual(afterStaleReply, second);

    const screen = receiveReply(afterStaleReply, second.requestId, 200, MANUAL_REVIEW);
    assert.equal(screen.kind, "manual_review");
  });

  it("при пустом вводе просит ввести текст и не ждёт ответа на прежний запрос", () => {
    const pending = startRequest(initialScreen);
    const screen = rejectEmptyInput(pending);
    assert.equal(screen.kind, "invalid_input");
    assert.equal(screen.busy, false);
    assert.match(screen.message, /текст заявки/);
    assert.deepEqual(receiveReply(screen, pending.requestId, 200, READY), screen);
  });

  it("на 400 invalid_input от сервера показывает то же сообщение", () => {
    const screen = roundTrip(initialScreen, 400, { status: "invalid_input" });
    assert.equal(screen.kind, "invalid_input");
  });

  it("при ошибке сети сообщает о ней и не оставляет черновик", () => {
    const afterReady = roundTrip(initialScreen, 200, READY);
    const pending = startRequest(afterReady);
    const screen = receiveNetworkError(pending, pending.requestId);
    assert.equal(screen.kind, "network_error");
    assert.equal(screen.draft, null);
    assert.equal(screen.busy, false);
  });

  const unexpected = {
    "500 server_error": [500, { status: "server_error" }],
    "тело не JSON": [200, null],
    "ready с неизвестной темой": [200, { status: "ready", topic: "refund", draft: "Текст" }],
    "ready с пустым черновиком": [200, { status: "ready", topic: "other", draft: " " }],
  };

  for (const [name, [httpStatus, body]] of Object.entries(unexpected)) {
    it(`на неожиданный ответ (${name}) не показывает черновик`, () => {
      const screen = roundTrip(roundTrip(initialScreen, 200, READY), httpStatus, body);
      assert.equal(screen.kind, "unexpected");
      assert.equal(screen.draft, null);
      assert.match(screen.message, /вручную/);
    });
  }
});

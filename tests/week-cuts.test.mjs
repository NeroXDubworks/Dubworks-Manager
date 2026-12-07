import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parseCutDuration, formatCutDuration, sumCutDurations, cutLabel, legacyDeliveryIsCandidate, deliveryWeekNumbers
} from "../src/shared/weekCuts.js";

test("duração aceita cortes irregulares e rejeita relógios inválidos", () => {
  assert.equal(parseCutDuration("04:48"), 288);
  assert.equal(parseCutDuration("05:17"), 317);
  assert.equal(parseCutDuration("01:02:03"), 3723);
  for (const invalid of ["", "00:00", "05:99", "1:2", "-2:00", "3:61:00", "25:00:00", "abc"]) {
    assert.equal(parseCutDuration(invalid), null, invalid);
  }
});

test("total e formatação preservam todos os segundos reais", () => {
  const cuts = [{ duracao_segundos: 300 }, { duracao_segundos: 317 }, { duracao_segundos: 288 }];
  assert.equal(sumCutDurations(cuts), 905);
  assert.equal(formatCutDuration(sumCutDurations(cuts)), "15:05");
  assert.equal(formatCutDuration(3723), "01:02:03");
  assert.equal(cutLabel(2), "Semana 02");
});

test("entrega antiga nunca se associa só por texto da semana", () => {
  const cut = { episodio_id: 31, semana: 1 };
  assert.equal(legacyDeliveryIsCandidate({ episodio_id: 31, semana: "Semana 01" }, cut), true);
  assert.equal(legacyDeliveryIsCandidate({ episodio_id: 32, semana: "Semana 01" }, cut), false);
  assert.equal(legacyDeliveryIsCandidate({ episodio_id: null, semana: "Semana 01" }, cut), false);
  assert.equal(legacyDeliveryIsCandidate({ episodio_id: 31, semana: "Semana 02" }, cut), false);
  assert.equal(legacyDeliveryIsCandidate({ episodio_id: 31, episodio_corte_id: 100, semana: "Semana 01" }, cut), false);
});

test("episódio unificado reconhece semanas de envios históricos sem deduzir o EP", () => {
  assert.deepEqual(deliveryWeekNumbers("Semana 01, Semana 02"), [1, 2]);
  assert.deepEqual(deliveryWeekNumbers("Semana 02"), [2]);
  assert.deepEqual(deliveryWeekNumbers("Semana 02, Semana 02"), [2]);
  assert.deepEqual(deliveryWeekNumbers("EP 02"), []);
  assert.deepEqual(deliveryWeekNumbers(""), []);
  // Dois episódios podem ter Semana 01; a associação exige episodio_id externo.
  assert.equal(legacyDeliveryIsCandidate({ episodio_id: 1, semana: "Semana 01" }, { episodio_id: 33, semana: 1 }), false);
});

test("webhook vincula somente uma semana inequívoca do episódio", async () => {
  const { default: handler } = await import("../api/forms-submission.js");
  const fetchOriginal = globalThis.fetch;
  const secretOriginal = process.env.DUBWORKS_DELIVERY_WEBHOOK_SECRET;
  const roleOriginal = process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.DUBWORKS_DELIVERY_WEBHOOK_SECRET = "segredo-teste";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "chave-teste";
  try {
    for (const [semana, corteEsperado] of [
      ["Semana 01", 123],
      ["Semana 01, Semana 02", null],
      ["Semana 01, Semana 01", 123],
      ["", null],
    ]) {
      let entrega;
      let consultasCorte = 0;
      globalThis.fetch = async (url, options) => {
        const u = new URL(url);
        if (u.pathname.endsWith("/projeto_episodios")) {
          return { ok: true, json: async () => [{ id: 9, form_entregas_id: "formulario_teste" }] };
        }
        if (u.pathname.endsWith("/episodio_cortes")) {
          consultasCorte++;
          assert.equal(u.searchParams.get("projeto_id"), "eq.7");
          assert.equal(u.searchParams.get("episodio_id"), "eq.9");
          assert.equal(u.searchParams.get("semana"), "eq.1");
          return { ok: true, json: async () => [{ id: 123 }] };
        }
        if (u.pathname.endsWith("/entregas_producao")) {
          entrega = JSON.parse(options.body)[0];
          return { ok: true };
        }
        throw new Error("Requisição inesperada: " + url);
      };
      const res = {
        status(code) { this.code = code; return this; },
        setHeader() {},
        json(body) { this.body = body; return body; },
      };
      await handler({
        method: "POST",
        headers: { "x-dubworks-webhook-secret": "segredo-teste" },
        body: { projectId: 7, episodioId: 9, formId: "formulario_teste",
          respostaId: "resposta_teste", personagem: "Sukuna", dublador: "Teste",
          semana, videoUrl: "https://example.com/audio.mp3" },
      }, res);
      assert.equal(res.code, 200);
      assert.equal(entrega.episodio_id, 9);
      assert.equal(entrega.episodio_corte_id, corteEsperado);
      assert.equal(consultasCorte, corteEsperado === null ? 0 : 1);
    }
  } finally {
    globalThis.fetch = fetchOriginal;
    if (secretOriginal === undefined) delete process.env.DUBWORKS_DELIVERY_WEBHOOK_SECRET;
    else process.env.DUBWORKS_DELIVERY_WEBHOOK_SECRET = secretOriginal;
    if (roleOriginal === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = roleOriginal;
  }
});

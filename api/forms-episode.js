import { ApiAuthError, exigirAcessoProjeto } from "./_shared/projectAuth.js";
import {
  SUPABASE_PUBLISHABLE_KEY,
  SUPABASE_URL,
} from "./_shared/runtimeConfig.js";

// Keep legacy project integrations unchanged; episode Forms use the updated deployment.
const EPISODE_FORMS_SCRIPT_URL =
  process.env.EPISODE_FORMS_SCRIPT_URL ||
  "https://script.google.com/macros/s/AKfycbxl9oYifkr1hos9WIvBBrMXHtI0UsV2Rqqf-yacD895fQkvhG5vTmOIn1bkItxw4KWN/exec";

export const config = { maxDuration: 180 };

function responder(res, status, payload) {
  res.status(status);
  res.setHeader("Cache-Control", "no-store");
  return res.json(payload);
}

function lerBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  try { return JSON.parse(String(req.body || "")); } catch { return null; }
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return responder(res, 405, { ok: false, error: "Método não permitido." });
  }

  try {
    const body = lerBody(req);
    const projectId = String(body?.projectId || "").trim();
    const episodeId = Number(body?.episodeId);
    const auth = await exigirAcessoProjeto(req, projectId, "edit");
    if (!Number.isSafeInteger(episodeId) || episodeId <= 0) {
      return responder(res, 400, { ok: false, error: "Episódio inválido." });
    }

    // Usa somente pastas e IDs já registrados e autorizados no banco.
    const params = new URLSearchParams({
      select: "id,projeto_id,numero,titulo,pasta_entregas_id,form_entregas_id",
      id: "eq." + episodeId,
      projeto_id: "eq." + Number(projectId),
      parent_id: "is.null",
      limit: "1",
    });
    const responseEpisode = await fetch(
      SUPABASE_URL + "/rest/v1/projeto_episodios?" + params.toString(),
      {
        headers: {
          apikey: SUPABASE_PUBLISHABLE_KEY,
          Authorization: "Bearer " + auth.token,
        },
      }
    );
    const episodes = await responseEpisode.json().catch(() => []);
    const episode = responseEpisode.ok && Array.isArray(episodes) ? episodes[0] : null;
    if (!episode) {
      return responder(res, 403, { ok: false, error: "Episódio não encontrado ou sem permissão." });
    }
    if (!episode.pasta_entregas_id) {
      return responder(res, 400, { ok: false, error: "Crie primeiro a pasta de Entregas deste episódio no Google Drive." });
    }

    // Novo EP: herda somente a estrutura do último Forms existente da série.
    // Não reutilizamos o mesmo ID como destino: respostas de episódios anteriores
    // precisam permanecer na planilha e no link do seu episódio original.
    let sourceDeliveriesFormId = "";
    if (!episode.form_entregas_id && Number(episode.numero) > 1) {
      const previousParams = new URLSearchParams({
        select: "form_entregas_id",
        projeto_id: "eq." + Number(projectId),
        numero: "lt." + Number(episode.numero),
        form_entregas_id: "not.is.null",
        parent_id: "is.null",
        order: "numero.desc",
        limit: "1",
      });
      const previousResponse = await fetch(
        SUPABASE_URL + "/rest/v1/projeto_episodios?" + previousParams.toString(),
        {
          headers: {
            apikey: SUPABASE_PUBLISHABLE_KEY,
            Authorization: "Bearer " + auth.token,
          },
        }
      );
      if (!previousResponse.ok) {
        return responder(res, 502, {
          ok: false,
          error: "Não foi possível localizar o modelo do episódio anterior.",
        });
      }
      const previousEpisodes = await previousResponse.json().catch(() => []);
      sourceDeliveriesFormId =
        Array.isArray(previousEpisodes) && previousEpisodes.length
          ? String(previousEpisodes[0].form_entregas_id || "").trim()
          : "";
    }

    // O cadastro legado guarda o formulário do projeto em DRIVE_LINKS.
    // Use apenas como fonte de cópia, nunca como formulário de destino do EP.
    if (!episode.form_entregas_id && !sourceDeliveriesFormId) {
      const q = new URLSearchParams({ select: "observacoes", id: "eq." + Number(projectId), limit: "1" });
      const resp = await fetch(SUPABASE_URL + "/rest/v1/projetos?" + q.toString(), {
        headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: "Bearer " + auth.token },
      });
      if (!resp.ok) return responder(res, 502, { ok: false, error: "Não foi possível consultar o formulário original do projeto." });
      const rows = await resp.json();
      const raw = String(rows?.[0]?.observacoes || "").match(/\[\[DRIVE_LINKS\]\]([\s\S]*?)\[\[\/DRIVE_LINKS\]\]/)?.[1];
      if (raw) {
        try {
          let links;
          try { links = JSON.parse(raw); }
          catch (_) { links = JSON.parse(raw.replace(/\\n/g, "\n").replace(/\\"/g, '"')); }
          const id = String(links.formEntregasId || "").trim();
          if (/^[\w-]{15,200}$/.test(id)) sourceDeliveriesFormId = id;
        } catch (_) { /* modelo padrão permanece disponível */ }
      }
    }

    // Preferir o elenco do próprio episódio, não todos os personagens da série.
    const elencoParams = new URLSearchParams({
      select: "personagem", projeto_id: "eq." + Number(projectId), episodio_id: "eq." + episodeId,
    });
    const elencoResp = await fetch(SUPABASE_URL + "/rest/v1/episodio_elenco?" + elencoParams.toString(), {
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: "Bearer " + auth.token },
    });
    if (!elencoResp.ok) return responder(res, 502, { ok: false, error: "Não foi possível consultar o elenco do episódio." });
    const elenco = await elencoResp.json();
    const personagens = [...new Set((elenco.length ? elenco.map(x => x.personagem) : Array.isArray(body?.personagens) ? body.personagens : []).map(x => String(x || "").trim()).filter(Boolean))];
    if (!personagens.length) {
      return responder(res, 400, { ok: false, error: "Adicione personagens ao banco/elenco antes de preparar o Forms." });
    }

    const cortesParams = new URLSearchParams({
      select: "semana",
      projeto_id: "eq." + Number(projectId),
      episodio_id: "eq." + episodeId,
      order: "semana.asc",
    });
    const cortesResponse = await fetch(
      SUPABASE_URL + "/rest/v1/episodio_cortes?" + cortesParams.toString(),
      { headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: "Bearer " + auth.token } }
    );
    const cortes = await cortesResponse.json().catch(() => []);
    if (!cortesResponse.ok || !Array.isArray(cortes)) return responder(res, 502, { ok: false, error: "Não foi possível consultar os cortes do episódio. Nenhum formulário foi alterado." });
    const semanas = cortes.length
      ? cortes.map((c) => "Semana " + String(c.semana).padStart(2, "0"))
      : ["Semana 01"];

    const scriptResponse = await fetch(EPISODE_FORMS_SCRIPT_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({
        action: "preparar_formulario_episodio",
        access_token: auth.token,
        projectId,
        projectName: String(body?.projectName || "").trim(),
        episodioId: episode.id,
        episodioNumero: episode.numero,
        episodioTitulo: episode.titulo,
        entregasFolderId: episode.pasta_entregas_id,
        existingDeliveriesFormId: episode.form_entregas_id || "",
        sourceDeliveriesFormId,
        personagensEntregas: personagens,
        semanas,
        capaUrl: String(body?.capaUrl || "").trim(),
      }),
      redirect: "follow",
      signal: AbortSignal.timeout(150000),
    });

    const respostaTexto = await scriptResponse.text();
    let data;
    try { data = JSON.parse(respostaTexto); } catch {
      return responder(res, 502, { ok: false, error: "O Apps Script não retornou JSON. Confirme a nova publicação do Web App." });
    }
    if (!scriptResponse.ok || !data?.ok || data?.error) {
      return responder(res, 502, { ok: false, error: data?.error || "Falha ao preparar o Forms do episódio." });
    }
    if (Number(data.episodioId) !== episodeId || !data.formEntregas?.id || !data.planilhaEntregas?.id || data.formEntregas.id === sourceDeliveriesFormId) {
      return responder(res, 502, { ok: false, error: "O Apps Script retornou vínculos incompletos ou incompatíveis com o episódio." });
    }
    return responder(res, 200, data);
  } catch (error) {
    if (error instanceof ApiAuthError) {
      return responder(res, error.status, { ok: false, error: error.message });
    }
    return responder(res, 500, { ok: false, error: error?.message || "Erro ao preparar o Forms do episódio." });
  }
}

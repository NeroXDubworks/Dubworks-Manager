import React, { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { supabase } from "../lib/supabase";
import { converterDriveParaPreview, atualizarStatusEntregaBanco, carregarParticipantesSemanaBanco, enfileirarLembreteWhatsapp, type ParticipanteSemanaProjeto } from "../services/appServices";
import { registrarHistoricoEpisodio } from "../services/projectEpisodes";
import {
  alterarStatusCorte,
  atualizarDuracaoCorte,
  listarEntregasSemEpisodio,
  vincularEntregaAoEpisodio,
  criarCorteEpisodio,
  listarCortesEpisodio,
  listarEntregasParaCortes,
  vincularEntregaAoCorte,
  type CorteEpisodio,
  type CorteStatus,
  type EntregaCorte,
} from "../services/episodeCuts";
import { cutLabel, deliveryWeekNumbers, formatCutDuration, parseCutDuration, sumCutDurations } from "../shared/weekCuts.js";

type Props = {
  projetoId: number;
  episodioId: number;
  podeEditar: boolean;
  usuarioNome: string;
  /** Registros da hierarquia anterior criada pela Giovanna, sem migração automática. */
  subdivisoesExistentes?: Array<{ id: number; numero: number; titulo: string; status: string }>;
  onSemanaCriada?: () => Promise<void> | void;
  onEntregaAvaliada?: () => Promise<void> | void;
  atualizarChave?: number;
  podeCobrar?: boolean;
  nomeProjeto?: string;
  numeroEpisodio?: number;
  elencoEpisodio?: Array<{ personagem: string; dublador?: string | null; telefone?: string | null }>;
};

const painel: React.CSSProperties = {
  border: "1px solid rgba(139,92,246,.24)",
  borderRadius: 16,
  padding: 16,
  background: "linear-gradient(135deg, rgba(15,23,42,.96), rgba(20,15,41,.9))",
};
const campo: React.CSSProperties = {
  width: "100%", padding: "10px 12px", minHeight: 40,
  border: "1px solid rgba(148,163,184,.27)", borderRadius: 10,
  background: "#0b1020", color: "#f8fafc",
};
const botao: React.CSSProperties = {
  padding: "9px 13px", borderRadius: 10, cursor: "pointer",
  border: "1px solid rgba(139,92,246,.5)", background: "rgba(124,58,237,.25)", color: "#f5f3ff",
};
const texto: React.CSSProperties = { color: "#94a3b8", fontSize: 13 };
const estados: Record<CorteStatus, string> = {
  nao_iniciada: "Não iniciada", em_andamento: "Em andamento", pausada: "Pausada", concluida: "Concluída",
};
const statusOpcoes: CorteStatus[] = ["nao_iniciada", "em_andamento", "pausada", "concluida"];
const inicial = { duracao: "05:00", observacao: "", prazoEm: "", videoBaseUrl: "", trilhaUrl: "" };

/** Exibe semanas antigas dentro do EP a partir de entregas que JÁ possuem episodio_id correto. */
function semanasDoEpisodio(cortes: CorteEpisodio[], entregas: EntregaCorte[]): number[] {
  const numeros = new Set(cortes.map((c) => c.semana));
  entregas.forEach((e) => {
    if (e.episodio_corte_id != null) {
      const corte = cortes.find((c) => c.id === e.episodio_corte_id);
      if (corte) numeros.add(corte.semana);
    } else {
      deliveryWeekNumbers(e.semana).forEach((numero: number) => numeros.add(numero));
    }
  });
  return [...numeros].sort((a, b) => a - b);
}


export default function EpisodeWeeksPanel({ projetoId, episodioId, podeEditar, usuarioNome, subdivisoesExistentes = [], onSemanaCriada, onEntregaAvaliada, atualizarChave = 0, podeCobrar = false, nomeProjeto = "", numeroEpisodio = 0, elencoEpisodio = [] }: Props) {
  const [cortes, setCortes] = useState<CorteEpisodio[]>([]);
  const [entregas, setEntregas] = useState<EntregaCorte[]>([]);
  const [entregasSemEpisodio, setEntregasSemEpisodio] = useState<EntregaCorte[]>([]);
  const [participantesHistoricos, setParticipantesHistoricos] = useState<ParticipanteSemanaProjeto[]>([]);
  const [escalas, setEscalas] = useState<Record<number, string[]>>({});
  const [escalaCarregada, setEscalaCarregada] = useState(false);
  const [editarEscala, setEditarEscala] = useState(false);
  const [rascunhoEscala, setRascunhoEscala] = useState<string[]>([]);
  const [filtroEscala, setFiltroEscala] = useState("");
  async function listarEscalas() {
    const { data, error } = await supabase.from("episodio_semana_elenco")
      .select("semana,personagens").eq("episodio_id", episodioId);
    if (error) throw error;
    return Object.fromEntries((data || []).map(row => [Number(row.semana), (row.personagens || []) as string[]])) as Record<number, string[]>;
  }
  const [semanaSelecionada, setSemanaSelecionada] = useState<number | null>(null);
  const [entregaSelecionadaId, setEntregaSelecionadaId] = useState<number | null>(null);
  const [mostrarNovo, setMostrarNovo] = useState(false);
  const [novo, setNovo] = useState(inicial);
  const [corteEmEdicao, setCorteEmEdicao] = useState<CorteEpisodio | null>(null);
  const [duracaoEmEdicao, setDuracaoEmEdicao] = useState("");
  const [aviso, setAviso] = useState("");
  const [carregando, setCarregando] = useState(true);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState("");

  async function recarregar() {
    const [listaCortes, listaEntregas, semEpisodio, escalasAtuais] = await Promise.all([
      listarCortesEpisodio(projetoId, episodioId),
      listarEntregasParaCortes(projetoId, episodioId),
      listarEntregasSemEpisodio(projetoId),
      listarEscalas(),
    ]);
    setEscalas(escalasAtuais);
    setEscalaCarregada(true);
    setCortes(listaCortes);
    setEntregas(listaEntregas);
    setEntregasSemEpisodio(semEpisodio);
    const numeros = [...new Set([...semanasDoEpisodio(listaCortes, listaEntregas), ...Object.keys(escalasAtuais).map(Number)])].sort((a,b) => a-b);
    setSemanaSelecionada(semana =>
      semana && numeros.includes(semana) ? semana : numeros[0] || null
    );
  }

  useEffect(() => {
    let ativo = true;
    setCarregando(true);
    setEscalas({});
    setEscalaCarregada(false);
    setEditarEscala(false);
    setCortes([]);
    setEntregas([]);
    setEntregasSemEpisodio([]);
    setSemanaSelecionada(null);
    setEntregaSelecionadaId(null);
    setMostrarNovo(false);
    setCorteEmEdicao(null);
    setDuracaoEmEdicao("");
    setErro("");
    setAviso("");
    Promise.all([
      listarCortesEpisodio(projetoId, episodioId),
      listarEntregasParaCortes(projetoId, episodioId),
      listarEntregasSemEpisodio(projetoId),
      listarEscalas(),
    ]).then(([listaCortes, listaEntregas, semEpisodio, escalasAtuais]) => {
      if (!ativo) return;
      setEscalas(escalasAtuais);
      setEscalaCarregada(true);
      setCortes(listaCortes);
      setEntregas(listaEntregas);
      setEntregasSemEpisodio(semEpisodio);
      setSemanaSelecionada([...new Set([...semanasDoEpisodio(listaCortes, listaEntregas), ...Object.keys(escalasAtuais).map(Number)])].sort((a,b) => a-b)[0] || null);
    }).catch((e: any) => {
      if (ativo) setErro(e?.message || "Não foi possível carregar as semanas deste episódio.");
    }).finally(() => { if (ativo) setCarregando(false); });
    return () => { ativo = false; };
  }, [projetoId, episodioId, atualizarChave]);

  const semanas = useMemo(() => [...new Set([...semanasDoEpisodio(cortes, entregas), ...Object.keys(escalas).map(Number)])].sort((a,b) => a-b), [cortes, entregas, escalas]);
  const semanaAtual = semanaSelecionada && semanas.includes(semanaSelecionada)
    ? semanaSelecionada : semanas[0] || null;
  const proximaSemana = Math.max(0, ...semanas) + 1;
  const selecionado = cortes.find(c => c.semana === semanaAtual) || null;
  const entregasDaSemana = useMemo(() => entregas.filter((e) => {
    if (semanaAtual === null) return false;
    if (e.episodio_corte_id != null) {
      return cortes.some((c) => c.id === e.episodio_corte_id && c.semana === semanaAtual);
    }
    return deliveryWeekNumbers(e.semana).includes(semanaAtual);
  }), [entregas, cortes, semanaAtual]);
  const entregaEmFoco = entregasDaSemana.find(e => e.id === entregaSelecionadaId)
    || entregasDaSemana[0] || null;

  // O elenco de "projeto_semanas" não possui episodio_id. Só o exibimos
  // quando ESTA semana foi identificada pelas entregas vinculadas ao EP e
  // não existe um corte novo com o mesmo número (caso de EP 02).
  useEffect(() => {
    let ativo = true;
    setParticipantesHistoricos([]);
    if (semanaAtual == null || selecionado || !entregasDaSemana.length) return;
    carregarParticipantesSemanaBanco(String(projetoId), semanaAtual)
      .then((lista) => { if (ativo) setParticipantesHistoricos(lista); })
      .catch((e) => { if (ativo) console.warn("Não foi possível carregar o elenco histórico:", e); });
    return () => { ativo = false; };
  }, [projetoId, episodioId, semanaAtual, selecionado?.id, entregasDaSemana.length]);

  function normalizarPersonagem(value?: string | null) {
    return String(value || "").normalize("NFD").replace(/[\\u0300-\\u036f]/g, "")
      .toLocaleLowerCase("pt-BR").replace(/[^a-z0-9]/g, "");
  }


  const escalaDefinida = semanaAtual !== null && Object.prototype.hasOwnProperty.call(escalas, semanaAtual);
  const candidatos = [...new Map([
    ...participantesHistoricos.map(p => ({ personagem: p.personagem, dublador: p.dublador, telefone: p.telefone_dublador })),
    ...elencoEpisodio.map(p => ({ personagem: p.personagem, dublador: p.dublador, telefone: p.telefone })),
  ].filter(p => normalizarPersonagem(p.personagem)).map(p => [normalizarPersonagem(p.personagem), p] as const)).values()];
  const nomesEscalados = semanaAtual !== null && escalaDefinida ? escalas[semanaAtual] : [];
  const escalaAtual = nomesEscalados.map(nome => {
    const pessoa = candidatos.find(p => normalizarPersonagem(p.personagem) === normalizarPersonagem(nome));
    const envios = entregasDaSemana.filter(e => normalizarPersonagem(e.personagem) === normalizarPersonagem(nome))
      .sort((a,b) => String(b.data_envio || "").localeCompare(String(a.data_envio || "")) || b.id - a.id);
    const ultima = envios[0];
    const semEpisodio = entregasSemEpisodio.some(e => normalizarPersonagem(e.personagem) === normalizarPersonagem(nome) && semanaAtual !== null && deliveryWeekNumbers(e.semana).includes(semanaAtual));
    const situacao = !ultima ? (semEpisodio ? "Conferir vínculo" : "Sem entrega") :
      !ultima.video_url?.trim() ? "Sem arquivo" :
      ultima.status === "aprovado" ? "Aprovado" :
      ultima.status === "regravacao" ? "Regravação" : "Aguardando análise";
    return { personagem: nome, dublador: pessoa?.dublador, telefone: pessoa?.telefone, situacao, arquivo: Boolean(ultima?.video_url?.trim()) };
  });
  function abrirEscala() {
    setRascunhoEscala(escalaDefinida ? [...nomesEscalados] : participantesHistoricos.map(p => p.personagem));
    setFiltroEscala("");
    setEditarEscala(true);
  }
  async function salvarEscala() {
    if (!podeEditar || salvando || semanaAtual === null || !escalaCarregada) return;
    const semana = semanaAtual;
    const nomes = [...new Map(rascunhoEscala.filter(n => normalizarPersonagem(n)).map(n => [normalizarPersonagem(n), n])).values()];
    setSalvando(true); setErro("");
    try {
      const { data, error } = await supabase.from("episodio_semana_elenco").upsert({
        episodio_id: episodioId, semana, personagens: nomes, atualizado_em: new Date().toISOString()
      }, { onConflict: "episodio_id,semana" }).select("semana,personagens").single();
      if (error || !data) throw error || new Error("Escala não confirmada.");
      setEscalas(prev => ({ ...prev, [semana]: data.personagens as string[] }));
      setEditarEscala(false);
      setAviso("Personagens da semana salvos.");
    } catch (e: any) { setErro(e?.message || "Falha ao salvar escala."); }
    finally { setSalvando(false); }
  }

  async function criar(event: React.FormEvent) {
    event.preventDefault();
    if (!podeEditar || salvando || subdivisoesExistentes.length) return;
    const segundos = parseCutDuration(novo.duracao);
    if (segundos === null) {
      setErro("Duração inválida. Use MM:SS (ex.: 04:48) ou HH:MM:SS.");
      return;
    }
    const numero = proximaSemana;
    setSalvando(true);
    setErro("");
    try {
      const criado = await criarCorteEpisodio({
        projetoId, episodioId, semana: numero, duracaoSegundos: segundos,
        usuario: usuarioNome, observacao: novo.observacao,
        prazoEm: novo.prazoEm || undefined,
        videoBaseUrl: novo.videoBaseUrl, trilhaUrl: novo.trilhaUrl,
      });
      setMostrarNovo(false);
      setNovo(inicial);
      await recarregar();
      setSemanaSelecionada(criado.semana);
      if (onSemanaCriada) {
        try { await onSemanaCriada(); }
        catch (erro: any) { setErro("Semana cadastrada, mas o Forms não foi atualizado: " + (erro?.message || "erro de integração")); }
      }
    } catch (e: any) {
      setErro(e?.message || "Erro ao cadastrar semana.");
    } finally {
      setSalvando(false);
    }
  }


  function abrirEdicaoDuracao(corte: CorteEpisodio) {
    if (!podeEditar || salvando) return;
    setErro("");
    setAviso("");
    setCorteEmEdicao(corte);
    setDuracaoEmEdicao(formatCutDuration(corte.duracao_segundos));
  }

  async function salvarEdicaoDuracao(event: React.FormEvent) {
    event.preventDefault();
    const corte = corteEmEdicao;
    if (!podeEditar || salvando || !corte || corte.episodio_id !== episodioId || corte.projeto_id !== projetoId) return;
    const novaDuracaoSegundos = parseCutDuration(duracaoEmEdicao);
    if (novaDuracaoSegundos === null) {
      setErro("Duração inválida. Use MM:SS (ex.: 04:48) ou HH:MM:SS.");
      return;
    }
    if (novaDuracaoSegundos === corte.duracao_segundos) {
      setErro("A cronometragem é a mesma já cadastrada para esta semana.");
      return;
    }
    setSalvando(true);
    setErro("");
    setAviso("");
    try {
      await atualizarDuracaoCorte({
        projetoId, episodioId, corteId: corte.id, usuario: usuarioNome,
        duracaoAnteriorSegundos: corte.duracao_segundos,
        duracaoSegundos: novaDuracaoSegundos,
      });
      setCorteEmEdicao(null);
      await recarregar();
      try {
        await registrarHistoricoEpisodio({
          projetoId, episodioId, tipo: "duracao_semana_corrigida",
          descricao: cutLabel(corte.semana) + ": duração corrigida de " +
            formatCutDuration(corte.duracao_segundos) + " para " +
            formatCutDuration(novaDuracaoSegundos) + ".",
          usuario: usuarioNome,
          dados: {
            corte_id: corte.id,
            semana: corte.semana,
            duracao_anterior_segundos: corte.duracao_segundos,
            duracao_nova_segundos: novaDuracaoSegundos,
          },
        });
        setAviso("Cronometragem atualizada e registrada no histórico do episódio.");
      } catch (erroHistorico: any) {
        setAviso("Cronometragem atualizada, mas não foi possível registrar no histórico. " +
          "Avise a administração se precisar de auditoria dessa alteração.");
        console.error("Falha ao registrar alteração da cronometragem no histórico:", erroHistorico);
      }
    } catch (e: any) {
      setErro(e?.message || "Não foi possível atualizar a cronometragem da semana.");
    } finally {
      setSalvando(false);
    }
  }

  async function mudarStatus(corte: CorteEpisodio, status: CorteStatus) {
    if (!podeEditar || salvando || status === corte.status) return;
    let motivoPausa = "";
    if (status === "pausada") {
      const informado = window.prompt("Qual é o motivo da pausa?", corte.motivo_pausa || "");
      if (informado === null) return;
      motivoPausa = informado.trim();
      if (!motivoPausa) {
        setErro("A pausa precisa de uma justificativa.");
        return;
      }
    }
    setSalvando(true);
    setErro("");
    try {
      await alterarStatusCorte({ projetoId, episodioId, corteId: corte.id, status, motivoPausa, usuario: usuarioNome });
      await recarregar();
    } catch (e: any) {
      setErro(e?.message || "Não foi possível atualizar a semana.");
    } finally {
      setSalvando(false);
    }
  }

  async function vincular(entrega: EntregaCorte) {
    if (!podeEditar || !selecionado || salvando) return;
    if (!window.confirm(`Confirmar vínculo da entrega de ${entrega.personagem || entrega.dublador || "dublador"} a ${cutLabel(selecionado.semana)} deste episódio?`)) return;
    setSalvando(true);
    setErro("");
    try {
      await vincularEntregaAoCorte({
        entregaId: entrega.id, projetoId, episodioId, corteId: selecionado.id,
      });
      await recarregar();
    } catch (e: any) {
      setErro(e?.message || "Não foi possível vincular a entrega.");
    } finally {
      setSalvando(false);
    }
  }

  async function associarAoEpisodio(entrega: EntregaCorte) {
    if (!podeEditar || salvando) return;
    if (!window.confirm(
      "Associar a gravação de " + (entrega.personagem || entrega.dublador || "participante") +
      " (" + (entrega.semana || "sem semana") + ") ao episódio selecionado? " +
      "Isso NÃO apagará a avaliação e não irá alterar as respostas do Google Forms."
    )) return;
    setSalvando(true);
    setErro("");
    try {
      await vincularEntregaAoEpisodio({ entregaId: entrega.id, projetoId, episodioId });
      await registrarHistoricoEpisodio({
        projetoId, episodioId, tipo: "entrega_legada_associada",
        descricao: "Entrega histórica associada manualmente: " +
          (entrega.personagem || entrega.dublador || "participante") + " — " +
          (entrega.semana || "sem semana") + ".",
        usuario: usuarioNome, dados: { entrega_id: entrega.id },
      });
      await recarregar();
      if (onEntregaAvaliada) await onEntregaAvaliada();
    } catch (e: any) {
      setErro(e?.message || "Falha ao associar gravação ao episódio.");
    } finally {
      setSalvando(false);
    }
  }


  async function cobrarSemanaAtual() {
    if (!podeCobrar || semanaAtual == null || salvando) return;
    if (!escalaCarregada || !escalaDefinida) {
      alert("Cadastre os personagens desta semana antes de cobrar.");
      return;
    }
    const pendentes = escalaAtual.filter(p => p.situacao === "Sem entrega" && p.telefone?.trim() && p.dublador?.trim());
    if (!pendentes.length) {
      alert("Não há participantes confirmados sem entrega e com telefone nesta semana. Confira as entregas sem EP antes de cobrar.");
      return;
    }
    const ep = "EP " + String(numeroEpisodio).padStart(2, "0");
    if (!window.confirm(
      "Enviar lembrete pelo bot para " + pendentes.length + " participante(s) de " +
      ep + " · " + cutLabel(semanaAtual) + " de " + nomeProjeto + "?"
    )) return;
    setSalvando(true);
    setErro("");
    try {
      let enviados = 0;
      const falhas: string[] = [];
      for (const item of pendentes) {
        try {
          await enfileirarLembreteWhatsapp({
            projetoId: String(projetoId),
            semana: semanaAtual,
            personagem: item.personagem,
            dublador: item.dublador || "",
            telefone: item.telefone || "",
            // Chave única por episódio + semana: não confundir EPs com Semana 01.
            tipoLembrete: "episodio_semana_pendente_ep" + episodioId,
            mensagem: "Olá, " + (item.dublador || "tudo bem") +
              "! Ainda não localizamos sua entrega de " + item.personagem + " no " +
              ep + " · " + cutLabel(semanaAtual) + " de " + nomeProjeto +
              ". Se já enviou, avise a produção para conferirmos. 💜",
          });
          enviados++;
        } catch { falhas.push(item.personagem); }
      }
      alert("Lembretes enviados à fila: " + enviados +
        (falhas.length ? ". Não enviados: " + falhas.join(", ") : ""));
    } catch(e: any) {
      setErro(e?.message || "Não foi possível enviar lembretes desta semana.");
    } finally {
      setSalvando(false);
    }
  }

  async function avaliarEntrega(entrega: EntregaCorte, status: "aprovado" | "regravacao") {
    if (!podeEditar || salvando) return;
    const comentario = window.prompt(
      status === "regravacao"
        ? "Explique ao dublador o que precisa ser regravado:"
        : "Observação da aprovação (opcional):",
      entrega.comentario_lider || ""
    );
    if (comentario === null) return;
    if (status === "regravacao" && !comentario.trim()) {
      setErro("Informe o motivo e as orientações para solicitar uma regravação.");
      return;
    }
    setSalvando(true);
    setErro("");
    try {
      const salvo = await atualizarStatusEntregaBanco(entrega.id, status, usuarioNome, comentario.trim());
      if (!salvo) throw new Error("O sistema não confirmou a avaliação da entrega.");
      await registrarHistoricoEpisodio({
        projetoId,
        episodioId,
        tipo: status === "aprovado" ? "entrega_aprovada" : "regravacao_solicitada",
        descricao: (status === "aprovado" ? "Entrega aprovada: " : "Regravação solicitada: ") +
          (entrega.personagem || "Personagem") + " — " + cutLabel(semanaAtual || 1) + ".",
        usuario: usuarioNome,
        dados: { entrega_id: entrega.id, corte_id: selecionado?.id || null, comentario: comentario.trim() },
      });
      await recarregar();
      if (onEntregaAvaliada) await onEntregaAvaliada();
    } catch (e: any) {
      setErro(e?.message || "Não foi possível avaliar a entrega.");
    } finally {
      setSalvando(false);
    }
  }

  return (
    <section style={{ ...painel, display: "grid", gap: 14 }} aria-label="Semanas e cortes do episódio">
      <div style={{ display: "flex", gap: 10, justifyContent: "space-between", flexWrap: "wrap", alignItems: "center" }}>
        <div>
          <h3 style={{ color: "#f8fafc", margin: 0 }}>📅 Semanas, gravações e avaliações deste episódio</h3>
          <p style={{ ...texto, margin: "6px 0 0" }}>
            Escolha uma semana para ver as falas, assistir às gravações e avaliar no mesmo lugar. Registros antigos já vinculados a este episódio são exibidos automaticamente.
          </p>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <span style={{ color: "#c4b5fd", fontWeight: 800 }}>
            {semanas.length} semana(s) · {cortes.length ? formatCutDuration(sumCutDurations(cortes)) : "Duração histórica não cadastrada"}
          </span>
          <button type="button" style={botao} disabled={carregando || salvando} onClick={() => {
            setCarregando(true); setErro("");
            void recarregar().catch((e: any) => setErro(e?.message || "Falha ao atualizar.")).finally(() => setCarregando(false));
          }}>↻ Atualizar</button>
          {podeEditar && <button type="button" style={botao} disabled={carregando || salvando || subdivisoesExistentes.length > 0} onClick={() => setMostrarNovo(true)}>+ Cadastrar semana</button>}
        </div>
      </div>

      {erro && <p role="alert" style={{ color: "#fda4af", margin: 0 }}>{erro}</p>}
      {aviso && <p role="status" style={{ color: "#86efac", margin: 0 }}>{aviso}</p>}
      {subdivisoesExistentes.length > 0 && (
        <div style={{ padding: 11, border: "1px solid rgba(245,158,11,.35)", borderRadius: 10 }}>
          <strong style={{ color: "#fde68a" }}>Subdivisões já cadastradas ({subdivisoesExistentes.length})</strong>
          <p style={texto}>Estas subdivisões feitas anteriormente permanecem no banco. A criação de novas semanas está bloqueada neste episódio até conferirmos a correspondência, para não duplicar ou apagar o trabalho existente.</p>
          {subdivisoesExistentes.map(item => <div key={item.id} style={{ color: "#cbd5e1", fontSize: 13 }}>{item.titulo || `Item ${item.numero}`} · {item.status}</div>)}
        </div>
      )}

      {carregando && <p style={texto}>Carregando semanas e entregas...</p>}
      {!carregando && semanas.length === 0 && (
        <p style={texto}>Nenhuma semana vinculada a este episódio. Cadastre uma semana para iniciar a produção.</p>
      )}
      {semanas.length > 0 && (
        <div role="tablist" aria-label="Semanas deste episódio"
          style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(170px,1fr))", gap: 9 }}>
          {semanas.map((n) => {
            const corte = cortes.find((c) => c.semana === n);
            const quantidade = entregas.filter(e => e.episodio_corte_id != null
              ? corte?.id === e.episodio_corte_id
              : deliveryWeekNumbers(e.semana).includes(n)).length;
            return (
              <button key={n} type="button" role="tab" aria-selected={semanaAtual === n}
                disabled={salvando} onClick={() => { setSemanaSelecionada(n); setEntregaSelecionadaId(null); setEditarEscala(false); }}
                style={{ ...botao, textAlign: "left",
                  borderColor: semanaAtual === n ? "#a78bfa" : "rgba(139,92,246,.24)",
                  background: semanaAtual === n ? "rgba(124,58,237,.32)" : "rgba(2,6,23,.4)" }}>
                <strong style={{ display: "block", fontSize: 15 }}>{cutLabel(n)}</strong>
                <span style={{ ...texto, color: "#c4b5fd", display: "block", marginTop: 5 }}>
                  {corte ? formatCutDuration(corte.duracao_segundos) : "Histórico do episódio"}
                </span>
                <span style={{ ...texto, display: "block" }}>
                  {corte ? estados[corte.status] : "Sem corte novo"} · {quantidade} envio(s)
                </span>
              </button>
            );
          })}
        </div>
      )}
      {semanaAtual !== null && (
        <div style={{ background: "rgba(2,6,23,.42)", borderRadius: 12, padding: 14, display: "grid", gap: 14 }}>
          <div style={{ display: "flex", gap: 10, justifyContent: "space-between", alignItems: "center", flexWrap: "wrap" }}>
            <div>
              <strong style={{ color: "#f8fafc", fontSize: 17 }}>{cutLabel(semanaAtual)}</strong>
              <div style={texto}>
                {selecionado
                  ? "Corte cadastrado · " + formatCutDuration(selecionado.duracao_segundos)
                  : "Semana histórica do episódio · gravações e avaliações preservadas"}
              </div>
              {selecionado?.motivo_pausa && <p style={texto}>Pausa: {selecionado.motivo_pausa}</p>}
              {selecionado?.observacao && <p style={texto}>{selecionado.observacao}</p>}
              {selecionado?.prazo_em && <p style={texto}>Prazo: {new Date(selecionado.prazo_em).toLocaleDateString("pt-BR")}</p>}
            </div>
            {podeEditar && selecionado && (
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "end" }}>
                <label style={{ ...texto, display: "grid", gap: 4 }}>
                  Status do corte
                  <select style={{ ...campo, minWidth: 165 }} disabled={salvando}
                    value={selecionado.status}
                    onChange={e => void mudarStatus(selecionado, e.target.value as CorteStatus)}>
                    {statusOpcoes.map(status => <option key={status} value={status}>{estados[status]}</option>)}
                  </select>
                </label>
                <button type="button" style={botao} disabled={salvando || carregando}
                  onClick={() => abrirEdicaoDuracao(selecionado)}>
                  ✎ Editar cronometragem
                </button>
              </div>
            )}
          </div>
          {selecionado && (selecionado.video_base_url || selecionado.trilha_url) && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
              {selecionado.video_base_url && (
                <a style={{ color: "#c4b5fd" }} href={selecionado.video_base_url}
                  target="_blank" rel="noopener noreferrer">Vídeo-base ↗</a>
              )}
              {selecionado.trilha_url && (
                <a style={{ color: "#c4b5fd" }} href={selecionado.trilha_url}
                  target="_blank" rel="noopener noreferrer">Trilha/efeitos ↗</a>
              )}
            </div>
          )}
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}>
            <strong style={{ color: "#e2e8f0" }}>Acompanhamento desta semana</strong>
            {podeCobrar && (
              <button type="button" style={{ ...botao, borderColor: "rgba(52,211,153,.35)", color: "#a7f3d0" }}
                disabled={salvando || !escalaCarregada || !escalaDefinida} onClick={() => void cobrarSemanaAtual()}>
                💬 Cobrar pendentes da semana
              </button>
            )}
          </div>
          <div style={{ display: "flex", gap: 14, flexWrap: "wrap", color: "#cbd5e1", fontSize: 13 }}>
            <span>Recebidas: <strong>{entregasDaSemana.length}</strong></span>
            <span style={{ color: "#86efac" }}>Aprovadas: <strong>{entregasDaSemana.filter(e => e.status === "aprovado").length}</strong></span>
            <span style={{ color: "#fde68a" }}>Aguardando análise: <strong>{entregasDaSemana.filter(e => e.status === "pendente").length}</strong></span>
            <span style={{ color: "#fda4af" }}>Regravações: <strong>{entregasDaSemana.filter(e => e.status === "regravacao").length}</strong></span>
          </div>

          <div style={{ borderRadius: 10, padding: 12, background: "rgba(15,23,42,.55)", border: "1px solid rgba(148,163,184,.15)", display: "grid", gap: 10 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
              <strong style={{ color: "#e2e8f0" }}>Personagens desta semana {escalaDefinida ? "(" + escalaAtual.length + ")" : ""}</strong>
              {podeEditar && <button type="button" style={botao} disabled={salvando || !escalaCarregada} onClick={abrirEscala}>Gerenciar personagens da semana</button>}
            </div>
            {!escalaCarregada ? <p style={texto}>Escala indisponível. Atualize antes de cobrar.</p> : !escalaDefinida ?
              <p style={texto}>Escala ainda não definida. Selecione os personagens com falas neste corte antes de contabilizar pendências. {participantesHistoricos.length > 0 ? "Há uma escala histórica disponível como sugestão." : ""}</p> :
              <>
                <div style={{ ...texto, display: "flex", gap: 14, flexWrap: "wrap" }}>
                  <span>Com arquivo: {escalaAtual.filter(p => p.arquivo).length}/{escalaAtual.length}</span>
                  <span style={{ color: "#fda4af" }}>Sem entrega: {escalaAtual.filter(p => p.situacao === "Sem entrega").length}</span>
                  <span style={{ color: "#fde68a" }}>Sem arquivo: {escalaAtual.filter(p => p.situacao === "Sem arquivo").length}</span>
                  <span style={{ color: "#fda4af" }}>Regravações: {escalaAtual.filter(p => p.situacao === "Regravação").length}</span>
                  <span style={{ color: "#86efac" }}>Aprovados: {escalaAtual.filter(p => p.situacao === "Aprovado").length}</span>
                </div>
                {escalaAtual.length === 0 && <p style={texto}>Nenhum personagem escalado neste corte.</p>}
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(215px,1fr))", gap: 7 }}>
                  {escalaAtual.map(p => <div key={normalizarPersonagem(p.personagem)} style={{ padding: 8, borderRadius: 9, background: "rgba(2,6,23,.55)" }}>
                    <div style={{ color: "#e2e8f0", fontWeight: 700 }}>{p.personagem}</div>
                    <div style={texto}>{p.dublador || "Sem dublador cadastrado"}</div>
                    <div style={{ ...texto, color: p.situacao === "Aprovado" ? "#86efac" : ["Sem entrega","Regravação"].includes(p.situacao) ? "#fda4af" : "#fde68a" }}>{p.situacao}</div>
                  </div>)}
                </div>
              </>}
            {editarEscala && podeEditar && <div style={{ display: "grid", gap: 8 }}>
              <input style={campo} value={filtroEscala} onChange={e => setFiltroEscala(e.target.value)} placeholder="Pesquisar personagem" aria-label="Pesquisar personagem" />
              <div style={{ maxHeight: 280, overflowY: "auto", display: "grid", gap: 6 }}>
                {[...new Map([...candidatos.map(p => p.personagem), ...rascunhoEscala].map(n => [normalizarPersonagem(n), n])).values()]
                  .filter(n => normalizarPersonagem(n).includes(normalizarPersonagem(filtroEscala)))
                  .map(n => <label key={normalizarPersonagem(n)} style={{ color: "#e2e8f0", display: "flex", gap: 8, alignItems: "center" }}>
                    <input type="checkbox" disabled={salvando} checked={rascunhoEscala.some(x => normalizarPersonagem(x) === normalizarPersonagem(n))}
                      onChange={e => setRascunhoEscala(prev => e.target.checked ? [...prev, n] : prev.filter(x => normalizarPersonagem(x) !== normalizarPersonagem(n)))} />
                    {n}
                  </label>)}
              </div>
              <p style={texto}>{rascunhoEscala.length} personagem(ns) selecionado(s). Se faltar alguém, adicione ao elenco do episódio primeiro.</p>
              <div style={{ display: "flex", gap: 8 }}>
                <button type="button" style={botao} disabled={salvando} onClick={() => setEditarEscala(false)}>Cancelar</button>
                <button type="button" style={{ ...botao, background: "#6d28d9" }} disabled={salvando} onClick={() => void salvarEscala()}>Salvar personagens</button>
              </div>
            </div>}
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(270px,1fr))", gap: 14 }}>
            <div style={{ display: "grid", gap: 7, alignContent: "start" }}>
              <strong style={{ color: "#f8fafc" }}>Gravações desta semana</strong>
              {entregasDaSemana.map(entrega => (
                <button key={entrega.id} type="button" onClick={() => setEntregaSelecionadaId(entrega.id)}
                  style={{ ...botao, width: "100%", textAlign: "left",
                    background: entregaEmFoco?.id === entrega.id ? "rgba(37,99,235,.22)" : "rgba(2,6,23,.4)",
                    borderColor: entregaEmFoco?.id === entrega.id ? "#38bdf8" : "rgba(148,163,184,.16)" }}>
                  <span style={{ display: "block", fontWeight: 700 }}>
                    {entrega.personagem || "Personagem"} — {entrega.dublador || "Dublador"}
                  </span>
                  <span style={{ ...texto, color: entrega.status === "aprovado" ? "#86efac" : entrega.status === "regravacao" ? "#fda4af" : "#fde68a" }}>
                    {entrega.status === "aprovado" ? "Aprovado" : entrega.status === "regravacao" ? "Regravação" : "Aguardando análise"}
                  </span>
                </button>
              ))}
              {!entregasDaSemana.length && <p style={texto}>Nenhuma gravação recebida nesta semana.</p>}
            </div>
            <div style={{ background: "rgba(15,23,42,.7)", borderRadius: 12, padding: 13, display: "grid", gap: 9, alignContent: "start" }}>
              <strong style={{ color: "#f8fafc" }}>Prévia e avaliação</strong>
              {entregaEmFoco ? (
                <>
                  <div style={{ color: "#e2e8f0", fontWeight: 700 }}>
                    {entregaEmFoco.personagem || "Personagem"} — {entregaEmFoco.dublador || "Dublador"}
                  </div>
                  {entregaEmFoco.data_envio && <span style={texto}>Enviado em: {entregaEmFoco.data_envio}</span>}
                  {entregaEmFoco.telefone && <span style={texto}>Contato: {entregaEmFoco.telefone}</span>}
                  {entregaEmFoco.comentario && <span style={texto}>Comentário: {entregaEmFoco.comentario}</span>}
                  {entregaEmFoco.comentario_lider && <span style={texto}>Avaliação: {entregaEmFoco.comentario_lider}</span>}
                  {entregaEmFoco.video_url ? (
                    <>
                      <iframe src={converterDriveParaPreview(entregaEmFoco.video_url)}
                        title={"Gravação de " + (entregaEmFoco.personagem || entregaEmFoco.dublador || "participante")}
                        style={{ border: 0, width: "100%", minHeight: 225, borderRadius: 10 }}
                        allow="fullscreen" />
                      <a style={{ color: "#c4b5fd" }} href={entregaEmFoco.video_url}
                        target="_blank" rel="noopener noreferrer">Abrir arquivo original ↗</a>
                    </>
                  ) : <span style={texto}>Arquivo não localizado na resposta.</span>}
                  {podeEditar && (
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <button type="button" style={{ ...botao, background: "rgba(22,163,74,.2)" }}
                        disabled={salvando} onClick={() => void avaliarEntrega(entregaEmFoco, "aprovado")}>
                        ✓ Aprovar
                      </button>
                      <button type="button" style={{ ...botao, background: "rgba(190,24,93,.2)" }}
                        disabled={salvando} onClick={() => void avaliarEntrega(entregaEmFoco, "regravacao")}>
                        ↻ Solicitar regravação
                      </button>
                      {selecionado && !entregaEmFoco.episodio_corte_id &&
                        deliveryWeekNumbers(entregaEmFoco.semana).length === 1 && (
                          <button type="button" style={botao} disabled={salvando}
                            onClick={() => void vincular(entregaEmFoco)}>
                            Vincular ao corte
                          </button>
                        )}
                    </div>
                  )}
                </>
              ) : <span style={texto}>Selecione uma gravação para conferir.</span>}
            </div>
          </div>
        </div>
      )}
      {entregasSemEpisodio.length > 0 && (
        <div style={{ borderRadius: 12, padding: 14, border: "1px solid rgba(245,158,11,.3)", background: "rgba(245,158,11,.06)" }}>
          <strong style={{ color: "#fde68a" }}>
            Entregas sem episódio definido ({entregasSemEpisodio.length})
          </strong>
          <p style={{ ...texto, margin: "7px 0" }}>
            Estes registros pertencem ao projeto, mas ainda não indicam um EP.
            Verifique a gravação antes de associar; nenhuma associação é automática.
          </p>
          <div style={{ display: "grid", gap: 8 }}>
            {entregasSemEpisodio.map(entrega => (
              <div key={entrega.id}
                style={{ display: "flex", gap: 10, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap",
                  borderRadius: 9, padding: 9, background: "rgba(2,6,23,.45)" }}>
                <div style={{ display: "grid", gap: 4 }}>
                  <strong style={{ color: "#e2e8f0", fontSize: 13 }}>
                    {entrega.personagem || "Personagem"} — {entrega.dublador || "Participante"}
                  </strong>
                  <span style={texto}>
                    {entrega.semana || "Semana não informada"} · {entrega.status === "aprovado" ? "Aprovada" : "Aguardando conferência"}
                  </span>
                  {entrega.video_url && <a style={{ color: "#c4b5fd", fontSize: 12 }}
                    href={entrega.video_url} target="_blank" rel="noopener noreferrer">Conferir gravação ↗</a>}
                </div>
                {podeEditar && (
                  <button type="button" style={botao} disabled={salvando}
                    onClick={() => void associarAoEpisodio(entrega)}>
                    Associar ao EP selecionado
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {corteEmEdicao && podeEditar && createPortal((
        <div role="presentation" style={{ position: "fixed", inset: 0, background: "rgba(2,6,23,.85)", zIndex: 99999, display: "flex", alignItems: "center", justifyContent: "center", padding: 18, isolation: "isolate" }}
          onMouseDown={e => { if (e.target === e.currentTarget && !salvando) setCorteEmEdicao(null); }}>
          <form role="dialog" aria-modal="true" aria-label="Editar cronometragem da semana"
            onSubmit={e => void salvarEdicaoDuracao(e)}
            style={{ ...painel, position: "relative", width: "100%", maxWidth: 450, maxHeight: "90vh", overflowY: "auto", display: "grid", gap: 12, background: "#11162c", boxShadow: "0 30px 100px rgba(0,0,0,.85)" }}>
            <h3 style={{ color: "#f8fafc", margin: 0 }}>✎ Editar cronometragem · {cutLabel(corteEmEdicao.semana)}</h3>
            <p style={{ ...texto, margin: 0 }}>
              Duração cadastrada: <strong style={{ color: "#f8fafc" }}>{formatCutDuration(corteEmEdicao.duracao_segundos)}</strong>.
              A correção muda apenas o tempo deste corte: entregas, elenco, status e vídeos são preservados.
            </p>
            <label style={texto}>
              Nova duração (MM:SS ou HH:MM:SS) *
              <input style={campo} autoFocus required inputMode="numeric" value={duracaoEmEdicao}
                placeholder="04:48" aria-label="Nova duração da semana"
                onChange={e => setDuracaoEmEdicao(e.target.value)} />
            </label>
            {erro && <p role="alert" style={{ color: "#fda4af", margin: 0 }}>{erro}</p>}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
              <button type="button" style={botao} disabled={salvando}
                onClick={() => { setCorteEmEdicao(null); setErro(""); }}>Cancelar</button>
              <button type="submit" style={{ ...botao, background: "#6d28d9" }} disabled={salvando}>
                {salvando ? "Salvando..." : "Salvar duração"}
              </button>
            </div>
          </form>
        </div>
      ), document.body)}

      {mostrarNovo && podeEditar && createPortal((
        <div role="presentation" style={{ position: "fixed", inset: 0, background: "rgba(2,6,23,.85)", zIndex: 99999, display: "flex", alignItems: "center", justifyContent: "center", padding: 18, isolation: "isolate" }}
          onMouseDown={e => { if (e.target === e.currentTarget && !salvando) setMostrarNovo(false); }}>
          <form role="dialog" aria-modal="true" aria-label="Cadastrar semana" onSubmit={e => void criar(e)}
            style={{ ...painel, position: "relative", zIndex: 1, width: "100%", maxWidth: 500, maxHeight: "90vh", overflowY: "auto", display: "grid", gap: 12, boxShadow: "0 30px 100px rgba(0,0,0,.85)", background: "#11162c" }}>
            <h3 style={{ color: "#f8fafc", margin: 0 }}>Cadastrar {cutLabel(proximaSemana)}</h3>
            <p style={{ ...texto, margin: 0 }}>Uma semana = um único corte. Informe sua duração real, mesmo que não tenha exatamente cinco minutos.</p>
            <label style={texto}>Duração (MM:SS) *
              <input style={campo} autoFocus required value={novo.duracao} placeholder="04:48" onChange={e => setNovo(s => ({ ...s, duracao: e.target.value }))} />
            </label>
            <label style={texto}>Prazo
              <input style={campo} type="date" value={novo.prazoEm} onChange={e => setNovo(s => ({ ...s, prazoEm: e.target.value }))} />
            </label>
            <label style={texto}>Link do vídeo-base (opcional)
              <input style={campo} type="url" value={novo.videoBaseUrl} placeholder="https://..." onChange={e => setNovo(s => ({ ...s, videoBaseUrl: e.target.value }))} />
            </label>
            <label style={texto}>Link da trilha/efeitos (opcional)
              <input style={campo} type="url" value={novo.trilhaUrl} placeholder="https://..." onChange={e => setNovo(s => ({ ...s, trilhaUrl: e.target.value }))} />
            </label>
            <label style={texto}>Observações
              <textarea style={{ ...campo, minHeight: 68 }} value={novo.observacao} onChange={e => setNovo(s => ({ ...s, observacao: e.target.value }))} />
            </label>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button type="button" style={botao} disabled={salvando} onClick={() => setMostrarNovo(false)}>Cancelar</button>
              <button type="submit" style={{ ...botao, background: "#6d28d9" }} disabled={salvando}>{salvando ? "Salvando..." : "Cadastrar corte"}</button>
            </div>
          </form>
        </div>
      ), document.body)}
    </section>
  );
}

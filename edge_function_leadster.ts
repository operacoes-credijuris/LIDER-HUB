// ============================================================
// Supabase Edge Function: leadster
// Recebe webhook do Leadster e processa lead para LiderHub
// ============================================================
// Deploy: Supabase Dashboard > Edge Functions > Create new "leadster" > paste this code
//
// Secrets necessários (Project Settings > Edge Functions > Secrets):
//   LIDERHUB_API_KEY    -> chave da API LiderHub (sk_live_lh_...)
//   EWELYN_CONTACT_ID   -> UUID do contato "Sistema CMR - Alertas (Ewelyn)"
//
// Importante: ao deployar, desabilita "Verify JWT" para permitir
// webhook externo do Leadster.
// ============================================================

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";

// ============= CONFIG (UUIDs do workspace CMR) =============
const LIDERHUB_API = "https://api.liderhub.com.br";
const CONNECTION_ID = "f36203a9-037a-426a-b728-fd1fe50fa201";        // +55 31 9075-3849 (open)
const AGENT_LICITACOES = "41191a11-fab9-44af-943e-21c602dd311f";     // Amanda
const AGENT_ISENCAO = "11db27f3-ff40-4688-9885-e2f8b827592f";        // Cláudio

// ============= SECRETS (configurar no Dashboard) =============
const LIDERHUB_KEY = Deno.env.get("LIDERHUB_API_KEY") ?? "";
const EWELYN_CONTACT_ID = Deno.env.get("EWELYN_CONTACT_ID") ?? "";

// ============= HELPERS =============
const apiHeaders = () => ({
  "x-company-key": LIDERHUB_KEY,
  "Content-Type": "application/json",
});

// Pega valor de lead.lead_data (array com keys originais do form) - case-insensitive
function getLeadField(lead: any, key: string): string {
  const items = lead?.lead_data ?? [];
  const found = items.find(
    (x: any) => String(x.key).toLowerCase() === key.toLowerCase()
  );
  return String(found?.value ?? "").trim();
}

// Tenta varias keys ate achar uma que tem valor
function getLeadFieldAny(lead: any, keys: string[]): string {
  for (const key of keys) {
    const v = getLeadField(lead, key);
    if (v) return v;
  }
  return "";
}

// Classifica tese - prioridade: script_identifier > resposta do form
function classificarTese(lead: any): "licitacoes" | "isencao" {
  const data = lead.data ?? {};
  const script = String(data.script_identifier || "").toLowerCase();

  // Caminho primario: script identifier
  if (script.includes("licita")) return "licitacoes";
  if (script.includes("isen") || script.includes(" ir") || script.endsWith("ir")) {
    return "isencao";
  }

  // Fallback: resposta direta da pergunta
  const resposta = String(
    data["participa de licitacoes"] || data.participa_de_licitacoes || ""
  ).toLowerCase();
  if (resposta.includes("concorrer") || resposta.includes("processo")) {
    return "licitacoes";
  }

  // Default: isencao (segunda tese mais comum)
  return "isencao";
}

function limparTelefone(tel: any): string {
  const limpo = String(tel || "").replace(/\D/g, "");
  return limpo.startsWith("55") ? limpo : "55" + limpo;
}

async function liderhub(path: string, body: any) {
  const res = await fetch(`${LIDERHUB_API}${path}`, {
    method: "POST",
    headers: apiHeaders(),
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  return { status: res.status, ok: res.ok, data };
}

async function criarContato(nome: string, numero: string, agent: string) {
  return liderhub("/v1/contacts", {
    connection: CONNECTION_ID,
    number: numero,
    name: nome,
    agent,
  });
}

async function enviarMensagem(contactId: string, content: string) {
  return liderhub("/v1/send/message", {
    contact: contactId,
    content,
    messageType: "conversation",
    note: false,
  });
}

async function alertarEwelyn(motivo: string, lead: any, statusApi: any) {
  if (!EWELYN_CONTACT_ID) {
    console.warn("EWELYN_CONTACT_ID nao configurado - alerta nao enviado");
    return;
  }
  const texto = [
    "Lead perdido pelo Leadster",
    "",
    `Nome: ${lead.nome ?? lead.name ?? "(sem nome)"}`,
    `Telefone: ${lead.telefone ?? "(sem telefone)"}`,
    `Tese (resposta): ${lead["participa de licitacoes"] ?? lead.participa_de_licitacoes ?? "(sem resposta)"}`,
    `Problema/duvida: ${lead["problema ou duvida"] ?? lead.problema_ou_duvida ?? "(sem detalhes)"}`,
    `Origem: ${lead.script_identifier ?? lead.lead_source ?? "(desconhecido)"}`,
    `Cidade: ${lead.geolocation_city ?? "?"}, ${lead.geolocation_region ?? "?"}`,
    "",
    `Motivo: ${motivo}`,
    `API: exist=${statusApi?.exist}, created=${statusApi?.created}`,
    "",
    "Recomendado: contato manual."
  ].join("\n");

  await enviarMensagem(EWELYN_CONTACT_ID, texto);
}

// ============= HANDLER =============
serve(async (req) => {
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { "Content-Type": "application/json" },
    });
  }

  try {
    const payload = await req.json();

    // === DEBUG: payload bruto recebido ===
    console.log("=== PAYLOAD BRUTO RECEBIDO ===");
    console.log(JSON.stringify(payload, null, 2));
    console.log("=== FIM PAYLOAD ===");

    const lead = payload?.lead;
    if (!lead || !lead.data) {
      return new Response(
        JSON.stringify({
          error: "Payload invalido - esperado: { lead: { data: {...} } }",
          payloadRecebido: payload,
        }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }
    const data = lead.data;

    // Filtro 1: lead ja foi encaminhado ao WhatsApp pelo Leadster (cliente clicou no botao)
    if (String(data["whatsapp_sended?"]).toLowerCase() === "true") {
      console.log("Lead ja foi encaminhado ao WhatsApp pelo Leadster - ignorando para evitar duplicacao");
      return new Response(
        JSON.stringify({ status: "ignored", reason: "already-sent-to-whatsapp-by-leadster" }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    // Filtro 2: lead de teste do painel admin Leadster (apenas log, segue processando)
    if (data.extracted_integration_test === "true") {
      console.log("[AVISO] Lead de teste de integracao do painel Leadster");
    }

    // 1. Extrair nome e telefone do lead_data (mais confiavel que data.*)
    //    Forms diferentes usam keys diferentes: Licitacoes usa "Nome", IR usa "name"
    const nome =
      getLeadFieldAny(lead, ["Nome", "name", "Nome completo", "Seu nome"]) ||
      String(data.nome || data.name || "").trim();
    const telefoneRaw =
      getLeadFieldAny(lead, ["Telefone", "telefone", "Celular", "WhatsApp", "Phone"]) ||
      String(data.telefone || data.celular || data.whatsapp || "");
    const numero = limparTelefone(telefoneRaw);

    console.log("Lead recebido:", {
      nome,
      telefone: telefoneRaw,
      numeroLimpo: numero,
      tese_resposta: data["participa de licitacoes"] || data.participa_de_licitacoes,
      whatsapp_sended: data["whatsapp_sended?"],
      script: data.script_identifier,
      origem: data.lead_source,
    });

    // 2. Classificar tese
    const tese = classificarTese(lead);
    const agent = tese === "licitacoes" ? AGENT_LICITACOES : AGENT_ISENCAO;
    console.log(`Tese classificada: ${tese} (agent ${agent})`);
    if (!nome || !numero || numero.length < 12) {
      await alertarEwelyn("Lead com dados incompletos (nome ou telefone vazio/curto)", data, null);
      return new Response(
        JSON.stringify({ status: "invalid-data", nome, numero }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    // 3. Criar contato no LiderHub
    const criar = await criarContato(nome, numero, agent);
    console.log("Criar contato:", criar.status, criar.data);

    if (!criar.ok) {
      await alertarEwelyn(`Erro API ao criar contato (HTTP ${criar.status})`, data, criar.data);
      return new Response(
        JSON.stringify({ status: "api-error", apiResponse: criar }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    const { exist, created, id } = criar.data;

    // 4. Validar criação
    if (!exist) {
      await alertarEwelyn("WhatsApp invalido (exist=false)", data, criar.data);
      return new Response(
        JSON.stringify({ status: "alerted", reason: "no-whatsapp" }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (!created) {
      await alertarEwelyn("Contato ja existia no CRM (created=false)", data, criar.data);
      return new Response(
        JSON.stringify({ status: "alerted", reason: "duplicate", contactId: id }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    // 5. Enviar mensagem inicial
    const mensagem = tese === "licitacoes"
      ? "Olá. Gostaria de falar com um advogado sobre licitações."
      : `Olá, meu nome é ${nome}, estou interessado no serviço de Isenção do I.R.`;

    const enviar = await enviarMensagem(id, mensagem);
    console.log("Enviar mensagem:", enviar.status, enviar.data);

    if (!enviar.ok) {
      await alertarEwelyn(
        `Contato criado mas falha ao enviar mensagem (HTTP ${enviar.status})`,
        data,
        criar.data
      );
      return new Response(
        JSON.stringify({ status: "partial", contactId: id, sendError: enviar }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    return new Response(
      JSON.stringify({ status: "success", contactId: id, tese, messageId: enviar.data?.id }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );

  } catch (err) {
    console.error("Erro no workflow:", err);
    return new Response(
      JSON.stringify({ error: String(err) }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
});

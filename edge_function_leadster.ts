// ============================================================
// Supabase Edge Function: leadster
// Recebe webhook do Leadster e processa lead para LiderHub
// ============================================================
// Deploy: Supabase Dashboard > Edge Functions > Create new "leadster" > paste this code
//
// Secrets necessários (Project Settings > Edge Functions > Secrets):
//   LIDERHUB_API_KEY    -> chave da API LiderHub (sk_live_lh_...)
//   RESEND_API_KEY      -> chave da API Resend (re_...) para alertas por e-mail
//   ALERT_EMAIL_TO      -> destino(s) dos alertas, separados por virgula (default: advepedrosa@gmail.com)
//   ALERT_EMAIL_FROM    -> remetente verificado no Resend (default: alertas@carvalhomaiareal.com)
//   LEADSTER_WEBHOOK_SECRET -> mesma "Chave secreta" do Leadster (valida assinatura JWT HS256)
//   WEBHOOK_VERIFY      -> "off" | "log" | "enforce" (default "log"); use "enforce" em producao
//
// Importante: ao deployar, desabilita "Verify JWT" (do Supabase) para permitir
// webhook externo do Leadster.
// ============================================================

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";

// ============= CONFIG (UUIDs do workspace CMR) =============
const LIDERHUB_API = "https://api.liderhub.com.br";
const CONNECTION_ID = "f36203a9-037a-426a-b728-fd1fe50fa201";        // +55 31 9075-3849 (open) - workspace PÓS VENDA - validado API 2026-06-09
const AGENT_LICITACOES = "41191a11-fab9-44af-943e-21c602dd311f";     // Amanda (Licitações)
const AGENT_ISENCAO = "11db27f3-ff40-4688-9885-e2f8b827592f";        // Cláudio (Isenção IR)

// ============= SECRETS (configurar no Dashboard) =============
const LIDERHUB_KEY = Deno.env.get("LIDERHUB_API_KEY") ?? "";
// Alertas por e-mail (Resend)
const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY") ?? "";
const ALERT_EMAIL_TO = Deno.env.get("ALERT_EMAIL_TO") ?? "advepedrosa@gmail.com";
const ALERT_EMAIL_FROM = Deno.env.get("ALERT_EMAIL_FROM") ?? "alertas@carvalhomaiareal.com";

// Validação do webhook (JWT HS256 assinado pela "Chave secreta" do Leadster)
const LEADSTER_WEBHOOK_SECRET = Deno.env.get("LEADSTER_WEBHOOK_SECRET") ?? "";
const WEBHOOK_VERIFY = (Deno.env.get("WEBHOOK_VERIFY") ?? "log").toLowerCase(); // "off" | "log" | "enforce"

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
  const nome = lead.nome ?? lead.name ?? "(sem nome)";
  const texto = [
    "Lead perdido pelo Leadster",
    "",
    `Nome: ${nome}`,
    `Telefone: ${lead.telefone ?? "(sem telefone)"}`,
    `Tese (resposta): ${lead["participa de licitacoes"] ?? lead.participa_de_licitacoes ?? "(sem resposta)"}`,
    `Problema/duvida: ${lead["problema ou duvida"] ?? lead.problema_ou_duvida ?? "(sem detalhes)"}`,
    `Origem: ${lead.script_identifier ?? lead.lead_source ?? "(desconhecido)"}`,
    `Cidade: ${lead.geolocation_city ?? "?"}, ${lead.geolocation_region ?? "?"}`,
    "",
    `Motivo: ${motivo}`,
    `API: exist=${statusApi?.exist}, created=${statusApi?.created}`,
    "",
    "Recomendado: contato manual.",
  ].join("\n");

  // Sempre loga (auditoria / fallback se e-mail falhar)
  console.warn("ALERTA:", texto.replace(/\n/g, " | "));

  if (!RESEND_API_KEY) {
    console.warn("RESEND_API_KEY nao configurado - e-mail nao enviado, alerta so no log");
    return;
  }

  const destinatarios = ALERT_EMAIL_TO.split(",").map((s) => s.trim()).filter(Boolean);

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: ALERT_EMAIL_FROM,
        to: destinatarios,
        subject: `[Leadster] Lead perdido - ${nome} (${motivo})`,
        text: texto,
      }),
    });
    const body = await res.text();
    if (!res.ok) {
      console.error("Falha ao enviar e-mail de alerta:", res.status, body);
    } else {
      console.log("E-mail de alerta enviado:", res.status);
    }
  } catch (e) {
    console.error("Erro ao enviar e-mail de alerta:", String(e));
  }
}

// ============= VERIFICAÇÃO DO WEBHOOK (JWT HS256) =============
function b64urlToUint8(b64url: string): Uint8Array {
  const b64 = b64url.replace(/-/g, "+").replace(/_/g, "/");
  const pad = b64.length % 4 === 0 ? "" : "=".repeat(4 - (b64.length % 4));
  const bin = atob(b64 + pad);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return arr;
}

async function verifyJwtHS256(token: string, secret: string): Promise<boolean> {
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  const [h, p, s] = parts;
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const sig = b64urlToUint8(s);
    const data = new TextEncoder().encode(`${h}.${p}`);
    return await crypto.subtle.verify("HMAC", key, sig, data);
  } catch (_e) {
    return false;
  }
}

// Valida o JWT (HS256) que o Leadster envia no CORPO da requisicao (payload.jwt).
// true = pode prosseguir. Modos: off (ignora) | log (verifica, nao bloqueia) | enforce (bloqueia)
async function webhookAutorizado(token: string): Promise<boolean> {
  if (WEBHOOK_VERIFY === "off" || !LEADSTER_WEBHOOK_SECRET) {
    if (!LEADSTER_WEBHOOK_SECRET) console.warn("[WEBHOOK] LEADSTER_WEBHOOK_SECRET vazio - verificacao pulada");
    return true;
  }
  if (!token || token.split(".").length !== 3) {
    console.warn("[WEBHOOK] JWT ausente/invalido no corpo (payload.jwt)");
    return WEBHOOK_VERIFY !== "enforce";
  }
  const valido = await verifyJwtHS256(token, LEADSTER_WEBHOOK_SECRET);
  console.log(`[WEBHOOK] JWT (payload.jwt): ${valido ? "VALIDO" : "INVALIDO"}`);
  if (valido) return true;
  return WEBHOOK_VERIFY !== "enforce";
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

    // Valida autenticidade: Leadster envia o JWT (HS256) no CORPO, em payload.jwt
    if (!(await webhookAutorizado(payload?.jwt ?? ""))) {
      console.warn("[WEBHOOK] Rejeitado: assinatura ausente/invalida (modo enforce)");
      return new Response(JSON.stringify({ error: "unauthorized" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    }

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

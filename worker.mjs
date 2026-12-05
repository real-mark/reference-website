const reply = (status, body) => Response.json(body, {
  status,
  headers: { "Cache-Control": "no-store" },
});

async function readForm(request) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error("empty body");
  let size = 0;
  let body = "";
  const decoder = new TextDecoder();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return JSON.parse(body + decoder.decode());
    size += value.byteLength;
    if (size > 4096) {
      await reader.cancel();
      throw new Error("body too large");
    }
    body += decoder.decode(value, { stream: true });
  }
}

export default {
  async scheduled(controller, env) {
    if (!env.LEAD_EMAIL) return;
    const cutoff = new Date(controller.scheduledTime).toISOString();
    const { results: leads } = await env.DB.prepare(
      "SELECT id, channel, contact, created_at FROM leads WHERE notification = 'pending' AND created_at <= ? ORDER BY created_at, id",
    ).bind(cutoff).all();
    if (!leads.length) return;

    const { messageId } = await env.LEAD_EMAIL.send({
      from: env.LEAD_FROM,
      to: env.LEAD_TO,
      subject: `Website leads digest (${leads.length})`,
      text: leads.map(lead => [
        `Received (UTC): ${lead.created_at}`,
        `Contact via ${lead.channel}: ${lead.contact}`,
        `Lead ID: ${lead.id}`,
      ].join("\n")).join("\n\n"),
    });
    await env.DB.prepare(
      "UPDATE leads SET notification = 'accepted', email_message_id = ? WHERE notification = 'pending' AND id IN (SELECT value FROM json_each(?))",
    ).bind(messageId, JSON.stringify(leads.map(lead => lead.id))).run();
  },

  async fetch(request, env) {
    if (new URL(request.url).pathname !== "/api/contact") return reply(404, { error: "not_found" });
    if (request.method !== "POST") return reply(405, { error: "method_not_allowed" });
    if (request.headers.get("Origin") !== env.SITE_ORIGIN) return reply(403, { error: "invalid_origin" });
    if (request.headers.get("Content-Type")?.split(";")[0].trim() !== "application/json") {
      return reply(415, { error: "expected_json" });
    }

    let form;
    try {
      form = await readForm(request);
    } catch {
      return reply(400, { error: "invalid_body" });
    }

    const { id, channel, contact, consent, consentVersion, token } = form ?? {};
    if (consent !== true) return reply(422, { error: "consent_required" });
    if (!env.CONSENT_VERSION || consentVersion !== env.CONSENT_VERSION) {
      return reply(409, { error: "consent_copy_changed" });
    }
    const value = typeof contact === "string" ? contact.trim() : "";
    const normalized = channel === "whatsapp" ? value.replace(/[ ().-]/g, "") : value;
    const validContact = channel === "whatsapp"
      ? /^\+[1-9]\d{6,14}$/.test(normalized)
      : channel === "email" && normalized.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized);
    if (!validContact) return reply(422, { error: "invalid_contact" });
    if (typeof id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)
      || typeof token !== "string" || !token || token.length > 2048) {
      return reply(422, { error: "invalid_submission" });
    }

    if (!env.TURNSTILE_SECRET) {
      console.error("Turnstile secret is missing");
      return reply(503, { error: "verification_unavailable" });
    }

    let stage = "verification";
    try {
      const verification = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
        method: "POST",
        body: new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token }),
        signal: AbortSignal.timeout(5000),
      });
      if (!verification.ok) {
        console.error("Turnstile Siteverify HTTP status", verification.status);
        return reply(503, { error: "verification_unavailable" });
      }
      const check = await verification.json();
      if (!check.success || check.hostname !== new URL(env.SITE_ORIGIN).hostname || check.action !== "contact") {
        return reply(403, { error: "spam_check_failed" });
      }

      stage = "storage";
      const createdAt = new Date().toISOString();
      const result = await env.DB.prepare(
        "INSERT INTO leads (id, channel, contact, consent_version, created_at, notification) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING",
      ).bind(id, channel, normalized, consentVersion, createdAt, env.LEAD_EMAIL ? "pending" : "disabled").run();
      if (result.meta.changes === 0) {
        const previous = await env.DB.prepare("SELECT channel, contact, consent_version FROM leads WHERE id = ?").bind(id).first();
        return previous?.channel === channel && previous.contact === normalized && previous.consent_version === consentVersion
          ? reply(200, { ok: true, id })
          : reply(409, { error: "submission_id_conflict" });
      }
      return reply(201, { ok: true, id });
    } catch (error) {
      console.error("Contact submission could not be confirmed", stage, error.name, id);
      return reply(503, { error: stage === "verification" ? "verification_unavailable" : "storage_unavailable" });
    }
  },
};

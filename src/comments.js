/**
 * Idea-thread comments for /log/<thread>/.
 *
 *   GET  /api/comments?thread=<slug>   approved comments for one thread
 *   GET  /api/comments?counts=1        { slug: approvedCount, ... }
 *   POST /api/comments                 new comment (held as 'pending' until Chris approves it)
 *   GET  /api/admin/comments?status=   Chris only (Bearer token): list pending/approved/rejected
 *   POST /api/admin/comments           Chris only: approve | reject | delete | reply
 *
 * Storage: Cloudflare D1, binding NOTIFY_DB (same database as notify-me), table log_comments
 * (migrations/0002_log_comments.sql). Stores thread, name, comment text, time. No email, no IP,
 * no user agent, no cookies.
 *
 * Without the NOTIFY_DB binding, or before the migration is applied, everything answers 503
 * "offline" and the page hides the comment form.
 * Admin needs the secret COMMENTS_ADMIN_TOKEN (>= 24 chars). Without it, admin answers 503.
 */

export const LOG_THREADS = new Set(["rosie", "sentry-turret", "mycelium", "openbci", "greenhouse-capsule"]);

const MAX_BODY_BYTES = 8192;
const NAME_MAX = 40;
const COMMENT_MAX = 1500;
const COMMENT_MIN = 2;
const KEEP_UNAPPROVED_DAYS = 90; // matches /privacy/#comments
const PENDING_CAP = 100; // stop taking new comments if this many are waiting for Chris

// Best-effort, per-isolate limits. Nothing is stored. If a Workers Rate Limiting binding
// COMMENTS_LIMITER is added, it is used as well.
const WINDOW_MS = 10 * 60 * 1000;
const MAX_POSTS_PER_WINDOW = 3;
const MAX_ADMIN_FAILS_PER_WINDOW = 8;
const postHits = new Map();
const adminFails = new Map();

function recent(map, ip, now) {
  if (map.size > 5000) map.clear();
  return (map.get(ip) || []).filter((t) => now - t < WINDOW_MS);
}

function allowPost(ip, now = Date.now()) {
  const list = recent(postHits, ip, now);
  list.push(now);
  postHits.set(ip, list);
  return list.length <= MAX_POSTS_PER_WINDOW;
}

function adminBlocked(ip, now = Date.now()) {
  return recent(adminFails, ip, now).length >= MAX_ADMIN_FAILS_PER_WINDOW;
}

function noteAdminFail(ip, now = Date.now()) {
  const list = recent(adminFails, ip, now);
  list.push(now);
  adminFails.set(ip, list);
}

function clientIp(request) {
  return request.headers.get("cf-connecting-ip") || "local";
}

async function postAllowed(request, env) {
  const ip = clientIp(request);
  if (!allowPost(ip)) return false;
  if (env.COMMENTS_LIMITER && typeof env.COMMENTS_LIMITER.limit === "function") {
    const { success } = await env.COMMENTS_LIMITER.limit({ key: ip });
    return success;
  }
  return true;
}

function wantsJson(request) {
  const accept = request.headers.get("accept") || "";
  const type = request.headers.get("content-type") || "";
  return accept.includes("application/json") || type.includes("application/json");
}

async function readFields(request) {
  const len = Number(request.headers.get("content-length") || 0);
  if (len > MAX_BODY_BYTES) return null;
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return null;
  const type = request.headers.get("content-type") || "";
  if (type.includes("application/json")) {
    try {
      const obj = JSON.parse(text);
      return obj && typeof obj === "object" && !Array.isArray(obj) ? obj : null;
    } catch {
      return null;
    }
  }
  if (type.includes("application/x-www-form-urlencoded")) {
    return Object.fromEntries(new URLSearchParams(text));
  }
  return null;
}

// Control characters out, runs of spaces collapsed, no more than one blank line in a row.
function cleanText(value, { multiline }) {
  let s = String(value ?? "").normalize("NFC").replace(/\r\n?/g, "\n");
  // eslint-disable-next-line no-control-regex
  s = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, "");
  if (multiline) {
    s = s.replace(/[ \t]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n");
  } else {
    s = s.replace(/\s+/g, " ");
  }
  return s.trim();
}

function tooLinky(text) {
  const links = text.match(/https?:\/\/|www\.|\.(?:ru|cn|top|xyz)\b/gi);
  return Boolean(links && links.length > 2);
}

// Waiting and rejected comments are deleted after 90 days. Runs whenever someone posts
// or Chris opens the queue, so no cron job is needed.
async function purgeStale(env) {
  const cutoff = new Date(Date.now() - KEEP_UNAPPROVED_DAYS * 86400000).toISOString();
  await env.NOTIFY_DB.prepare("DELETE FROM log_comments WHERE status != 'approved' AND created_at < ?1").bind(cutoff).run();
}

function d1Ready(env) {
  return Boolean(env.NOTIFY_DB && typeof env.NOTIFY_DB.prepare === "function");
}

async function sha256(text) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

async function tokenOk(request, env) {
  const expected = env.COMMENTS_ADMIN_TOKEN;
  const given = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  const [a, b] = await Promise.all([sha256(String(expected)), sha256(given)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

const REPLIES = {
  ok: "Thanks. Your comment is in. It shows up once Chris has read it.",
  invalid: "That comment or name doesn't look right. Names run 1\u201340 characters, comments 2\u20131500, and links are limited.",
  rate_limited: "Too many tries. Wait a few minutes and try again.",
  offline: "Comments aren't switched on yet. Email chris@blackbarnlabs.com instead.",
  busy: "Comments are paused while Chris catches up on the ones waiting. Try again in a day or two.",
  forbidden: "Comments only work from blackbarnlabs.com.",
  error: "That didn't go through. Email chris@blackbarnlabs.com if it keeps happening.",
};

async function handlePost(request, env, json) {
  const asJson = wantsJson(request);

  const reply = async (status, code, thread) => {
    const ok = code === "ok";
    if (asJson) {
      const body = { ok, reply: REPLIES[code] };
      if (!ok) body.error = code;
      if (code === "offline") body.offline = true;
      const res = json(body, status);
      if (code === "rate_limited") res.headers.set("Retry-After", "600");
      return res;
    }
    const origin = new URL(request.url).origin;
    if (ok) {
      return new Response(null, {
        status: 303,
        headers: { Location: `${origin}/comments/thanks/`, "Cache-Control": "no-store" },
      });
    }
    const page = await env.ASSETS.fetch(new Request(`${origin}/comments/sorry/`));
    const headers = new Headers(page.headers);
    headers.set("Cache-Control", "no-store");
    return new Response(page.body, { status, headers });
  };

  // Same-origin only. Browsers send Origin on form and fetch POSTs.
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) return reply(403, "forbidden");

  if (!d1Ready(env)) return reply(503, "offline");
  if (!(await postAllowed(request, env))) return reply(429, "rate_limited");

  const fields = await readFields(request);
  if (!fields) return reply(400, "invalid");

  // Honeypot: real people never see this field. Pretend it worked, store nothing.
  if (String(fields.website || "").trim()) return reply(200, "ok");

  const thread = String(fields.thread || "").trim();
  const name = cleanText(fields.name, { multiline: false });
  const body = cleanText(fields.body, { multiline: true });

  if (
    !LOG_THREADS.has(thread) ||
    name.length < 1 || name.length > NAME_MAX ||
    body.length < COMMENT_MIN || body.length > COMMENT_MAX ||
    /https?:\/\/|@/.test(name) ||
    /^(chris|chris mackay|christopher mackay|blackbarn labs?)$/i.test(name) ||
    tooLinky(body)
  ) {
    return reply(400, "invalid");
  }

  try {
    await purgeStale(env);
    const pending = await env.NOTIFY_DB.prepare("SELECT COUNT(*) AS n FROM log_comments WHERE status = 'pending'").first();
    if (pending && pending.n >= PENDING_CAP) return reply(503, "busy");

    // Same answer whether or not it was already sent (double clicks, replays).
    const dupe = await env.NOTIFY_DB.prepare(
      "SELECT 1 AS x FROM log_comments WHERE thread = ?1 AND name = ?2 AND body = ?3 LIMIT 1"
    ).bind(thread, name, body).first();
    if (!dupe) {
      await env.NOTIFY_DB.prepare(
        "INSERT INTO log_comments (thread, name, body, is_owner, status, created_at) VALUES (?1, ?2, ?3, 0, 'pending', ?4)"
      ).bind(thread, name, body, new Date().toISOString()).run();
    }
  } catch (err) {
    console.log("[COMMENTS] store failed", String(err && err.message).slice(0, 200));
    // Migration not applied yet: behave like "not switched on".
    if (/no such table/i.test(String(err && err.message))) return reply(503, "offline");
    return reply(500, "error");
  }
  return reply(200, "ok");
}

async function handleRead(request, env, json) {
  if (!d1Ready(env)) return json({ ok: false, error: "offline", offline: true }, 503);
  const url = new URL(request.url);
  try {
    if (url.searchParams.get("counts")) {
      const { results } = await env.NOTIFY_DB.prepare(
        "SELECT thread, COUNT(*) AS n FROM log_comments WHERE status = 'approved' GROUP BY thread"
      ).all();
      const counts = {};
      for (const t of LOG_THREADS) counts[t] = 0;
      for (const row of results || []) counts[row.thread] = row.n;
      return json({ ok: true, counts });
    }
    const thread = url.searchParams.get("thread") || "";
    if (!LOG_THREADS.has(thread)) return json({ ok: false, error: "invalid" }, 400);
    const { results } = await env.NOTIFY_DB.prepare(
      "SELECT id, parent_id, name, body, is_owner, created_at FROM log_comments WHERE thread = ?1 AND status = 'approved' ORDER BY created_at ASC, id ASC LIMIT 500"
    ).bind(thread).all();
    return json({ ok: true, comments: results || [] });
  } catch (err) {
    console.log("[COMMENTS] read failed", String(err && err.message).slice(0, 200));
    // Most likely the migration hasn't been applied yet. Treat it like "not switched on".
    return json({ ok: false, error: "offline", offline: true }, 503);
  }
}

export async function handleComments(request, env, json) {
  if (request.method === "GET") return handleRead(request, env, json);
  if (request.method === "POST") return handlePost(request, env, json);
  const res = json({ ok: false, error: "method", reply: "GET or POST only." }, 405);
  res.headers.set("Allow", "GET, POST");
  return res;
}

export async function handleCommentsAdmin(request, env, json) {
  if (!env.COMMENTS_ADMIN_TOKEN || String(env.COMMENTS_ADMIN_TOKEN).length < 24 || !d1Ready(env)) {
    return json({ ok: false, error: "offline" }, 503);
  }
  const ip = clientIp(request);
  if (adminBlocked(ip)) return json({ ok: false, error: "rate_limited" }, 429);
  if (!(await tokenOk(request, env))) {
    noteAdminFail(ip);
    return json({ ok: false, error: "nope" }, 401);
  }

  try {
    if (request.method === "GET") {
      const status = new URL(request.url).searchParams.get("status") || "pending";
      if (!["pending", "approved", "rejected"].includes(status)) return json({ ok: false, error: "invalid" }, 400);
      await purgeStale(env);
      const { results } = await env.NOTIFY_DB.prepare(
        "SELECT id, thread, parent_id, name, body, is_owner, status, created_at FROM log_comments WHERE status = ?1 ORDER BY created_at DESC, id DESC LIMIT 200"
      ).bind(status).all();
      return json({ ok: true, comments: results || [] });
    }
    if (request.method !== "POST") return json({ ok: false, error: "method" }, 405);

    const fields = await readFields(request);
    if (!fields) return json({ ok: false, error: "invalid" }, 400);
    const id = Number(fields.id);
    const action = String(fields.action || "");
    if (!Number.isInteger(id) || id < 1) return json({ ok: false, error: "invalid" }, 400);

    if (action === "approve" || action === "reject") {
      await env.NOTIFY_DB.prepare("UPDATE log_comments SET status = ?1 WHERE id = ?2")
        .bind(action === "approve" ? "approved" : "rejected", id).run();
      return json({ ok: true });
    }
    if (action === "delete") {
      await env.NOTIFY_DB.prepare("DELETE FROM log_comments WHERE id = ?1").bind(id).run();
      return json({ ok: true });
    }
    if (action === "reply") {
      const body = cleanText(fields.body, { multiline: true });
      if (body.length < 1 || body.length > COMMENT_MAX) return json({ ok: false, error: "invalid" }, 400);
      const parent = await env.NOTIFY_DB.prepare("SELECT id, thread, parent_id FROM log_comments WHERE id = ?1").bind(id).first();
      if (!parent) return json({ ok: false, error: "not_found" }, 404);
      // Replies attach to the top-level comment, so threads stay one level deep.
      const top = parent.parent_id || parent.id;
      await env.NOTIFY_DB.prepare(
        "INSERT INTO log_comments (thread, parent_id, name, body, is_owner, status, created_at) VALUES (?1, ?2, 'Chris', ?3, 1, 'approved', ?4)"
      ).bind(parent.thread, top, body, new Date().toISOString()).run();
      return json({ ok: true });
    }
    return json({ ok: false, error: "invalid" }, 400);
  } catch (err) {
    console.log("[COMMENTS] admin failed", String(err && err.message).slice(0, 200));
    return json({ ok: false, error: "error" }, 500);
  }
}

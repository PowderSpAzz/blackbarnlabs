// Chris's comment queue. The page is public but useless without the secret token,
// which is checked by the Worker on every request. The token lives in sessionStorage
// (cleared when the tab closes). Everything is drawn with textContent.
(() => {
  const KEY = "bbl-comments-admin";
  const gate = document.querySelector("[data-gate]");
  const queue = document.querySelector("[data-queue]");
  const list = document.querySelector("[data-list]");
  const msg = document.querySelector("[data-msg]");
  const tabs = document.querySelectorAll("[data-tab]");
  let status = "pending";

  const el = (tag, className, text) => {
    const n = document.createElement(tag);
    if (className) n.className = className;
    if (text != null) n.textContent = text;
    return n;
  };
  const say = (text, isError) => {
    msg.textContent = text;
    msg.classList.toggle("is-error", Boolean(isError));
  };

  const api = async (method, path, body) => {
    const res = await fetch(path, {
      method,
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${sessionStorage.getItem(KEY) || ""}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      sessionStorage.removeItem(KEY);
      gate.hidden = false;
      queue.hidden = true;
      throw new Error("Wrong token.");
    }
    if (!res.ok || !data.ok) throw new Error(data.error || "Something went wrong.");
    return data;
  };

  const draw = (comments) => {
    list.replaceChildren();
    if (!comments.length) list.append(el("li", "comment-empty", `Nothing ${status}.`));
    comments.forEach((c) => {
      const li = el("li", "comment");
      const head = el("div", "comment-head");
      head.append(el("strong", "comment-name", c.name), el("span", "pill", c.thread));
      if (c.is_owner) head.append(el("span", "pill", "Chris"));
      head.append(el("time", "comment-when", new Date(c.created_at).toLocaleString()));
      li.append(head);
      String(c.body).split(/\n{2,}/).forEach((p) => li.append(el("p", "comment-body", p)));

      const reply = el("textarea", "admin-reply");
      reply.rows = 2;
      reply.maxLength = 1500;
      reply.placeholder = "Optional: reply as Chris";
      reply.setAttribute("aria-label", `Reply to ${c.name}`);

      const row = el("div", "comment-actions");
      const act = (label, cls, fn) => {
        const b = el("button", cls, label);
        b.type = "button";
        b.addEventListener("click", async () => {
          b.disabled = true;
          try { await fn(); await load(); } catch (e) { say(e.message, true); b.disabled = false; }
        });
        row.append(b);
      };
      const post = (action, extra) => api("POST", "/api/admin/comments", { id: c.id, action, ...extra });
      if (status !== "approved") {
        act("Approve", "btn", async () => {
          await post("approve");
          if (reply.value.trim()) await post("reply", { body: reply.value });
        });
      } else {
        act("Post reply", "btn", async () => {
          if (!reply.value.trim()) throw new Error("Write a reply first.");
          await post("reply", { body: reply.value });
        });
      }
      if (status !== "rejected") act("Reject", "btn btn-ghost", () => post("reject"));
      act("Delete", "btn btn-ghost", () => post("delete"));
      li.append(reply, row);
      list.append(li);
    });
  };

  async function load() {
    say("Loading\u2026", false);
    try {
      const data = await api("GET", `/api/admin/comments?status=${status}`);
      draw(data.comments);
      say(`${data.comments.length} ${status}`, false);
      gate.hidden = true;
      queue.hidden = false;
    } catch (e) {
      say(e.message, true);
    }
  }

  document.querySelector("[data-login]").addEventListener("submit", (event) => {
    event.preventDefault();
    sessionStorage.setItem(KEY, event.target.elements.token.value.trim());
    event.target.reset();
    load();
  });
  tabs.forEach((t) => t.addEventListener("click", () => {
    status = t.getAttribute("data-tab");
    tabs.forEach((x) => x.setAttribute("aria-pressed", String(x === t)));
    load();
  }));
  document.querySelector("[data-signout]").addEventListener("click", () => {
    sessionStorage.removeItem(KEY);
    location.reload();
  });
  if (sessionStorage.getItem(KEY)) load();
})();

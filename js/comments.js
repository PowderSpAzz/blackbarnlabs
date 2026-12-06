// Idea-thread comments. Progressive enhancement: without JS the form still posts to
// /api/comments and the Worker answers with a plain page. Everything from the server is
// drawn with textContent, never innerHTML.
(() => {
  const MESSAGES = {
    ok: "Thanks. Your comment is in. It shows up once Chris has read it.",
    invalid: "Check your name and comment. Names run 1\u201340 characters, comments 2\u20131500, and links are limited.",
    rate_limited: "Too many tries from your connection. Wait a few minutes and try again.",
    busy: "Comments are paused while Chris catches up on the ones waiting. Try again in a day or two.",
    offline: "Comments aren't switched on yet. Email chris@blackbarnlabs.com instead.",
    error: "That didn't go through. Try again, or email chris@blackbarnlabs.com.",
  };

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  };

  const when = (iso) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime())
      ? ""
      : d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
  };

  const drawComment = (c, replies) => {
    const li = el("li", c.is_owner ? "comment is-owner" : "comment");
    li.id = `c-${c.id}`;
    const head = el("div", "comment-head");
    head.append(el("strong", "comment-name", c.name));
    if (c.is_owner) head.append(el("span", "pill", "Chris"));
    const time = el("time", "comment-when", when(c.created_at));
    time.dateTime = c.created_at;
    head.append(time);
    li.append(head);
    String(c.body).split(/\n{2,}/).forEach((para) => li.append(el("p", "comment-body", para)));
    if (replies && replies.length) {
      const ol = el("ol", "comment-replies");
      replies.forEach((r) => ol.append(drawComment(r, null)));
      li.append(ol);
    }
    return li;
  };

  const countLabel = (n) => (n === 1 ? "1 comment" : `${n} comments`);

  const section = document.querySelector("[data-comments]");
  if (section) {
    const thread = section.getAttribute("data-comments");
    const list = section.querySelector("[data-comment-list]");
    const form = section.querySelector("form[data-comment-form]");
    const heading = section.querySelector("[data-comment-heading]");
    const status = section.querySelector("[data-comment-status]");
    const button = form && form.querySelector("button[type=submit]");

    const show = (text, isError) => {
      if (!status) return;
      status.textContent = text;
      status.classList.toggle("is-error", Boolean(isError));
    };

    const load = async () => {
      try {
        const res = await fetch(`/api/comments?thread=${encodeURIComponent(thread)}`, { headers: { Accept: "application/json" } });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) throw new Error(data.error || "error");
        const top = data.comments.filter((c) => !c.parent_id);
        const kids = new Map();
        data.comments.filter((c) => c.parent_id).forEach((c) => {
          kids.set(c.parent_id, [...(kids.get(c.parent_id) || []), c]);
        });
        list.replaceChildren();
        if (!top.length) {
          list.append(el("li", "comment-empty", "No comments yet. Be the first to add one."));
        }
        top.forEach((c) => list.append(drawComment(c, kids.get(c.id))));
        if (heading) heading.textContent = data.comments.length ? `Comments (${data.comments.length})` : "Comments";
      } catch {
        list.replaceChildren(el("li", "comment-empty", "Comments aren't switched on right now."));
        if (form) form.hidden = true;
      }
    };
    load();

    if (form) {
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (!form.checkValidity()) {
          form.reportValidity();
          return;
        }
        if (button) button.disabled = true;
        show("Sending\u2026", false);
        try {
          const res = await fetch(form.action, {
            method: "POST",
            headers: { Accept: "application/json" },
            body: new URLSearchParams(new FormData(form)),
          });
          const data = await res.json().catch(() => ({}));
          if (res.ok && data.ok) {
            show(MESSAGES.ok, false);
            form.reset();
          } else {
            show(MESSAGES[data.error] || MESSAGES.error, true);
          }
        } catch {
          show(MESSAGES.error, true);
        } finally {
          if (button) button.disabled = false;
        }
      });
    }
  }

  // Comment counts on the /log/ thread list.
  const counters = document.querySelectorAll("[data-comment-count]");
  if (counters.length) {
    fetch("/api/comments?counts=1", { headers: { Accept: "application/json" } })
      .then((res) => res.json())
      .then((data) => {
        if (!data || !data.ok) return;
        counters.forEach((node) => {
          const n = data.counts[node.getAttribute("data-comment-count")];
          if (typeof n === "number") node.textContent = n ? countLabel(n) : "No comments yet";
        });
      })
      .catch(() => {});
  }
})();

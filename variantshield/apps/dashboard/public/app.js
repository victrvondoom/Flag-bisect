import { api, ApiError, session } from "./api.js";
import { chip, h, toast } from "./ui.js";
import { commandCenter, control, observatory, trialBoard, variantBench, verdictRoom } from "./views.js";
import { contractsView } from "./contracts.js";
import { integrationView } from "./integration.js";
import { ledgerView } from "./ledger.js";
import { incidentRoom } from "./bisect.js";
import { rehearsalView } from "./rehearsal.js";

const ROUTES = [
  ["#/rehearsal", "Rehearsal", rehearsalView, "Predict"],
  ["#/incidents", "Incident Room", incidentRoom, "Investigate"],
  ["#/command", "Command Center", commandCenter, "Experiments"], ["#/board", "Trial Board", trialBoard], ["#/bench", "Variant Bench", variantBench],
  ["#/observatory", "Reliability Observatory", observatory], ["#/verdict", "Dual Verdict Room", verdictRoom], ["#/control", "Experiment Control", control], ["#/contracts", "Cross-Surface Contracts", contractsView, "Governance"], ["#/ledger", "Decision Ledger", ledgerView], ["#/integration", "Integration", integrationView, "System"],
];
const app = document.getElementById("app");

// The server decides the product mode and the identity mode. Both are public and carry no secret.
let config = { product: "full", identity: "self-declared" };
const BISECT_ROUTES = new Set(["#/incidents", "#/integration"]);
const routes = () => (config.product === "bisect" ? ROUTES.filter((r) => BISECT_ROUTES.has(r[0])) : ROUTES);
const brand = () => (config.product === "bisect" ? "FLAG BISECT" : "VARIANTSHIELD");
const byCredential = () => config.identity === "credential";

function login(message) {
  const token = h("input", { id: "token", type: "password", autocomplete: "off", required: true });
  const actor = h("input", { id: "actor", autocomplete: "name", placeholder: "Your name (recorded in the audit log)", value: session.actor, maxlength: 64 });
  app.replaceChildren(h("main", { id: "main", class: "login card" }, h("h1", {}, brand()),
    h("p", { class: "muted" }, config.product === "bisect"
      ? "Find which flag change broke production, and restore it only after a second person approves. Independent community project, not an official Flagsmith product."
      : "Variant-level reliability guardrails for Flagsmith experiments. Independent community project, not an official Flagsmith product."),
    message ? h("div", { class: "banner bad", role: "alert" }, message) : null,
    h("form", { onsubmit: async (e) => { e.preventDefault(); session.token = token.value.trim(); session.actor = actor.value.trim(); try { await api("GET", "/api/plans"); if (byCredential()) session.actor = (await api("GET", "/api/whoami")).actor; location.hash = config.product === "bisect" ? "#/incidents" : "#/command"; render(); } catch (x) { session.token = ""; login(x instanceof ApiError && x.status === 401 ? "That admin token was not accepted." : x.message); } } },
      h("label", { for: "token" }, byCredential() ? "Your personal token (the server knows who you are from it)" : "Admin token (VARIANTSHIELD_ADMIN_TOKEN)"), token, byCredential() ? null : h("label", { for: "actor" }, "Actor name"), byCredential() ? null : actor, h("p", {}, h("button", { class: "primary", type: "submit" }, "Sign in")),
      h("p", { class: "muted" }, "The token is kept in this tab's session storage only and sent to this server."))));
}

let cleanups = [];
const leave = () => { for (const f of cleanups) { try { f(); } catch { /* ignore */ } } cleanups = []; };

function theme(next) {
  try { if (next) localStorage.setItem("vs.theme", next); } catch { /* storage unavailable */ }
  let t = "system";
  try { t = localStorage.getItem("vs.theme") || "system"; } catch { /* storage unavailable */ }
  if (t === "system") document.documentElement.removeAttribute("data-theme"); else document.documentElement.setAttribute("data-theme", t);
  return t;
}
theme();

async function render() {
  leave();
  if (!session.token) return login();
  const hash = routes().some((r) => r[0] === location.hash) ? location.hash : "#/incidents";
  const [, title, view] = routes().find((r) => r[0] === hash);
  const nav = h("nav", { class: "side", "aria-label": "Primary" }, h("div", { class: "brand" }, h("img", { src: "/favicon.svg", alt: "" }), brand()),
    routes().flatMap(([href, label, , group]) => [group ? h("div", { class: "navgroup", "aria-hidden": "true" }, group) : null, h("a", { href, "aria-current": href === hash ? "page" : null, class: href === "#/incidents" ? "hot" : null }, label)]),
    h("div", { class: "disclaimer" }, h("div", { class: "who" }, `Signed in as ${session.actor || "admin"}`), h("br"), "Independent community project. Not an official Flagsmith product or an endorsed integration.", h("br"), h("br"),
      h("div", { class: "row" }, h("button", { onclick: () => { session.token = ""; render(); } }, "Sign out"),
        h("button", { class: "ghost", "aria-label": "Switch colour theme", onclick: (e) => { const order = ["system", "dark", "light"]; const n = order[(order.indexOf(theme()) + 1) % 3]; theme(n); e.currentTarget.textContent = `Theme: ${n}`; } }, `Theme: ${theme()}`))));
  const main = h("main", { id: "main" }, h("p", { class: "muted", role: "status" }, `Loading ${title}…`));
  app.replaceChildren(h("div", { class: "shell" }, nav, main));
  document.title = `${title} · ${config.product === "bisect" ? "Flag Bisect" : "VariantShield"}`;
  try {
    main.replaceChildren(await view({ navigate: (to) => { if (location.hash === to) render(); else location.hash = to; }, onLeave: (f) => cleanups.push(f) }));
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) { session.token = ""; return login("Your session is no longer valid. Sign in again."); }
    main.replaceChildren(h("div", { class: "banner bad", role: "alert" }, `Could not load ${title}: ${e.message}`), h("button", { onclick: render }, "Retry"));
  }
}

addEventListener("hashchange", render);
fetch("/api/public-config")
  .then((r) => (r.ok ? r.json() : null))
  .then((c) => { if (c) config = { ...config, ...c }; })
  .catch(() => { /* keep the defaults */ })
  .finally(render);
void chip; void toast;

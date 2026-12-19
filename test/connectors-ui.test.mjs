import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { createContext, runInContext } from "node:vm";
import { mountConnectors } from "../web/connectors.js";

// Minimal DOM surface for dependency-free behavior tests. Reject HTML sinks outright.
class Element {
  constructor(tag, ownerDocument) {
    this.tag = tag;
    this.ownerDocument = ownerDocument;
    this.children = [];
    this.attributes = new Map();
    this.handlers = new Map();
    this.text = "";
  }
  get textContent() { return this.text + this.children.map((child) => child.textContent).join(""); }
  set textContent(value) { this.text = String(value); this.replaceChildren(); }
  set innerHTML(_) { assert.fail("Connector metadata must never be rendered as HTML"); }
  get isConnected() { return this.tag === "main" || Boolean(this.parent?.isConnected); }
  setAttribute(name, value) { this.attributes.set(name, value); }
  removeAttribute(name) { this.attributes.delete(name); }
  addEventListener(name, handler) { this.handlers.set(name, handler); }
  append(...items) { for (const item of items) { item.parent = this; this.children.push(item); } }
  replaceChildren(...items) {
    for (const child of this.children) child.parent = null;
    this.children = [];
    this.append(...items);
  }
  *descendants() { for (const child of this.children) { yield child; yield* child.descendants(); } }
}

function fixture(t) {
  const decorated = [];
  const doc = {
    createElement: (tag) => new Element(tag, doc),
    defaultView: { FactorySkin: { decorateLoading: (node) => decorated.push(node) } },
  };
  const main = doc.createElement("main");
  const requests = [];
  const view = mountConnectors(main, {
    fetchImpl: (url, options) => new Promise((resolve, reject) => requests.push({ url, options, resolve, reject })),
  });
  t.after(() => view.dispose());
  const nodes = () => [...main.descendants()];
  const button = nodes().find((node) => node.tag === "button");
  return {
    main, requests, view, button, nodes, decorated,
    click: () => button.handlers.get("click")(),
    async complete(response) { requests.at(-1).resolve(response); await setImmediate(); },
    async respond(inventory) { await this.complete({ ok: true, json: async () => inventory }); },
  };
}

const entry = (id, state, fields = {}) => ({ id, name: id, description: "", state, setup: "", actions: [], ...fields });

test("loads only the local read-only inventory and shows all documented statuses/actions", async (t) => {
  const f = fixture(t);
  assert.match(f.main.textContent, /当前设备.*正在读取连接器/);
  assert.equal(f.decorated.length, 1);
  assert.equal(f.button.attributes.get("aria-disabled"), "true");
  const { url, options } = f.requests[0];
  assert.equal(url, "/api/connectors");
  assert.equal(options.method, "GET");
  assert.equal(options.mode, "same-origin");
  assert.equal(options.redirect, "error");
  assert.equal(options.cache, "no-store");
  assert.deepEqual(options.headers, { Accept: "application/json" });
  assert.equal(options.body, undefined);
  f.click();
  await f.view.refresh();
  assert.equal(f.requests.length, 1, "page and topbar refresh coalesce while loading");
  await f.respond({ deviceId: "fixture-device", connectors: [
    entry("calendar", "ready", { name: "日历", description: "审阅本地日程。", setup: "在本机配置。\n第二步：核对日历。", actions: [
      { id: "list-events", label: "列出日程", description: "读取日程列表。" },
      { id: "list-calendars", label: "列出日历", description: "读取日历目录。" },
    ] }),
    entry("files", "needs-setup"), entry("notes", "disabled"), entry("drafts", "draft"),
  ] });
  assert.equal(f.button.attributes.has("aria-disabled"), false);
  assert.match(f.main.textContent, /当前设备fixture-device/);
  assert.deepEqual(f.nodes().filter((n) => n.className?.startsWith("pill ")).map((n) => n.textContent), ["已就绪", "待配置", "已停用", "草稿"]);
  assert.deepEqual(f.nodes().filter((n) => n.className === "connectors__action").map((n) => n.textContent), ["列出日程list-events读取日程列表。", "列出日历list-calendars读取日历目录。"]);
  assert.ok(f.nodes().some((n) => n.className === "connectors__setup-text" && n.textContent === "在本机配置。\n第二步：核对日历。"));
  assert.match(f.main.textContent, /暂无登记动作/);
  assert.equal(f.nodes().filter((n) => n.tag === "button").length, 1);
});

test("renders every advertised field as literal text and ignores non-display data", async (t) => {
  const f = fixture(t);
  const markup = '<img src="/fixture-image" onerror="alert(1)">';
  await f.respond({ deviceId: markup, credential: "ignored-device-credential", connectors: [entry("<b>identifier</b>", "__proto__", {
    name: "<h1>名字</h1>", description: "<iframe>介绍</iframe>", setup: markup,
    password: "ignored-connector-password", authUrl: "ignored-auth-url",
    actions: [{ id: "<code>action</code>", label: "<button>标签</button>", description: "<a>说明</a>", token: "ignored-action-token", command: "ignored-command" }],
  })] });
  for (const value of [markup, "<b>identifier</b>", "<h1>名字</h1>", "<iframe>介绍</iframe>", "<code>action</code>", "<button>标签</button>", "<a>说明</a>"]) {
    assert.ok(f.nodes().some((n) => n.textContent === value), `renders ${value} literally`);
  }
  assert.match(f.main.textContent, /状态未知/);
  assert.doesNotMatch(f.main.textContent, /ignored-|__proto__/);
  assert.ok(!f.nodes().some((n) => ["img", "iframe", "a", "input", "form", "script"].includes(n.tag)));
});

test("empty inventory is distinct from failure; locale changes do not fetch", async (t) => {
  const f = fixture(t);
  await f.respond({ deviceId: "fixture-device", connectors: [] });
  assert.match(f.main.textContent, /当前设备暂无连接器/);
  assert.equal(f.nodes().find((n) => n.attributes.get("role") === "status")?.textContent, "当前设备暂无连接器本机操作员登记后，刷新列表即可查看。");
  f.view.setLanguage("en");
  assert.match(f.main.textContent, /Current devicefixture-device/);
  assert.match(f.main.textContent, /No connectors on this device/);
  assert.equal(f.requests.length, 1);
});

test("missing route, invalid responses and network errors stay generic and can be refreshed", async (t) => {
  const f = fixture(t);
  await f.complete({ ok: false, status: 404, json: () => assert.fail("Must not read the server error body") });
  assert.match(f.main.textContent, /当前设备的工厂服务尚未提供连接器列表/);
  f.click();
  assert.match(f.main.textContent, /正在读取连接器/);
  await f.respond({ deviceId: "fixture-device", connectors: [null] });
  assert.match(f.main.textContent, /无法读取连接器列表/);
  assert.doesNotMatch(f.main.textContent, /Invalid connector/);
  f.click();
  f.requests.at(-1).reject(new Error("ignored-server-diagnostic"));
  await setImmediate();
  assert.equal(f.nodes().filter((n) => n.attributes.get("role") === "alert").length, 1);
  assert.doesNotMatch(f.main.textContent, /ignored-server-diagnostic/);
  f.click();
  await f.respond({ deviceId: "fixture-device", connectors: [entry("recovered", "ready")] });
  assert.match(f.main.textContent, /fixture-device.*recovered/);
  assert.equal(f.requests.length, 4);
});

test("leaving the page aborts the request and late results cannot redraw", async (t) => {
  const f = fixture(t);
  const signal = f.requests[0].options.signal;
  f.view.dispose();
  assert.ok(signal.aborted);
  const otherPage = f.main.ownerDocument.createElement("h1");
  otherPage.textContent = "Other page";
  f.main.replaceChildren(otherPage);
  await f.respond({ deviceId: "old-device", connectors: [entry("late-result", "ready")] });
  await f.view.refresh();
  f.view.setLanguage("en");
  assert.equal(f.main.textContent, "Other page");
  assert.equal(f.requests.length, 1);
});

test("dashboard advertises the connector hash and loads its scoped styles", () => {
  const html = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
  assert.match(html, /href="#\/connectors" data-route="connectors"/);
  assert.match(html, /href="connectors\.css"/);
});

test("a delayed refresh from another route cannot overwrite the connector view", async () => {
  const source = readFileSync(new URL("../web/app.js", import.meta.url), "utf8");
  const start = source.indexOf("  async function refreshCurrent() {");
  const end = source.indexOf("  function bind() {", start);
  assert.ok(start !== -1 && end > start, "locates dashboard refresh handler");

  let release, started;
  const scheduled = new Promise((resolve) => { started = resolve; });
  const schedulePage = {};
  const connectorPage = {};
  const main = { page: connectorPage, replaceChildren(page) { this.page = page; } };
  let toastCount = 0;
  const ctx = createContext({
    URLSearchParams,
    location: { hash: "#/schedules" },
    currentRouteId: 1,
    api: async () => ({ ok: false }),
    renderSchedules: () => new Promise((resolve) => { release = resolve; started(); }),
    $: () => main,
    t: (key) => key,
    toast: () => { toastCount++; },
  });
  runInContext(source.slice(start, end), ctx);
  const pending = runInContext("refreshCurrent()", ctx);
  await scheduled;
  ctx.location.hash = "#/connectors";
  ctx.currentRouteId++;
  release(schedulePage);
  await pending;
  assert.equal(main.page, connectorPage);
  assert.equal(toastCount, 0);

  ctx.location.hash = "#/schedules";
  ctx.currentRouteId++;
  ctx.renderSchedules = async () => schedulePage;
  await runInContext("refreshCurrent()", ctx);
  assert.equal(main.page, schedulePage);
  assert.equal(toastCount, 1);
});

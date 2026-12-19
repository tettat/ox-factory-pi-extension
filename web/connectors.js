// Read-only inventory for the device serving this dashboard. No Hub discovery.
const INVENTORY_URL = "/api/connectors";
const READ_TIMEOUT_MS = 15_000;
const STATE_STYLE = new Map([
  ["ready", "pill--done"],
  ["needs-setup", "pill--stale"],
  ["disabled", "pill--aborted"],
  ["draft", "pill--pending"],
]);

const COPY = {
  zh: {
    title: "连接器",
    scope: "仅显示当前设备的连接器，不包含 Hub 上的其他设备。登录和配置由本机操作员完成。",
    device: "当前设备",
    refresh: "刷新列表",
    loading: "正在读取连接器…",
    empty: "当前设备暂无连接器",
    emptyHint: "本机操作员登记后，刷新列表即可查看。",
    error: "无法读取连接器列表",
    errorHint: "请确认本机工厂服务正在运行，然后刷新重试。",
    unavailableHint: "当前设备的工厂服务尚未提供连接器列表。",
    setup: "本机配置指引",
    noSetup: "暂无配置指引。需要登录或配置时，请联系本机操作员。",
    actions: "动作说明",
    noActions: "暂无登记动作。",
    states: { ready: "已就绪", "needs-setup": "待配置", disabled: "已停用", draft: "草稿", unknown: "状态未知" },
  },
  en: {
    title: "Connectors",
    scope: "Only this device is listed, not other Hub devices. Sign-in and setup are handled by the local operator.",
    device: "Current device",
    refresh: "Refresh list",
    loading: "Loading connectors…",
    empty: "No connectors on this device",
    emptyHint: "Refresh after the local operator registers a connector.",
    error: "Unable to load connectors",
    errorHint: "Check that the local factory service is running, then refresh to retry.",
    unavailableHint: "The factory service on this device does not provide a connector list yet.",
    setup: "Local setup instructions",
    noSetup: "No setup instructions. Ask the local operator if sign-in or setup is needed.",
    actions: "Actions",
    noActions: "No actions registered.",
    states: { ready: "Ready", "needs-setup": "Needs setup", disabled: "Disabled", draft: "Draft", unknown: "Unknown state" },
  },
};

const text = (value) => typeof value === "string" ? value.trim() : "";

function readInventory(raw) {
  if (!text(raw?.deviceId) || !Array.isArray(raw?.connectors)) throw new Error("Invalid connector inventory");
  // Copy only display fields; never consume manifest internals, URLs or credentials.
  return {
    deviceId: text(raw.deviceId),
    connectors: raw.connectors.map((item) => {
      const id = text(item?.id);
      if (!id || !Array.isArray(item.actions)) throw new Error("Invalid connector record");
      return {
        id,
        name: text(item.name) || id,
        description: text(item.description),
        state: STATE_STYLE.has(item.state) ? item.state : "unknown",
        setup: text(item.setup),
        actions: item.actions.map((action) => {
          const id = text(action?.id);
          if (!id) throw new Error("Invalid connector action");
          return { id, label: text(action.label) || id, description: text(action.description) };
        }),
      };
    }),
  };
}

export function mountConnectors(root, { language = "zh", fetchImpl = (...args) => fetch(...args) } = {}) {
  const doc = root.ownerDocument;
  let copy = language === "en" ? COPY.en : COPY.zh;
  let view = { kind: "loading" };
  let activeRead = null;
  let disposed = false;

  function el(tag, classes, content) {
    const node = doc.createElement(tag);
    if (classes) node.className = classes;
    if (content !== undefined) node.textContent = content;
    return node;
  }

  const page = el("section", "page connectors-page");
  const header = el("header", "card connectors__header");
  const head = el("div", "connectors__row");
  const title = el("h1", "connectors__title");
  title.id = "connectorsTitle";
  page.setAttribute("aria-labelledby", title.id);
  const refreshButton = el("button", "btn");
  refreshButton.type = "button";
  const refreshIcon = el("span", "btn__icon", "↻");
  refreshIcon.setAttribute("aria-hidden", "true");
  const refreshLabel = el("span", "btn__text");
  refreshButton.append(refreshIcon, refreshLabel);
  head.append(title, refreshButton);
  const scope = el("p", "connectors__scope");
  const identity = el("dl", "connectors__device");
  const deviceLabel = el("dt");
  const device = el("code");
  const deviceValue = el("dd");
  deviceValue.append(device);
  identity.append(deviceLabel, deviceValue);
  header.append(head, scope, identity);
  const result = el("div", "connectors__result");
  page.append(header, result);
  root.replaceChildren(page);

  function renderCard(connector) {
    const card = el("li", "card connectors__card");
    const heading = el("div", "connectors__row");
    heading.append(
      el("h2", "connectors__name", connector.name),
      el("span", `pill ${STATE_STYLE.get(connector.state) || "pill--aborted"}`, copy.states[connector.state]),
    );
    card.append(heading);
    if (connector.id !== connector.name) card.append(el("code", "connectors__id", connector.id));
    if (connector.description) card.append(el("p", "connectors__description", connector.description));

    const actions = el("div", "connectors__actions");
    actions.append(el("h3", "connectors__label", copy.actions));
    if (connector.actions.length) {
      const list = el("ul", "connectors__action-list");
      for (const action of connector.actions) {
        const item = el("li", "connectors__action");
        const label = el("div", "connectors__action-label");
        label.append(el("strong", null, action.label));
        if (action.id !== action.label) label.append(el("code", "connectors__id", action.id));
        item.append(label);
        if (action.description) item.append(el("p", "connectors__description", action.description));
        list.append(item);
      }
      actions.append(list);
    } else actions.append(el("p", "connectors__description", copy.noActions));

    const setup = el("div", "connectors__setup");
    setup.append(
      el("h3", "connectors__label", copy.setup),
      el("p", "connectors__setup-text", connector.setup || copy.noSetup),
    );
    card.append(actions, setup);
    return card;
  }

  function render() {
    title.textContent = copy.title;
    scope.textContent = copy.scope;
    deviceLabel.textContent = copy.device;
    refreshLabel.textContent = copy.refresh;
    // aria-disabled + the in-flight guard preserve keyboard focus while loading.
    if (view.kind === "loading") refreshButton.setAttribute("aria-disabled", "true");
    else refreshButton.removeAttribute("aria-disabled");
    device.textContent = view.inventory?.deviceId || "—";

    if (view.kind === "loaded" && view.inventory.connectors.length) {
      const list = el("ul", "connectors__list");
      for (const connector of view.inventory.connectors) list.append(renderCard(connector));
      result.replaceChildren(list);
      return;
    }

    const error = view.kind === "error";
    const box = el("div", `card empty${error ? " connectors__error" : ""}`);
    box.setAttribute("role", error ? "alert" : "status");
    const loading = view.kind === "loading";
    box.append(el("p", "empty__title", loading ? copy.loading : error ? copy.error : copy.empty));
    if (!loading) box.append(el("p", "connectors__hint", error
      ? (view.unavailable ? copy.unavailableHint : copy.errorHint) : copy.emptyHint));
    result.replaceChildren(box);
    if (loading) doc.defaultView?.FactorySkin?.decorateLoading(box);
  }

  async function refresh() {
    if (disposed || activeRead || !page.isConnected) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), READ_TIMEOUT_MS);
    activeRead = { controller, timer };
    view = { kind: "loading" };
    render();
    try {
      const response = await fetchImpl(INVENTORY_URL, {
        method: "GET",
        mode: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      view = response.ok
        ? { kind: "loaded", inventory: readInventory(await response.json()) }
        : { kind: "error", unavailable: response.status === 404 };
    } catch {
      // Do not show or log response bodies, exception text, or credentials.
      view = { kind: "error" };
    } finally {
      clearTimeout(timer);
      activeRead = null;
      if (!disposed && page.isConnected) render();
    }
  }

  refreshButton.addEventListener("click", () => void refresh());
  void refresh();
  return {
    refresh,
    setLanguage(language) {
      if (disposed) return;
      copy = language === "en" ? COPY.en : COPY.zh;
      render();
    },
    dispose() {
      disposed = true;
      if (!activeRead) return;
      clearTimeout(activeRead.timer);
      activeRead.controller.abort();
    },
  };
}

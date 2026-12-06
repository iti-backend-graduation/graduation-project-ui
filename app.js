const state = {
  token: sessionStorage.getItem("copilot-token"),
  user: null,
  myRequests: [],
  queue: [],
  approved: [],
  documents: [],
  executionResults: [],
  lastAnswer: null,
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const elements = {
  loginView: $("#login-view"),
  workspace: $("#workspace"),
  loginForm: $("#login-form"),
  loginError: $("#login-error"),
  logout: $("#logout-button"),
  mobileLogout: $("#mobile-logout-button"),
  userChip: $("#user-chip"),
  topLogin: $("#top-login-button"),
  apiState: $("#api-state-label"),
  notice: $("#global-notice"),
  toast: $("#toast"),
  question: $("#question"),
  answerCard: $("#answer-card"),
  requests: $("#my-requests"),
  queue: $("#approval-queue"),
  documents: $("#document-list"),
  usage: $("#usage-table"),
};

function setText(element, value) {
  element.textContent = value == null || value === "" ? "—" : String(value);
}

function escapeText(value) {
  return String(value ?? "");
}

function formatDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

function showToast(message, isError = false) {
  elements.toast.textContent = message;
  elements.toast.classList.toggle("error", isError);
  elements.toast.classList.remove("hidden");
  window.clearTimeout(showToast.timeout);
  showToast.timeout = window.setTimeout(() => elements.toast.classList.add("hidden"), 4500);
}

function showNotice(message) {
  elements.notice.textContent = message;
  elements.notice.classList.remove("hidden");
}

function clearNotice() {
  elements.notice.textContent = "";
  elements.notice.classList.add("hidden");
}

function errorMessage(payload, status) {
  if (typeof payload === "string" && payload.trim()) return payload;
  if (payload && typeof payload === "object") {
    return payload.message || payload.detail || payload.error || payload.title || `Request failed (${status}).`;
  }
  return `Request failed (${status}).`;
}

async function api(path, options = {}) {
  const headers = new Headers(options.headers ?? {});
  if (state.token) headers.set("Authorization", `Bearer ${state.token}`);
  if (options.body instanceof FormData) {
    // Let the browser add the multipart boundary.
  } else if (options.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  let response;
  try {
    response = await fetch(path, { ...options, headers });
  } catch {
    setApiStatus(false);
    throw new Error("Cannot reach the local API proxy. Check the UI server and backend.");
  }

  const raw = await response.text();
  let payload = null;
  if (raw) {
    try { payload = JSON.parse(raw); } catch { payload = raw; }
  }
  if (response.status === 401 && state.token) {
    clearSession();
    showNotice("Your session expired. Sign in again to continue.");
  }
  if (!response.ok) throw new Error(errorMessage(payload, response.status));
  return payload;
}

function setApiStatus(online) {
  const dot = $(".state-dot");
  dot.classList.toggle("online", online);
  dot.classList.toggle("offline", !online);
  setText(elements.apiState, online ? "API connected" : "API unavailable");
  setText($("#health-api"), online ? "Connected" : "Unavailable");
}

async function probeHealth(path) {
  const response = await fetch(path);
  const body = await response.text();
  let payload = null;
  if (body) {
    try { payload = JSON.parse(body); } catch { payload = body; }
  }
  if (!response.ok && response.status !== 503) throw new Error(errorMessage(payload, response.status));
  return payload;
}

async function checkHealth() {
  const [apiResult, readinessResult] = await Promise.allSettled([
    probeHealth("/actuator/health"),
    probeHealth("/actuator/health/readiness"),
  ]);
  const apiOnline = apiResult.status === "fulfilled";
  setApiStatus(apiOnline);

  const readiness = $("#health-readiness");
  const title = $("#health-title");
  const detail = $("#health-detail");
  if (!apiOnline) {
    setText(readiness, "Unavailable");
    readiness.classList.add("health-down");
    setText(title, "Backend not responding");
    setText(detail, "Start the backend and refresh this status.");
  } else if (readinessResult.status === "fulfilled") {
    const ready = readinessResult.value?.status === "UP";
    setText(readiness, ready ? "Ready" : "Needs attention");
    readiness.classList.toggle("health-down", !ready);
    setText(title, ready ? "All systems ready" : "Services need attention");
    setText(detail, ready
      ? "Database, language model, and vector store checks passed (aggregate status; component details are hidden by the API)."
      : "One or more database, language model, or vector store checks failed (aggregate status).");
  } else {
    setText(readiness, "Unavailable");
    readiness.classList.add("health-down");
    setText(title, "Readiness unavailable");
    setText(detail, "The backend API responds, but the readiness check could not be read.");
  }
}

function setLoggedInView() {
  const loggedIn = Boolean(state.token && state.user);
  $(".app-shell").classList.toggle("is-authenticated", loggedIn);
  elements.loginView.classList.toggle("hidden", loggedIn);
  elements.workspace.classList.toggle("hidden", !loggedIn);
  $(".nav-caption").classList.toggle("hidden", !loggedIn);
  $(".navigation").classList.toggle("hidden", !loggedIn);
  elements.logout.classList.toggle("hidden", !loggedIn);
  elements.mobileLogout.classList.toggle("hidden", !loggedIn);
  elements.topLogin.classList.toggle("hidden", loggedIn);
  elements.userChip.classList.toggle("hidden", !loggedIn);
  $$(".supervisor-only").forEach((item) => item.classList.toggle("hidden", state.user?.role !== "SUPERVISOR"));

  if (loggedIn) {
    setText($("#user-name"), state.user.username);
    setText($("#user-role"), state.user.role === "SUPERVISOR" ? "Supervisor" : "Branch employee");
    setText($("#user-initial"), state.user.username.slice(0, 1).toUpperCase());
    setText($("#health-session"), state.user.role);
  } else {
    setText($("#health-session"), "Signed out");
  }
}

function clearSession() {
  state.token = null;
  state.user = null;
  state.approved = [];
  state.executionResults = [];
  sessionStorage.removeItem("copilot-token");
  sessionStorage.removeItem("copilot-approved-ids");
  setLoggedInView();
  renderApproved();
  renderExecutionResults();
}

async function refreshSession() {
  if (!state.token) {
    setLoggedInView();
    return;
  }
  try {
    state.user = await api("/api/auth/me");
    setLoggedInView();
    await loadRequests();
    if (state.user.role === "SUPERVISOR") {
      await Promise.all([loadQueue(), loadDocuments(), loadUsage(), loadApproved()]);
    }
    await checkHealth();
  } catch {
    clearSession();
    setLoggedInView();
  }
}

async function login(username, password) {
  const result = await api("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ username, password }),
  });
  if (!result?.accessToken) throw new Error("Login succeeded without an access token.");
  state.token = result.accessToken;
  sessionStorage.setItem("copilot-token", state.token);
  state.user = await api("/api/auth/me");
  clearNotice();
  setLoggedInView();
  activateView("copilot");
  await loadRequests();
  if (state.user.role === "SUPERVISOR") await Promise.all([loadQueue(), loadDocuments(), loadUsage(), loadApproved()]);
  await checkHealth();
  showToast(`Signed in as ${state.user.role.toLowerCase()}.`);
}

function activateView(name) {
  if (!state.user && name !== "copilot") {
    elements.loginView.scrollIntoView({ behavior: "smooth", block: "start" });
    $("#login-username").focus({ preventScroll: true });
    return;
  }
  $$(".page-view").forEach((view) => view.classList.toggle("active", view.id === `view-${name}`));
  $$(".nav-link[data-view]").forEach((link) => {
    const active = link.dataset.view === name;
    link.classList.toggle("active", active);
    if (active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  const title = ({ copilot: "Copilot", requests: "My requests", approvals: "Approvals", documents: "Knowledge base", usage: "AI usage" })[name] ?? "Copilot";
  setText($("#current-breadcrumb"), title);
  if (name === "requests") loadRequests();
  if (name === "approvals" && state.user?.role === "SUPERVISOR") loadQueue();
  if (name === "documents" && state.user?.role === "SUPERVISOR") loadDocuments();
  if (name === "usage" && state.user?.role === "SUPERVISOR") loadUsage();
}

function statusBadge(status) {
  const badge = document.createElement("span");
  badge.className = "status-badge";
  badge.dataset.status = status ?? "";
  badge.textContent = String(status ?? "UNKNOWN").replaceAll("_", " ");
  return badge;
}

function actionButton(label, action, id, className = "") {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `mini-button ${className}`.trim();
  button.textContent = label;
  button.dataset.action = action;
  button.dataset.id = id;
  return button;
}

async function loadRequests() {
  if (!state.user) return;
  try {
    state.myRequests = await api("/api/requests/mine");
    renderRequests();
  } catch (error) {
    elements.requests.innerHTML = "";
    const message = document.createElement("div");
    message.className = "empty-state";
    message.textContent = error.message;
    elements.requests.append(message);
  }
}

function renderRequests() {
  elements.requests.replaceChildren();
  setText($("#request-count"), state.myRequests.length);
  if (!state.myRequests.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = "No requests yet. Create your first draft.";
    elements.requests.append(empty);
    return;
  }

  for (const request of state.myRequests) {
    const item = document.createElement("article");
    item.className = "request-item";
    const top = document.createElement("div");
    top.className = "request-item-top";
    const title = document.createElement("div");
    const heading = document.createElement("h3");
    heading.textContent = `${request.category?.replaceAll("_", " ") ?? "Request"} · ${request.id?.slice(0, 8) ?? ""}`;
    const meta = document.createElement("div");
    meta.className = "item-meta";
    meta.textContent = `Updated ${formatDate(request.updatedAt)}`;
    title.append(heading, meta);
    top.append(title, statusBadge(request.status));
    const description = document.createElement("p");
    description.className = "request-item-description";
    description.textContent = request.description ?? "No description";
    const actions = document.createElement("div");
    actions.className = "request-item-actions";
    actions.append(actionButton("Details", "details", request.id));
    if (request.status === "DRAFT") {
      actions.append(actionButton("Edit draft", "edit", request.id));
      actions.append(actionButton("Submit for review", "submit", request.id, "primary-mini"));
      actions.append(actionButton("Submit with Copilot tool", "submit-tool", request.id));
    }
    item.append(top, description, actions);
    elements.requests.append(item);
  }
}

function fillRequestForm(request = null, { focus = false } = {}) {
  const form = elementsByName($("#request-form"));
  form.id.value = request?.id ?? "";
  form.category.value = request?.category ?? "CARD_SERVICE";
  form.customerReference.value = request?.customerReference ?? "";
  form.cardLastFour.value = request?.cardLastFour ?? "";
  form.description.value = request?.description ?? "";
  setText($("#request-form-title"), request ? "Edit your draft" : "Create a request");
  setText($("#save-request-button"), request ? "Update draft →" : "Save draft →");
  $("#cancel-edit-button").classList.toggle("hidden", !request);
  $("#request-form-error").textContent = "";
  activateView("requests");
  if (focus) {
    $("#request-form-card").scrollIntoView({ behavior: "smooth", block: "start" });
    form.category.focus({ preventScroll: true });
  }
}

function elementsByName(form) {
  return Object.fromEntries([...form.elements].filter((element) => element.name).map((element) => [element.name, element]));
}

function requestPayload(form) {
  const values = elementsByName(form);
  const payload = {
    category: values.category.value,
    customerReference: values.customerReference.value.trim() || null,
    cardLastFour: values.cardLastFour.value.trim() || null,
    description: values.description.value.trim(),
  };
  if (payload.category !== "CARD_SERVICE") payload.cardLastFour = null;
  return payload;
}

async function saveRequest(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const fields = elementsByName(form);
  const id = fields.id.value;
  const button = $("#save-request-button");
  try {
    button.disabled = true;
    const method = id ? "PUT" : "POST";
    const path = id ? `/api/requests/${encodeURIComponent(id)}` : "/api/requests";
    await api(path, { method, body: JSON.stringify(requestPayload(form)) });
    fillRequestForm();
    await loadRequests();
    showToast(id ? "Draft updated." : "Request draft created.");
  } catch (error) {
    $("#request-form-error").textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function submitRequest(id, useTool = false) {
  const confirmed = await confirmAction({
    title: "Submit request for review?",
    message: useTool
      ? "Submit this complete draft with the Copilot tool? It can only send the request for supervisor review."
      : "Submit this complete draft for supervisor review? It cannot be approved or executed by an employee.",
    confirmLabel: "Submit request",
  });
  if (!confirmed) return;
  try {
    if (useTool) {
      await api("/api/copilot/tools/submit-request", {
        method: "POST",
        body: JSON.stringify({ requestId: id }),
      });
    } else {
      await api(`/api/requests/${encodeURIComponent(id)}/submit`, { method: "POST" });
    }
    await loadRequests();
    showToast(useTool ? "Request submitted using the explicit Copilot tool." : "Request submitted for supervisor review.");
  } catch (error) {
    showToast(error.message, true);
  }
}

let dialogOpener = null;

function openDialog(dialog) {
  dialogOpener = document.activeElement;
  dialog.classList.remove("hidden");
  dialog.querySelector("button:not(:disabled), input:not([type=hidden]):not(:disabled), textarea:not(:disabled), select:not(:disabled)")?.focus();
}

function closeDialog(dialog) {
  if (!dialog || dialog.classList.contains("hidden")) return;
  dialog.classList.add("hidden");
  if (dialogOpener?.isConnected) dialogOpener.focus();
  dialogOpener = null;
}

let confirmationResolver = null;

function confirmAction({ title, message, confirmLabel = "Confirm", danger = false }) {
  const dialog = $("#confirm-dialog");
  const confirmButton = $("#confirm-action-button");
  setText($("#confirm-title"), title);
  setText($("#confirm-message"), message);
  setText(confirmButton, confirmLabel);
  confirmButton.className = `button ${danger ? "button-danger" : "button-primary"}`;

  return new Promise((resolve) => {
    confirmationResolver = resolve;
    openDialog(dialog);
  });
}

function finishConfirmation(confirmed) {
  if (!confirmationResolver) return;
  $("#confirm-dialog").classList.add("hidden");
  if (dialogOpener?.isConnected) dialogOpener.focus();
  dialogOpener = null;
  const resolve = confirmationResolver;
  confirmationResolver = null;
  resolve(confirmed);
}

async function showRequestDetails(id) {
  try {
    const details = await api(`/api/requests/${encodeURIComponent(id)}`);
    renderRequestDetails(details);
    openDialog($("#detail-dialog"));
  } catch (error) {
    showToast(error.message, true);
  }
}

function renderRequestDetails(details) {
  const request = details.request ?? details;
  setText($("#detail-title"), `Request ${request.id?.slice(0, 8) ?? ""}`);
  const content = $("#detail-content");
  content.replaceChildren();
  const fields = [
    ["Status", request.status],
    ["Category", request.category?.replaceAll("_", " ")],
    ["Customer reference", request.customerReference],
    ["Card last four", request.cardLastFour],
    ["Created", formatDate(request.createdAt)],
    ["Description", request.description],
    ["Rejection reason", request.rejectionReason],
  ];
  const grid = document.createElement("div");
  grid.className = "detail-grid";
  for (const [label, value] of fields) {
    const field = document.createElement("div");
    field.className = "detail-field";
    const name = document.createElement("span");
    name.textContent = label;
    const text = document.createElement("strong");
    text.textContent = escapeText(value) || "—";
    field.append(name, text);
    grid.append(field);
  }
  content.append(grid);

  const historyTitle = document.createElement("h3");
  historyTitle.textContent = "Change history";
  historyTitle.style.cssText = "margin:0;color:#6b786f;font:700 10px 'Manrope',sans-serif;";
  content.append(historyTitle);
  const history = document.createElement("div");
  history.className = "history-list";
  for (const entry of details.history ?? []) {
    const row = document.createElement("div");
    row.className = "history-entry";
    const field = document.createElement("span");
    field.className = "history-field";
    field.textContent = String(entry.field ?? "Update").replaceAll("_", " ");
    const description = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = `${entry.oldValue ?? "—"} → ${entry.newValue ?? "—"}`;
    const date = document.createElement("small");
    date.textContent = `${formatDate(entry.changedAt)} · actor ${entry.changedBy ?? "—"}`;
    description.append(title, date);
    row.append(field, description);
    history.append(row);
  }
  if (!history.childElementCount) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "No recorded changes.";
    history.append(empty);
  }
  content.append(history);
}

async function loadQueue() {
  if (state.user?.role !== "SUPERVISOR") return;
  try {
    state.queue = await api("/api/approvals/queue");
    renderQueue();
  } catch (error) {
    showToast(error.message, true);
  }
}

async function loadApproved() {
  const savedIds = JSON.parse(sessionStorage.getItem("copilot-approved-ids") ?? "[]");
  if (!Array.isArray(savedIds) || !savedIds.length) {
    state.approved = [];
    renderApproved();
    return;
  }
  const results = await Promise.all(savedIds.map(async (id) => {
    try {
      const details = await api(`/api/requests/${encodeURIComponent(id)}`);
      return details.request ?? details;
    } catch {
      return null;
    }
  }));
  state.approved = results.filter((request) => request?.status === "APPROVED");
  sessionStorage.setItem("copilot-approved-ids", JSON.stringify(state.approved.map((request) => request.id)));
  renderApproved();
}

function renderApproved() {
  const container = $("#approved-requests");
  container.replaceChildren();
  if (!state.approved.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = "Approved requests from this session appear here.";
    container.append(empty);
    return;
  }
  for (const request of state.approved) {
    const item = document.createElement("article");
    item.className = "request-item";
    const top = document.createElement("div");
    top.className = "request-item-top";
    const title = document.createElement("h3");
    title.textContent = `${request.category?.replaceAll("_", " ") ?? "Request"} · ${request.id?.slice(0, 8) ?? ""}`;
    top.append(title, statusBadge(request.status));
    const description = document.createElement("p");
    description.className = "request-item-description";
    description.textContent = request.description ?? "";
    const actions = document.createElement("div");
    actions.className = "request-item-actions";
    actions.append(actionButton("Details", "details", request.id));
    actions.append(actionButton("Execute simulated action", "execute", request.id, "primary-mini"));
    item.append(top, description, actions);
    container.append(item);
  }
}

function renderExecutionResults() {
  const container = $("#execution-results");
  container.replaceChildren();
  if (!state.executionResults.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = "Completed simulated actions appear here during this session.";
    container.append(empty);
    return;
  }
  for (const result of state.executionResults) {
    const item = document.createElement("article");
    item.className = "request-item";
    const top = document.createElement("div");
    top.className = "request-item-top";
    const title = document.createElement("h3");
    title.textContent = `Simulated action · ${String(result.requestId ?? "").slice(0, 8)}`;
    top.append(title, statusBadge(result.status ?? "EXECUTED"));
    const meta = document.createElement("div");
    meta.className = "item-meta";
    meta.textContent = `Executed ${formatDate(result.executedAt)} · supervisor ${result.executedBy ?? "—"}`;
    const message = document.createElement("p");
    message.className = "request-item-description";
    message.textContent = result.message ?? "Simulated action completed.";
    const actions = document.createElement("div");
    actions.className = "request-item-actions";
    actions.append(actionButton("Request details", "details", result.requestId));
    item.append(top, meta, message, actions);
    container.append(item);
  }
}

function renderQueue() {
  elements.queue.replaceChildren();
  setText($("#queue-total"), state.queue.length);
  setText($("#approval-count"), state.queue.length);
  if (!state.queue.length) {
    const empty = document.createElement("div");
    empty.className = "card empty-state";
    empty.textContent = "The approval queue is clear.";
    elements.queue.append(empty);
    return;
  }
  for (const request of state.queue) {
    const item = document.createElement("article");
    item.className = "approval-item";
    const top = document.createElement("div");
    top.className = "approval-item-top";
    const heading = document.createElement("h3");
    heading.textContent = `${request.category?.replaceAll("_", " ") ?? "Request"} · ${request.id?.slice(0, 8) ?? ""}`;
    top.append(heading, statusBadge(request.status));
    const meta = document.createElement("div");
    meta.className = "item-meta";
    meta.textContent = `Submitted ${formatDate(request.submittedAt)} · requester ${request.requesterId ?? "—"}`;
    const fields = document.createElement("div");
    fields.className = "approval-fields";
    for (const [label, value] of [
      ["Customer reference", request.customerReference],
      ["Card last four", request.cardLastFour],
      ["Category", request.category?.replaceAll("_", " ")],
    ]) {
      const field = document.createElement("div");
      const name = document.createElement("span");
      name.textContent = label;
      const content = document.createElement("strong");
      content.textContent = value || "—";
      field.append(name, content);
      fields.append(field);
    }
    const description = document.createElement("p");
    description.className = "approval-description";
    description.textContent = request.description ?? "";
    const actions = document.createElement("div");
    actions.className = "approval-actions";
    actions.append(actionButton("Details", "details", request.id));
    const ownRequest = request.requesterId === state.user?.id;
    for (const [label, action, className] of [
      ["Approve", "approve", "primary-mini"],
      ["Edit & approve", "edit-approve", ""],
      ["Reject", "reject", "danger-mini"],
    ]) {
      const button = actionButton(label, action, request.id, className);
      button.disabled = ownRequest;
      actions.append(button);
    }
    if (ownRequest) {
      const note = document.createElement("p");
      note.className = "approval-own-request-note";
      note.textContent = "You submitted this request. Another supervisor must review it.";
      item.append(top, meta, fields, description, note, actions);
    } else {
      item.append(top, meta, fields, description, actions);
    }
    elements.queue.append(item);
  }
}

async function decide(id, decision, payload = undefined) {
  const labels = { approve: "Approve this request?", execute: "Run the simulated action?", reject: "Reject this request?" };
  if (labels[decision] && !(await confirmAction({
    title: labels[decision],
    message: "This action will be recorded in the request history.",
    confirmLabel: decision === "execute" ? "Run action" : decision === "approve" ? "Approve request" : "Reject request",
    danger: decision === "reject",
  }))) return;
  try {
    const result = await api(`/api/approvals/${encodeURIComponent(id)}/${decision}`, {
      method: "POST",
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
    });
    if (decision === "approve" && result?.request?.status === "APPROVED") {
      state.approved = [result.request, ...state.approved.filter((request) => request.id !== id)];
      sessionStorage.setItem("copilot-approved-ids", JSON.stringify(state.approved.map((request) => request.id)));
      renderApproved();
    }
    if (decision === "execute") {
      state.approved = state.approved.filter((request) => request.id !== id);
      sessionStorage.setItem("copilot-approved-ids", JSON.stringify(state.approved.map((request) => request.id)));
      state.executionResults.unshift(result);
      renderApproved();
      renderExecutionResults();
    }
    await Promise.all([loadQueue(), loadRequests()]);
    const executedMessage = result?.executedAt
      ? `${result.message ?? "Simulated action executed."} · ${formatDate(result.executedAt)}`
      : result?.message ?? "Simulated action executed.";
    showToast(decision === "execute" ? executedMessage : `Request ${decision}d.`);
  } catch (error) {
    showToast(error.message, true);
  }
}

function openEditApprove(request) {
  const form = elementsByName($("#edit-approve-form"));
  form.id.value = request.id;
  form.category.value = request.category ?? "CARD_SERVICE";
  form.customerReference.value = request.customerReference ?? "";
  form.cardLastFour.value = request.cardLastFour ?? "";
  form.description.value = request.description ?? "";
  $("#edit-error").textContent = "";
  openDialog($("#edit-dialog"));
}

async function submitEditApprove(event) {
  event.preventDefault();
  const values = elementsByName(event.currentTarget);
  const original = state.queue.find((request) => request.id === values.id.value);
  if (!original) return;
  const current = requestPayload(event.currentTarget);
  const body = {};
  for (const key of ["category", "customerReference", "cardLastFour", "description"]) {
    if (current[key] !== (original[key] ?? null)) body[key] = current[key];
  }
  if (!Object.keys(body).length) {
    $("#edit-error").textContent = "Change at least one field before approving.";
    return;
  }
  try {
    const result = await api(`/api/approvals/${encodeURIComponent(values.id.value)}/edit-and-approve`, {
      method: "POST",
      body: JSON.stringify(body),
    });
    if (result?.request?.status === "APPROVED") {
      state.approved = [result.request, ...state.approved.filter((request) => request.id !== values.id.value)];
      sessionStorage.setItem("copilot-approved-ids", JSON.stringify(state.approved.map((request) => request.id)));
      renderApproved();
    }
    closeDialog($("#edit-dialog"));
    await Promise.all([loadQueue(), loadRequests()]);
    showToast("Changes saved and request approved.");
  } catch (error) {
    $("#edit-error").textContent = error.message;
  }
}

function openReject(id) {
  const form = elementsByName($("#reject-form"));
  form.id.value = id;
  form.reason.value = "";
  $("#reject-error").textContent = "";
  openDialog($("#action-dialog"));
}

async function rejectRequest(event) {
  event.preventDefault();
  const values = elementsByName(event.currentTarget);
  try {
    await api(`/api/approvals/${encodeURIComponent(values.id.value)}/reject`, {
      method: "POST",
      body: JSON.stringify({ reason: values.reason.value.trim() }),
    });
    closeDialog($("#action-dialog"));
    await Promise.all([loadQueue(), loadRequests()]);
    showToast("Request rejected with a recorded reason.");
  } catch (error) {
    $("#reject-error").textContent = error.message;
  }
}

async function loadDocuments() {
  if (state.user?.role !== "SUPERVISOR") return false;
  try {
    const documents = await api("/api/admin/documents");
    state.documents = Array.isArray(documents) ? documents : [];
    $("#document-error").textContent = "";
    renderDocuments();
    return true;
  } catch (error) {
    $("#document-error").textContent = `Unable to load the knowledge base: ${error.message}`;
    renderDocuments();
    return false;
  }
}

function renderDocuments() {
  elements.documents.replaceChildren();
  setText($("#document-total"), `${state.documents.length} indexed document${state.documents.length === 1 ? "" : "s"}`);
  if (!state.documents.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = "No documents have been ingested yet.";
    elements.documents.append(empty);
    return;
  }
  for (const documentInfo of state.documents) {
    const item = document.createElement("div");
    item.className = "document-item";
    const icon = document.createElement("span");
    icon.className = "file-icon";
    icon.textContent = (documentInfo.format ?? "FILE").slice(0, 4).toUpperCase();
    const main = document.createElement("div");
    main.className = "document-item-main";
    const title = document.createElement("h3");
    title.textContent = documentInfo.fileName ?? "Untitled document";
    const meta = document.createElement("div");
    meta.className = "item-meta";
    meta.textContent = `${documentInfo.chunkCount ?? 0} chunks · ${documentInfo.pageCount ?? "—"} pages · v${documentInfo.version ?? 1} · ${formatDate(documentInfo.ingestedAt)}`;
    main.append(title, meta);
    const actions = document.createElement("div");
    actions.className = "document-item-actions";
    actions.append(actionButton("Reindex", "reindex-document", documentInfo.id));
    actions.append(actionButton("Delete", "delete-document", documentInfo.id, "danger-mini"));
    item.append(icon, main, actions);
    elements.documents.append(item);
  }
}

async function manageDocument(action, id, button) {
  const documentInfo = state.documents.find((item) => item.id === id);
  const label = action === "reindex-document" ? "Reindex" : "Delete";
  const fileName = documentInfo?.fileName ?? "this document";
  const confirmed = await confirmAction({
    title: action === "reindex-document" ? "Reindex document?" : "Delete document?",
    message: action === "reindex-document"
      ? `Reindex ${fileName}? Its embeddings will be recomputed.`
      : `Delete ${fileName} and its indexed chunks? This cannot be undone.`,
    confirmLabel: action === "reindex-document" ? "Reindex" : "Delete document",
    danger: action === "delete-document",
  });
  if (!confirmed) return;

  button.disabled = true;
  $("#document-error").textContent = "";
  try {
    const path = `/api/admin/documents/${encodeURIComponent(id)}`;
    if (action === "reindex-document") {
      await api(`${path}/reindex`, { method: "POST" });
    } else {
      await api(path, { method: "DELETE" });
    }
    const refreshed = await loadDocuments();
    if (refreshed) showToast(action === "reindex-document" ? `${fileName} reindexed.` : `${fileName} deleted.`);
  } catch (error) {
    const message = `Unable to ${label.toLowerCase()} ${fileName}: ${error.message}`;
    $("#document-error").textContent = message;
    showToast(message, true);
  } finally {
    button.disabled = false;
  }
}

async function uploadDocument(event) {
  event.preventDefault();
  const file = $("#document-file").files[0];
  if (!file) return;
  const button = $("#upload-button");
  const data = new FormData();
  data.append("file", file);
  button.disabled = true;
  $("#upload-error").textContent = "";
  try {
    const result = await api("/api/admin/documents", { method: "POST", body: data });
    $("#document-file").value = "";
    updateUploadSelection();
    const refreshed = await loadDocuments();
    if (result?.status === "ALREADY_INGESTED") {
      showToast(`${file.name} was already indexed; no duplicate was created.`);
    } else {
      showToast(`Ingested ${file.name}: ${result?.chunkCount ?? 0} chunks.`, false);
    }
    if (!refreshed) showToast("Upload succeeded, but the document list could not be refreshed.", true);
  } catch (error) {
    $("#upload-error").textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

function updateUploadSelection() {
  const file = $("#document-file").files[0];
  $("#upload-file-name").textContent = file?.name ?? "Choose a file to upload";
  $("#upload-file-hint").textContent = file
    ? `${(file.size / (1024 * 1024)).toFixed(2)} MB · click to change`
    : "PDF or Markdown · max 10 MB";
  $("#upload-form").classList.toggle("has-file", Boolean(file));
}

async function loadUsage(correlationId = $("#usage-correlation").value.trim()) {
  if (state.user?.role !== "SUPERVISOR") return;
  try {
    const query = correlationId ? `?${new URLSearchParams({ correlationId })}` : "";
    const rows = await api(`/api/admin/ai-usage${query}`);
    elements.usage.replaceChildren();
    setText($("#usage-total"), `${rows.length} call${rows.length === 1 ? "" : "s"}${correlationId ? " for this run" : ""}`);
    if (!rows.length) {
      const cell = document.createElement("td");
      cell.colSpan = 6;
      cell.className = "empty-state";
      cell.textContent = "No AI model calls recorded yet.";
      const row = document.createElement("tr");
      row.append(cell);
      elements.usage.append(row);
      return;
    }
    for (const usage of rows) {
      const row = document.createElement("tr");
      for (const value of [
        `${usage.step ?? "—"} · ${usage.model ?? "—"}`,
        usage.promptTokens,
        usage.completionTokens,
        usage.estimatedCost == null ? "—" : `$${Number(usage.estimatedCost).toFixed(6)}`,
        usage.correlationId ?? "—",
        formatDate(usage.createdAt),
      ]) {
        const cell = document.createElement("td");
        cell.textContent = escapeText(value);
        row.append(cell);
      }
      elements.usage.append(row);
    }
  } catch (error) {
    elements.usage.replaceChildren();
    const cell = document.createElement("td");
    cell.colSpan = 6;
    cell.className = "empty-state";
    cell.textContent = error.message;
    const row = document.createElement("tr");
    row.append(cell);
    elements.usage.append(row);
  }
}

function renderAnswer(result, correlationId) {
  state.lastAnswer = result;
  elements.answerCard.classList.remove("hidden");
  const status = $("#answer-status");
  status.className = "status-pill";
  status.textContent = result.refused ? "NO EVIDENCE" : result.clarificationQuestion ? "CLARIFICATION" : "GROUNDED ANSWER";
  if (result.refused) status.classList.add("refused");
  if (result.clarificationQuestion) status.classList.add("clarification");
  setText($("#answer-correlation"), correlationId ? `RUN ${correlationId}` : "");
  setText($("#answer-text"), result.answer);
  const citationSection = $("#citations-section");
  const citations = result.citations ?? [];
  citationSection.classList.toggle("hidden", citations.length === 0);
  const citationList = $("#citations-list");
  citationList.replaceChildren();
  for (const citation of citations) {
    const card = document.createElement("article");
    card.className = "citation";
    const location = citation.page != null ? `Page ${citation.page}` : citation.section ? `Section ${citation.section}` : null;
    const title = document.createElement("strong");
    title.textContent = [citation.documentName, location].filter(Boolean).join(" · ") || "Source";
    card.append(title);
    if (citation.chunkId) {
      const chunk = document.createElement("code");
      chunk.className = "citation-chunk-id";
      chunk.textContent = `Chunk ID: ${citation.chunkId}`;
      card.append(chunk);
    }
    const excerptText = citation.excerpt ?? citation.text ?? citation.content;
    if (excerptText) {
      const excerpt = document.createElement("p");
      excerpt.textContent = excerptText;
      card.append(excerpt);
    }
    citationList.append(card);
  }
  const draftSection = $("#draft-section");
  draftSection.classList.toggle("hidden", !result.requestDraft);
  if (result.requestDraft) $("#draft-content").textContent = JSON.stringify(result.requestDraft, null, 2);
  elements.answerCard.scrollIntoView({ behavior: "smooth", block: "center" });
}

async function askCopilot(event) {
  event.preventDefault();
  const question = elements.question.value.trim();
  if (!question) return;
  const button = $("#ask-button");
  button.disabled = true;
  button.textContent = "Thinking…";
  try {
    const correlationId = crypto.randomUUID();
    const result = await api("/api/copilot/ask", {
      method: "POST",
      headers: { "X-Correlation-Id": correlationId },
      body: JSON.stringify({ question }),
    });
    renderAnswer(result, correlationId);
  } catch (error) {
    showToast(error.message, true);
  } finally {
    button.disabled = false;
    button.innerHTML = `Ask Copilot <svg class="ui-icon button-icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24"><path d="m9 5 7 7-7 7"/></svg>`;
  }
}

async function useCopilotDraft() {
  const draft = state.lastAnswer?.requestDraft;
  if (!draft) return;
  const form = elementsByName($("#request-form"));
  form.category.value = draft.category ?? "CARD_SERVICE";
  form.customerReference.value = draft.customerReference ?? "";
  form.cardLastFour.value = draft.cardLastFour ?? "";
  form.description.value = draft.description ?? "";
  form.id.value = "";
  setText($("#request-form-title"), "Create a request from copilot draft");
  setText($("#save-request-button"), "Save draft →");
  $("#cancel-edit-button").classList.add("hidden");
  $("#request-form-error").textContent = "";
  activateView("requests");
  $("#request-form").scrollIntoView({ behavior: "smooth", block: "start" });
}

const passwordInput = $("#login-password");
$("#password-toggle").addEventListener("click", (event) => {
  const button = event.currentTarget;
  const showPassword = passwordInput.type === "password";
  passwordInput.type = showPassword ? "text" : "password";
  button.setAttribute("aria-pressed", String(showPassword));
  button.setAttribute("aria-label", showPassword ? "Hide password" : "Show password");
});

elements.loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const values = elementsByName(event.currentTarget);
  const button = event.currentTarget.querySelector("button[type=submit]");
  elements.loginError.textContent = "";
  button.disabled = true;
  try {
    await login(values.username.value.trim(), values.password.value);
  } catch (error) {
    elements.loginError.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

function signOut() {
  clearSession();
  clearNotice();
  activateView("copilot");
}
elements.logout.addEventListener("click", signOut);
elements.mobileLogout.addEventListener("click", signOut);
elements.topLogin.addEventListener("click", () => {
  elements.loginView.scrollIntoView({ behavior: "smooth", block: "start" });
  $("#login-username").focus({ preventScroll: true });
});
$$(".nav-link[data-view]").forEach((link) => link.addEventListener("click", () => activateView(link.dataset.view)));
$$("[data-question]").forEach((button) => button.addEventListener("click", () => {
  elements.question.value = button.dataset.question;
  elements.question.focus();
}));
$("#ask-form").addEventListener("submit", askCopilot);
$("#request-form").addEventListener("submit", saveRequest);
$("#new-request-button").addEventListener("click", () => fillRequestForm(null, { focus: true }));
$("#cancel-edit-button").addEventListener("click", () => fillRequestForm());
$("#refresh-requests").addEventListener("click", loadRequests);
$("#refresh-approvals").addEventListener("click", loadQueue);
$("#refresh-documents").addEventListener("click", loadDocuments);
$("#refresh-usage").addEventListener("click", () => loadUsage());
$("#usage-filter-form").addEventListener("submit", (event) => {
  event.preventDefault();
  loadUsage();
});
$("#refresh-health").addEventListener("click", checkHealth);
$("#upload-form").addEventListener("submit", uploadDocument);
$("#document-file").addEventListener("change", updateUploadSelection);
$("#edit-approve-form").addEventListener("submit", submitEditApprove);
$("#reject-form").addEventListener("submit", rejectRequest);
$("#use-draft-button").addEventListener("click", useCopilotDraft);
$("#close-detail").addEventListener("click", () => closeDialog($("#detail-dialog")));
$("#close-edit").addEventListener("click", () => closeDialog($("#edit-dialog")));
$("#close-action").addEventListener("click", () => closeDialog($("#action-dialog")));
$$(".dialog-backdrop").forEach((dialog) => dialog.addEventListener("click", (event) => {
  if (event.target !== dialog) return;
  if (dialog.id === "confirm-dialog") finishConfirmation(false);
  else closeDialog(dialog);
}));
document.addEventListener("keydown", (event) => {
  const dialog = $$(".dialog-backdrop").find((item) => !item.classList.contains("hidden"));
  if (!dialog) return;
  if (event.key === "Escape") {
    event.preventDefault();
    if (dialog.id === "confirm-dialog") finishConfirmation(false);
    else closeDialog(dialog);
    return;
  }
  if (event.key !== "Tab") return;
  const focusable = [...dialog.querySelectorAll("button:not(:disabled), input:not([type=hidden]):not(:disabled), textarea:not(:disabled), select:not(:disabled), [href], [tabindex]:not([tabindex='-1'])")];
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable.at(-1);
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
});
$("#confirm-cancel-button").addEventListener("click", () => finishConfirmation(false));
$("#confirm-action-button").addEventListener("click", () => finishConfirmation(true));

elements.documents.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  if (["reindex-document", "delete-document"].includes(button.dataset.action)) {
    await manageDocument(button.dataset.action, button.dataset.id, button);
  }
});

elements.requests.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const request = state.myRequests.find((item) => item.id === button.dataset.id);
  if (button.dataset.action === "details") await showRequestDetails(button.dataset.id);
  if (button.dataset.action === "edit" && request) fillRequestForm(request);
  if (button.dataset.action === "submit") await submitRequest(button.dataset.id);
  if (button.dataset.action === "submit-tool") await submitRequest(button.dataset.id, true);
});

elements.queue.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const request = state.queue.find((item) => item.id === button.dataset.id);
  if (button.dataset.action === "details") await showRequestDetails(button.dataset.id);
  if (button.dataset.action === "approve") await decide(button.dataset.id, "approve");
  if (button.dataset.action === "edit-approve" && request) openEditApprove(request);
  if (button.dataset.action === "reject") openReject(button.dataset.id);
});

$("#execution-results").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-action]");
  if (button?.dataset.action === "details") await showRequestDetails(button.dataset.id);
});

$("#approved-requests").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  if (button.dataset.action === "details") await showRequestDetails(button.dataset.id);
  if (button.dataset.action === "execute") await decide(button.dataset.id, "execute");
});

$("#today-date").textContent = new Date().toLocaleDateString([], { weekday: "short", month: "short", day: "numeric", year: "numeric" });
checkHealth();
refreshSession();

const state = {
  token: sessionStorage.getItem("copilot-token"),
  user: null,
  myRequests: [],
  queue: [],
  approved: [],
  documents: [],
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
  setText($("#health-title"), online ? "All systems ready" : "Backend not responding");
  setText($("#health-detail"), online ? "The local API is responding." : "Start the backend and refresh this status.");
}

async function checkHealth() {
  try {
    const health = await api("/actuator/health");
    setApiStatus(health?.status === "UP");
  } catch {
    setApiStatus(false);
  }
}

function setLoggedInView() {
  const loggedIn = Boolean(state.token && state.user);
  elements.loginView.classList.toggle("hidden", loggedIn);
  elements.workspace.classList.toggle("hidden", !loggedIn);
  elements.logout.classList.toggle("hidden", !loggedIn);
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
  sessionStorage.removeItem("copilot-token");
  setLoggedInView();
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
  showToast(`Signed in as ${state.user.role.toLowerCase()}.`);
}

function activateView(name) {
  $$(".page-view").forEach((view) => view.classList.toggle("active", view.id === `view-${name}`));
  $$(".nav-link[data-view]").forEach((link) => link.classList.toggle("active", link.dataset.view === name));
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
    }
    item.append(top, description, actions);
    elements.requests.append(item);
  }
}

function fillRequestForm(request = null) {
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
  $("#request-form").scrollIntoView({ behavior: "smooth", block: "start" });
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

async function submitRequest(id) {
  if (!window.confirm("Submit this draft for supervisor review?")) return;
  try {
    await api(`/api/requests/${encodeURIComponent(id)}/submit`, { method: "POST" });
    await loadRequests();
    showToast("Request submitted for supervisor review.");
  } catch (error) {
    showToast(error.message, true);
  }
}

async function showRequestDetails(id) {
  try {
    const details = await api(`/api/requests/${encodeURIComponent(id)}`);
    renderRequestDetails(details);
    $("#detail-dialog").classList.remove("hidden");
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
    const mark = document.createElement("span");
    mark.className = "history-mark";
    const description = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = `${entry.field}: ${entry.oldValue ?? "—"} → ${entry.newValue ?? "—"}`;
    const date = document.createElement("small");
    date.textContent = `${formatDate(entry.changedAt)} · actor ${entry.changedBy ?? "—"}`;
    description.append(title, date);
    row.append(mark, description);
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
    actions.append(actionButton("Approve", "approve", request.id, "primary-mini"));
    actions.append(actionButton("Edit & approve", "edit-approve", request.id));
    actions.append(actionButton("Reject", "reject", request.id, "danger-mini"));
    item.append(top, meta, fields, description, actions);
    elements.queue.append(item);
  }
}

async function decide(id, decision, payload = undefined) {
  const labels = { approve: "Approve this request?", execute: "Run the simulated action?", reject: "Reject this request?" };
  if (labels[decision] && !window.confirm(labels[decision])) return;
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
      renderApproved();
    }
    await Promise.all([loadQueue(), loadRequests()]);
    showToast(decision === "execute" ? result?.message ?? "Simulated action executed." : `Request ${decision}d.`);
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
  $("#edit-dialog").classList.remove("hidden");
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
    $("#edit-dialog").classList.add("hidden");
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
  $("#action-dialog").classList.remove("hidden");
}

async function rejectRequest(event) {
  event.preventDefault();
  const values = elementsByName(event.currentTarget);
  try {
    await api(`/api/approvals/${encodeURIComponent(values.id.value)}/reject`, {
      method: "POST",
      body: JSON.stringify({ reason: values.reason.value.trim() }),
    });
    $("#action-dialog").classList.add("hidden");
    await Promise.all([loadQueue(), loadRequests()]);
    showToast("Request rejected with a recorded reason.");
  } catch (error) {
    $("#reject-error").textContent = error.message;
  }
}

async function loadDocuments() {
  if (state.user?.role !== "SUPERVISOR") return;
  try {
    state.documents = await api("/api/admin/documents");
    renderDocuments();
  } catch (error) {
    showToast(error.message, true);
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
    meta.textContent = `${documentInfo.chunkCount ?? 0} chunks · v${documentInfo.version ?? 1} · ${formatDate(documentInfo.ingestedAt)}`;
    main.append(title, meta);
    item.append(icon, main);
    elements.documents.append(item);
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
    await loadDocuments();
    showToast(result?.status === "INGESTED" ? "Document ingested into the knowledge base." : "Document uploaded.");
  } catch (error) {
    $("#upload-error").textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function loadUsage() {
  if (state.user?.role !== "SUPERVISOR") return;
  try {
    const rows = await api("/api/admin/ai-usage");
    elements.usage.replaceChildren();
    setText($("#usage-total"), `${rows.length} calls`);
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
    const title = document.createElement("strong");
    title.textContent = [citation.source, citation.documentName, citation.fileName, citation.document, citation.page || citation.section].filter(Boolean).join(" · ") || "Source";
    const excerpt = document.createElement("p");
    excerpt.textContent = citation.excerpt ?? citation.text ?? citation.content ?? "";
    card.append(title, excerpt);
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
    button.innerHTML = "Ask Copilot <span>→</span>";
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

elements.logout.addEventListener("click", () => {
  clearSession();
  clearNotice();
  activateView("copilot");
});
elements.topLogin.addEventListener("click", () => $("#login-form input[name=username]").focus());
$$(".nav-link[data-view]").forEach((link) => link.addEventListener("click", () => activateView(link.dataset.view)));
$$("[data-question]").forEach((button) => button.addEventListener("click", () => {
  elements.question.value = button.dataset.question;
  elements.question.focus();
}));
$("#ask-form").addEventListener("submit", askCopilot);
$("#request-form").addEventListener("submit", saveRequest);
$("#new-request-button").addEventListener("click", () => fillRequestForm());
$("#cancel-edit-button").addEventListener("click", () => fillRequestForm());
$("#refresh-requests").addEventListener("click", loadRequests);
$("#refresh-approvals").addEventListener("click", loadQueue);
$("#refresh-documents").addEventListener("click", loadDocuments);
$("#refresh-usage").addEventListener("click", loadUsage);
$("#refresh-health").addEventListener("click", checkHealth);
$("#upload-form").addEventListener("submit", uploadDocument);
$("#edit-approve-form").addEventListener("submit", submitEditApprove);
$("#reject-form").addEventListener("submit", rejectRequest);
$("#use-draft-button").addEventListener("click", useCopilotDraft);
$("#close-detail").addEventListener("click", () => $("#detail-dialog").classList.add("hidden"));
$("#close-edit").addEventListener("click", () => $("#edit-dialog").classList.add("hidden"));
$("#close-action").addEventListener("click", () => $("#action-dialog").classList.add("hidden"));
$$(".dialog-backdrop").forEach((dialog) => dialog.addEventListener("click", (event) => {
  if (event.target === dialog) dialog.classList.add("hidden");
}));

elements.requests.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const request = state.myRequests.find((item) => item.id === button.dataset.id);
  if (button.dataset.action === "details") await showRequestDetails(button.dataset.id);
  if (button.dataset.action === "edit" && request) fillRequestForm(request);
  if (button.dataset.action === "submit") await submitRequest(button.dataset.id);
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

$("#approved-requests").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  if (button.dataset.action === "details") await showRequestDetails(button.dataset.id);
  if (button.dataset.action === "execute") await decide(button.dataset.id, "execute");
});

$("#today-date").textContent = new Date().toLocaleDateString([], { weekday: "short", month: "short", day: "numeric", year: "numeric" });
checkHealth();
refreshSession();

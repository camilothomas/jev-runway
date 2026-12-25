const state = {
  status: null,
  csv: null,
  enrichedCsv: null,
};

const els = {
  modePill: document.querySelector("#mode-pill"),
  modelLine: document.querySelector("#model-line"),
  presets: document.querySelector("#presets"),
  form: document.querySelector("#predict-form"),
  stateInput: document.querySelector("#state-input"),
  forceDemo: document.querySelector("#force-demo"),
  predictBtn: document.querySelector("#predict-btn"),
  predictError: document.querySelector("#predict-error"),
  predictEmpty: document.querySelector("#predict-empty"),
  predictBody: document.querySelector("#predict-body"),
  csvTable: document.querySelector("#csv-table"),
  csvStatus: document.querySelector("#csv-status"),
  csvError: document.querySelector("#csv-error"),
  csvEnrichBtn: document.querySelector("#csv-enrich-btn"),
  csvDownloadBtn: document.querySelector("#csv-download-btn"),
  csvForceDemo: document.querySelector("#csv-force-demo"),
};

init().catch((error) => {
  showError(els.predictError, error.message);
});

async function init() {
  bindTabs();
  state.status = await getJson("/api/status");
  renderStatus(state.status);
  renderPresets(state.status.presets ?? []);
  if (state.status.presets?.[0]) {
    els.stateInput.value = state.status.presets[0].state;
  }
  els.form.addEventListener("submit", onPredict);
  els.csvEnrichBtn.addEventListener("click", onEnrichCsv);
  els.csvDownloadBtn.addEventListener("click", onDownloadCsv);
  await loadSampleCsv();
}

function bindTabs() {
  document.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((item) => {
        item.classList.toggle("active", item === tab);
        item.setAttribute("aria-selected", item === tab ? "true" : "false");
      });
      document.querySelector("#tab-predict").hidden = tab.dataset.tab !== "predict";
      document.querySelector("#tab-csv").hidden = tab.dataset.tab !== "csv";
    });
  });
}

function renderStatus(status) {
  els.modePill.textContent = status.label;
  els.modePill.className = `pill ${status.mode}`;
  els.modelLine.textContent = `Model: ${status.model}`;
  if (status.mode === "demo") {
    els.forceDemo.checked = true;
    els.csvForceDemo.checked = true;
  }
}

function renderPresets(presets) {
  els.presets.innerHTML = "";
  for (const preset of presets) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = preset.label;
    button.addEventListener("click", () => {
      els.stateInput.value = preset.state;
    });
    els.presets.append(button);
  }
}

async function onPredict(event) {
  event.preventDefault();
  hideError(els.predictError);
  els.predictBtn.disabled = true;
  try {
    const result = await postJson("/api/predict", {
      state: els.stateInput.value,
      demo: els.forceDemo.checked,
    });
    renderPrediction(result);
  } catch (error) {
    showError(els.predictError, error.message);
  } finally {
    els.predictBtn.disabled = false;
  }
}

function renderPrediction(result) {
  els.predictEmpty.hidden = true;
  els.predictBody.hidden = false;
  const modeEl = document.querySelector("#result-mode");
  modeEl.textContent = result.label;
  modeEl.className = `pill ${result.mode}`;
  document.querySelector("#result-transport").textContent = `via ${result.transport} · ${result.model}`;

  const category = result.answers.category;
  const escalation = result.answers.needs_escalation;
  const urgency = result.answers.urgency;

  document.querySelector("#choice-block").innerHTML = renderChoice(category);
  document.querySelector("#noul-block").innerHTML = renderNoul(escalation);
  document.querySelector("#score-block").innerHTML = renderScore(urgency);

  const confidences = [category?.confidence, escalation?.confidence, urgency?.confidence].filter(
    (value) => typeof value === "number",
  );
  const avg = confidences.reduce((sum, value) => sum + value, 0) / (confidences.length || 1);
  document.querySelector("#metric-confidence").textContent = pct(avg);
  document.querySelector("#metric-latency").textContent = `${result.latencyMs} ms`;
  document.querySelector("#metric-tokens").textContent =
    `${result.usage.input_tokens ?? "—"} in / ${result.usage.output_tokens ?? "—"} out`;
  document.querySelector("#metric-cost").textContent =
    result.usage.cost == null ? "—" : `$${Number(result.usage.cost).toFixed(8)}`;
  document.querySelector("#raw-json").textContent = JSON.stringify(result.raw, null, 2);
}

function renderChoice(answer) {
  if (!answer) return "";
  const rows = Object.entries(answer.probabilities ?? {})
    .sort((a, b) => b[1] - a[1])
    .map(
      ([label, value]) => `
        <div class="bar-row">
          <span>${escapeHtml(label)}</span>
          <div class="bar"><span style="width:${Math.round(value * 100)}%"></span></div>
          <span>${pct(value)}</span>
        </div>`,
    )
    .join("");
  return `<div class="answer-block"><h3>Category · ${escapeHtml(answer.choice)}</h3>${rows}<p class="muted">Confidence ${pct(answer.confidence)}</p></div>`;
}

function renderNoul(answer) {
  if (!answer) return "";
  const left = Math.round(answer.noul * 100);
  return `<div class="answer-block">
    <h3>Needs escalation · ${answer.noul >= 0.5 ? "yes" : "no"}</h3>
    <div class="gauge"><i style="left: calc(${left}% - 2px)"></i></div>
    <p class="muted">Yes probability ${pct(answer.noul)} · confidence ${pct(answer.confidence)}</p>
  </div>`;
}

function renderScore(answer) {
  if (!answer) return "";
  const rows = Object.entries(answer.legend ?? {})
    .map(([index, label]) => {
      const value = answer.probabilities?.[index] ?? 0;
      return `<div>
        <strong>${index}</strong>
        <span>${escapeHtml(label)}</span>
        <span>${pct(value)}</span>
      </div>`;
    })
    .join("");
  return `<div class="answer-block">
    <h3>Urgency · ${Number(answer.score).toFixed(2)}</h3>
    <div class="rubric">${rows}</div>
    <p class="muted">Confidence ${pct(answer.confidence)}</p>
  </div>`;
}

async function loadSampleCsv() {
  state.csv = await getJson("/api/csv/sample");
  renderCsvTable(state.csv.headers, state.csv.rows, []);
  els.csvStatus.textContent = `${state.csv.rows.length} sample rows loaded.`;
}

async function onEnrichCsv() {
  hideError(els.csvError);
  els.csvEnrichBtn.disabled = true;
  els.csvStatus.textContent = "Enriching rows…";
  try {
    const payload = await postJson("/api/csv/enrich", { demo: els.csvForceDemo.checked });
    state.enrichedCsv = payload.csv;
    renderCsvTable(payload.headers, payload.rows, payload.sourceHeaders);
    els.csvDownloadBtn.disabled = false;
    els.csvStatus.textContent = `${payload.rows.length} rows enriched in ${payload.label}.`;
  } catch (error) {
    showError(els.csvError, error.message);
    els.csvStatus.textContent = "Enrichment failed.";
  } finally {
    els.csvEnrichBtn.disabled = false;
  }
}

function renderCsvTable(headers, rows, sourceHeaders) {
  const thead = els.csvTable.querySelector("thead");
  const tbody = els.csvTable.querySelector("tbody");
  thead.innerHTML = `<tr>${headers.map((header) => `<th>${escapeHtml(header)}</th>`).join("")}</tr>`;
  tbody.innerHTML = rows
    .map((row) => {
      const cells = headers
        .map((header) => {
          const after = sourceHeaders.length > 0 && !sourceHeaders.includes(header);
          return `<td class="${after ? "after" : ""}">${escapeHtml(row[header] ?? "")}</td>`;
        })
        .join("");
      return `<tr>${cells}</tr>`;
    })
    .join("");
}

function onDownloadCsv() {
  if (!state.enrichedCsv) return;
  const blob = new Blob([state.enrichedCsv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "enriched_tickets.csv";
  link.click();
  URL.revokeObjectURL(url);
}

async function getJson(url) {
  const response = await fetch(url);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Request failed");
  return data;
}

async function postJson(url, body) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Request failed");
  return data;
}

function pct(value) {
  return `${Math.round(Number(value) * 100)}%`;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function showError(el, message) {
  el.hidden = false;
  el.textContent = message;
}

function hideError(el) {
  el.hidden = true;
  el.textContent = "";
}

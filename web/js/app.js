/**
 * app.js — LocalScribe ana kontrol akışı: tema, sekmeler, API çağrıları ve sonuç görünümü.
 */

import { decodeFileTo16kMono, encodeWav16k, MicRecorder } from "./audio.js";
import { drawMicWaveform, drawWaveform, drawSpectrogram } from "./visuals.js";
import { loadHistory, saveHistoryEntry, clearHistory } from "./history.js";

const LANG_NAMES = {
  tr: "Türkçe", en: "İngilizce", de: "Almanca", fr: "Fransızca",
  es: "İspanyolca", it: "İtalyanca", ru: "Rusça", ar: "Arapça",
  ja: "Japonca", ko: "Korece", zh: "Çince", pt: "Portekizce",
  nl: "Felemenkçe", az: "Azerbaycanca",
};

const state = {
  wavBlob: null,
  pcm16k: null,
  audioDuration: 0,
  audioFileName: "",
  audioUrl: null,
  liveTask: "transcribe",
  lastLiveResult: null,
  selectedCompareModels: new Set(),
  downloadPollTimer: null,
  recorder: new MicRecorder(),
  micAnimFrame: null,
  recTimerInterval: null,
  recStartTime: 0,
};

const $ = (id) => document.getElementById(id);

document.addEventListener("DOMContentLoaded", () => {
  initTheme();
  initTabs();
  initAudioControls();
  initLiveControls();
  initCompareControls();
  initLabControls();
  renderHistory();
  fetchStatus();
});

/* ---------------- GÖRÜNÜM MODU (NORMAL / OKUMA) ---------------- */

function initTheme() {
  const saved = localStorage.getItem("localscribe_mode") === "reading" ? "reading" : "normal";
  applyTheme(saved);
  $("themeToggleBtn").addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "reading" ? "normal" : "reading";
    applyTheme(next);
    localStorage.setItem("localscribe_mode", next);
    if (state.pcm16k) drawWaveform($("waveformCanvas"), state.pcm16k);
  });
}

function applyTheme(mode) {
  const isReading = mode === "reading";
  document.documentElement.dataset.theme = mode;
  $("themeToggleBtn").classList.toggle("active", isReading);
  $("themeToggleBtn").setAttribute("aria-pressed", String(isReading));
  $("themeToggleLabel").textContent = isReading ? "Normal Mod" : "Okuma Modu";
}

/* ---------------- SUNUCU & MODEL DURUMU ---------------- */

async function fetchStatus() {
  try {
    const data = await (await fetch("/api/status")).json();
    renderStatus(data);
  } catch {
    $("statusIndicator").className = "status-indicator warn";
    $("statusText").textContent = "Bağlantı yok";
  }
}

function renderStatus(data) {
  const installed = (data.models || []).filter((m) => m.installed);
  const indicator = $("statusIndicator");

  if (data.engine_ready && installed.length > 0) {
    indicator.className = "status-indicator ok";
    $("statusText").textContent = `Hazır · ${installed.length} model`;
  } else {
    indicator.className = "status-indicator warn";
    $("statusText").textContent = data.engine_ready ? "Model yok" : "Motor eksik";
  }

  $("runtimeMeta").textContent = `${data.go_version} · ${data.os_arch} · ${data.num_cpu} CPU`;

  const alertBox = $("setupAlert");
  if (!data.engine_ready) {
    alertBox.classList.remove("hidden");
    $("setupAlertMsg").textContent = data.engine_error || "whisper-cli.exe bulunamadı.";
  } else if (installed.length === 0) {
    alertBox.classList.remove("hidden");
    $("setupAlertMsg").textContent = "Yüklü model bulunamadı. Karşılaştırma sekmesinden veya kurulum betiğiyle indirin:";
  } else {
    alertBox.classList.add("hidden");
  }

  populateModelSelect($("liveModel"), data.models);
  populateModelSelect($("labModel"), data.models);

  if (state.selectedCompareModels.size === 0) {
    installed.slice(0, 3).forEach((m) => state.selectedCompareModels.add(m.id));
  }

  renderCompareModelCards(data.models);
  renderArchTable(data.models);

  if (data.download?.status === "downloading") {
    showDownloadProgress(data.download);
    startDownloadPolling();
  }
}

function populateModelSelect(selectEl, models) {
  const prev = selectEl.value;
  const installed = models.filter((m) => m.installed);
  selectEl.innerHTML = "";

  if (installed.length === 0) {
    selectEl.innerHTML = `<option value="">Model yok</option>`;
    return;
  }

  installed.forEach((m) => {
    const opt = document.createElement("option");
    opt.value = m.id;
    opt.textContent = `${m.id} (${m.params})`;
    selectEl.appendChild(opt);
  });

  if (prev && installed.some((m) => m.id === prev)) selectEl.value = prev;
  else if (installed.some((m) => m.id === "small")) selectEl.value = "small";
  else if (installed.some((m) => m.id === "base")) selectEl.value = "base";
}

function renderCompareModelCards(models) {
  const grid = $("compareModelCards");
  grid.innerHTML = "";

  models.forEach((m) => {
    const isChecked = state.selectedCompareModels.has(m.id);
    const tile = document.createElement("div");
    tile.className = "model-tile" + (m.installed && isChecked ? " selected" : "");

    tile.innerHTML = `
      <div class="model-tile-top">
        <label class="model-check">
          <input type="checkbox" data-model-id="${m.id}" ${m.installed ? "" : "disabled"} ${m.installed && isChecked ? "checked" : ""} />
          <span>${m.id}</span>
        </label>
        <span class="mono xs muted">${m.params}</span>
      </div>
      <div class="model-meta">${m.size_label} · ${m.relative_speed} · TR: ${m.turkish_quality}</div>
      ${
        m.installed
          ? `<span class="tag tag-ok">Yüklü</span>`
          : `<button class="btn btn-secondary btn-xs download-model-btn" data-download-id="${m.id}" type="button">İndir (${m.size_label})</button>`
      }
    `;
    grid.appendChild(tile);
  });

  grid.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
    cb.addEventListener("change", () => {
      const id = cb.dataset.modelId;
      if (cb.checked) state.selectedCompareModels.add(id);
      else state.selectedCompareModels.delete(id);
      cb.closest(".model-tile").classList.toggle("selected", cb.checked);
    });
  });

  grid.querySelectorAll(".download-model-btn").forEach((btn) => {
    btn.addEventListener("click", () => startModelDownload(btn.dataset.downloadId));
  });
}

function renderArchTable(models) {
  $("archModelTable").innerHTML = models
    .map(
      (m) => `
      <tr>
        <td><strong>${m.id}</strong></td>
        <td class="mono">${m.params}</td>
        <td class="mono">${m.size_label}</td>
        <td class="mono">${m.vram}</td>
        <td class="mono">${m.relative_speed}</td>
        <td>${m.turkish_quality}</td>
        <td><span class="tag ${m.installed ? "tag-ok" : ""}">${m.installed ? "Yüklü" : "Yok"}</span></td>
      </tr>`
    )
    .join("");
}

/* ---------------- MODEL İNDİRME ---------------- */

async function startModelDownload(modelId) {
  try {
    const res = await fetch("/api/models/download", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model_id: modelId }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "İndirme başlatılamadı");
    showDownloadProgress(data);
    startDownloadPolling();
  } catch (err) {
    alert(err.message);
  }
}

function showDownloadProgress(p) {
  $("downloadBanner").classList.remove("hidden");
  const doneMB = (p.downloaded_bytes / (1024 * 1024)).toFixed(1);
  const totalMB = p.total_bytes > 0 ? (p.total_bytes / (1024 * 1024)).toFixed(1) : "?";
  $("downloadBannerTitle").textContent = `ggml-${p.model_id}.bin (${doneMB} / ${totalMB} MB)`;
  $("downloadBannerPct").textContent = `${Math.round(p.percent || 0)}%`;
  $("downloadBannerBar").style.width = `${Math.min(100, p.percent || 0)}%`;
}

function startDownloadPolling() {
  if (state.downloadPollTimer) clearInterval(state.downloadPollTimer);
  state.downloadPollTimer = setInterval(async () => {
    try {
      const p = await (await fetch("/api/models/download/status")).json();
      if (p.status === "downloading") {
        showDownloadProgress(p);
        return;
      }
      clearInterval(state.downloadPollTimer);
      state.downloadPollTimer = null;
      if (p.status === "done") {
        $("downloadBanner").classList.add("hidden");
        fetchStatus();
      } else if (p.status === "error") {
        $("downloadBannerTitle").textContent = "Hata: " + p.error;
      }
    } catch {
      clearInterval(state.downloadPollTimer);
    }
  }, 600);
}

/* ---------------- SEKMELER ---------------- */

function initTabs() {
  document.querySelectorAll(".tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      $("tab-" + btn.dataset.tab).classList.add("active");

      if (btn.dataset.tab === "architecture" && state.pcm16k) {
        drawSpectrogram($("spectrogramCanvas"), state.pcm16k);
      }
    });
  });

  // Sonuç kartı içindeki Metin | Segmentler | SRT | VTT alt sekmeleri
  document.querySelectorAll("#resultSubtabs .subtab").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#resultSubtabs .subtab").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll("#liveResultContainer .subview").forEach((v) => v.classList.remove("active"));
      btn.classList.add("active");
      $("view-" + btn.dataset.view).classList.add("active");
    });
  });
}

/* ---------------- SES GİRİŞİ & MİKROFON ---------------- */

function initAudioControls() {
  const fileInput = $("audioFileInput");
  const dropZone = $("dropZone");

  document.querySelector(".audio-bar-prompt").addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", (e) => {
    if (e.target.files?.[0]) {
      handleAudioFile(e.target.files[0]);
      fileInput.value = "";
    }
  });

  dropZone.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropZone.classList.add("dragover");
  });
  dropZone.addEventListener("dragleave", () => dropZone.classList.remove("dragover"));
  dropZone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropZone.classList.remove("dragover");
    if (e.dataTransfer.files?.[0]) handleAudioFile(e.dataTransfer.files[0]);
  });

  $("recordBtn").addEventListener("click", startRecording);
  $("recordBtnLoaded").addEventListener("click", startRecording);
  $("stopRecordBtn").addEventListener("click", stopRecording);
  $("clearAudioBtn").addEventListener("click", clearAudio);
}

async function handleAudioFile(file) {
  try {
    const pcm16k = await decodeFileTo16kMono(file);
    setProcessedAudio(pcm16k, file.name);
  } catch (err) {
    alert("Ses dosyası okunamadı: " + err.message);
  }
}

async function startRecording() {
  if (state.recorder.isRecording) return;
  try {
    const analyser = await state.recorder.start();
    state.recStartTime = Date.now();

    $("dropPlaceholder").classList.add("hidden");
    $("audioLoadedView").classList.add("hidden");
    $("recordingLive").classList.remove("hidden");

    const tick = () => {
      const sec = Math.floor((Date.now() - state.recStartTime) / 1000);
      $("recTimer").textContent = `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
    };
    tick();
    state.recTimerInterval = setInterval(tick, 200);

    const loop = () => {
      if (!state.recorder.isRecording) return;
      drawMicWaveform($("micLevelCanvas"), analyser);
      state.micAnimFrame = requestAnimationFrame(loop);
    };
    loop();
  } catch (err) {
    alert("Mikrofon izni alınamadı: " + err.message);
  }
}

async function stopRecording() {
  clearInterval(state.recTimerInterval);
  cancelAnimationFrame(state.micAnimFrame);

  const pcm16k = await state.recorder.stop();
  $("recordingLive").classList.add("hidden");

  if (!pcm16k) {
    $("dropPlaceholder").classList.remove("hidden");
    return;
  }
  const stamp = new Date().toTimeString().slice(0, 8).replaceAll(":", "-");
  setProcessedAudio(pcm16k, `kayit-${stamp}.wav`);
}

function setProcessedAudio(pcm16k, fileName) {
  state.pcm16k = pcm16k;
  state.audioDuration = pcm16k.length / 16000;
  state.audioFileName = fileName;
  state.wavBlob = encodeWav16k(pcm16k);

  if (state.audioUrl) URL.revokeObjectURL(state.audioUrl);
  state.audioUrl = URL.createObjectURL(state.wavBlob);

  $("audioFileName").textContent = fileName;
  $("audioDurationBadge").textContent = `${state.audioDuration.toFixed(1)}s`;
  $("audioPlayer").src = state.audioUrl;

  $("dropPlaceholder").classList.add("hidden");
  $("recordingLive").classList.add("hidden");
  $("audioLoadedView").classList.remove("hidden");

  drawWaveform($("waveformCanvas"), pcm16k);
  $("specPlaceholder").classList.add("hidden");
  $("specWrapper").classList.remove("hidden");
  drawSpectrogram($("spectrogramCanvas"), pcm16k);
}

function clearAudio() {
  state.wavBlob = null;
  state.pcm16k = null;
  state.audioDuration = 0;
  if (state.audioUrl) URL.revokeObjectURL(state.audioUrl);
  state.audioUrl = null;
  $("audioPlayer").src = "";
  $("audioLoadedView").classList.add("hidden");
  $("dropPlaceholder").classList.remove("hidden");
  $("specWrapper").classList.add("hidden");
  $("specPlaceholder").classList.remove("hidden");
}

/* ---------------- SEKME 1: TRANSKRİPSİYON ---------------- */

function initLiveControls() {
  document.querySelectorAll("#liveTaskGroup .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#liveTaskGroup .seg-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.liveTask = btn.dataset.task;
    });
  });

  $("runLiveBtn").addEventListener("click", runLiveTranscribe);
  $("copyTextBtn").addEventListener("click", () => {
    if (!state.lastLiveResult) return;
    navigator.clipboard.writeText(state.lastLiveResult.full_text || "");
    $("copyTextBtn").textContent = "Kopyalandı";
    setTimeout(() => ($("copyTextBtn").textContent = "Kopyala"), 1400);
  });

  $("dlTxtBtn").addEventListener("click", () => downloadText("transcript.txt", state.lastLiveResult?.full_text || ""));
  $("dlSrtBtn").addEventListener("click", () => downloadText("subtitles.srt", state.lastLiveResult?.srt || ""));
  $("dlVttBtn").addEventListener("click", () => downloadText("subtitles.vtt", state.lastLiveResult?.vtt || ""));
  $("dlJsonBtn").addEventListener("click", () =>
    downloadText("localscribe.json", JSON.stringify(state.lastLiveResult, null, 2))
  );

  $("clearHistoryBtn").addEventListener("click", () => {
    clearHistory();
    renderHistory();
  });
}

async function runLiveTranscribe() {
  if (!state.wavBlob) return alert("Önce bir ses dosyası yükleyin veya kayıt alın.");
  const model = $("liveModel").value;
  if (!model) return alert("Yüklü model bulunamadı.");

  const btn = $("runLiveBtn");
  const statusEl = $("liveStatusText");
  btn.disabled = true;
  statusEl.classList.remove("hidden");
  statusEl.textContent = "İşleniyor...";

  try {
    const fd = new FormData();
    fd.append("audio", state.wavBlob, "audio.wav");
    fd.append("model", model);
    fd.append("task", state.liveTask);
    fd.append("language", $("liveLang").value);

    const res = await fetch("/api/transcribe", { method: "POST", body: fd });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "İşlem başarısız");

    state.lastLiveResult = data;
    renderLiveResult(data);

    if (data.full_text) {
      saveHistoryEntry({
        fileName: state.audioFileName,
        modelName: data.model_id,
        task: data.task,
        detectedLang: data.detected_lang,
        processTimeSec: data.process_time_sec,
        text: data.full_text,
      });
      renderHistory();
    }

    statusEl.classList.add("hidden");
  } catch (err) {
    statusEl.textContent = "Hata: " + err.message;
  } finally {
    btn.disabled = false;
  }
}

function renderLiveResult(r) {
  $("liveResultContainer").classList.remove("hidden");

  const lang = LANG_NAMES[r.detected_lang] || r.detected_lang || "—";
  const langExtra = r.language_prob > 0 ? ` (%${r.language_prob})` : "";

  $("liveMetrics").innerHTML = `
    <span>Dil: <strong>${lang}${langExtra}</strong></span>
    <span>Süre: <strong class="mono">${r.process_time_sec}s</strong> / ${r.audio_duration_sec}s</span>
    <span>Hız: <strong class="mono">${r.speedup_factor}x</strong> (RTF ${r.real_time_factor})</span>
    <span>Güven: <strong class="mono">%${r.avg_confidence}</strong></span>
    <span>Model: <strong class="mono">${r.model_id}</strong> · ${r.compute_backend}</span>
  `;

  $("liveFullText").textContent = r.full_text || "(Konuşma tespit edilemedi)";
  $("liveSrtPre").textContent = r.srt || "";
  $("liveVttPre").textContent = r.vtt || "";
  $("liveCliPreview").textContent = r.command_preview || "";

  const segList = $("liveSegments");
  if (!r.segments || r.segments.length === 0) {
    segList.innerHTML = `<div class="muted xs">Segment yok.</div>`;
    return;
  }

  segList.innerHTML = r.segments
    .map(
      (s) => `
      <div class="segment-item" data-start="${s.start_sec}">
        <span class="seg-time">${s.start_str} – ${s.end_str}</span>
        <span>${escapeHtml(s.text)}</span>
        <span class="seg-conf">%${s.avg_confidence}</span>
      </div>`
    )
    .join("");

  segList.querySelectorAll(".segment-item").forEach((row) => {
    row.addEventListener("click", () => {
      const player = $("audioPlayer");
      player.currentTime = parseFloat(row.dataset.start) || 0;
      player.play();
    });
  });
}

function renderHistory() {
  const items = loadHistory();
  const card = $("historyCard");
  if (items.length === 0) {
    card.classList.add("hidden");
    return;
  }
  card.classList.remove("hidden");

  $("historyList").innerHTML = items
    .map(
      (item, idx) => `
      <div class="history-item">
        <div style="min-width:0">
          <div class="history-meta mono">${item.timestamp} · ${escapeHtml(item.fileName)} · ${item.modelName} · ${item.processTimeSec}s</div>
          <div class="history-text">${escapeHtml(item.text)}</div>
        </div>
        <button class="btn btn-ghost btn-xs copy-hist-btn" data-idx="${idx}" type="button">Kopyala</button>
      </div>`
    )
    .join("");

  $("historyList").querySelectorAll(".copy-hist-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const item = items[Number(btn.dataset.idx)];
      if (!item) return;
      navigator.clipboard.writeText(item.text);
      btn.textContent = "Kopyalandı";
      setTimeout(() => (btn.textContent = "Kopyala"), 1200);
    });
  });
}

/* ---------------- SEKME 2: KARŞILAŞTIRMA ---------------- */

function initCompareControls() {
  $("runCompareBtn").addEventListener("click", runModelComparison);
}

async function runModelComparison() {
  if (!state.wavBlob) return alert("Önce bir ses dosyası yükleyin veya kayıt alın.");
  const selected = Array.from(state.selectedCompareModels);
  if (selected.length === 0) return alert("En az bir yüklü model seçin.");

  const btn = $("runCompareBtn");
  const statusEl = $("compareStatusText");
  btn.disabled = true;
  statusEl.classList.remove("hidden");
  statusEl.textContent = `${selected.length} model çalıştırılıyor...`;

  try {
    const fd = new FormData();
    fd.append("audio", state.wavBlob, "audio.wav");
    fd.append("models", selected.join(","));
    fd.append("task", $("compareTask").value);
    fd.append("language", $("compareLang").value);

    const res = await fetch("/api/compare", { method: "POST", body: fd });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Karşılaştırma başarısız");

    renderCompareResults(data);
    statusEl.classList.add("hidden");
  } catch (err) {
    statusEl.textContent = "Hata: " + err.message;
  } finally {
    btn.disabled = false;
  }
}

function renderCompareResults(data) {
  $("compareResultContainer").classList.remove("hidden");
  const valid = data.results.filter((r) => !r.error);
  const maxTime = Math.max(...valid.map((r) => r.process_time_sec), 0.1);

  $("compareChart").innerHTML = data.results
    .map((r) => {
      if (r.error) {
        return `<div class="bench-row"><span class="mono">${r.model_id}</span><span class="muted xs">${escapeHtml(r.error)}</span><span>—</span></div>`;
      }
      const pct = Math.max(4, Math.round((r.process_time_sec / maxTime) * 100));
      return `
        <div class="bench-row">
          <div><strong class="mono">${r.model_id}</strong> <span class="muted xs">${r.model_params}</span></div>
          <div class="bench-track"><div class="bench-fill" style="width:${pct}%"></div></div>
          <div class="mono xs" style="text-align:right"><strong>${r.process_time_sec}s</strong> · ${r.speedup_factor}x</div>
        </div>`;
    })
    .join("");

  $("compareColumns").innerHTML = data.results
    .map((r) => {
      if (r.error) {
        return `<div class="compare-card"><div class="compare-card-head"><span class="compare-card-title mono">${r.model_id}</span></div><p class="muted xs">${escapeHtml(r.error)}</p></div>`;
      }
      return `
        <div class="compare-card">
          <div class="compare-card-head">
            <span class="compare-card-title mono">${r.model_id}</span>
            <span class="compare-card-meta mono">${r.process_time_sec}s · ${r.speedup_factor}x · %${r.avg_confidence}</span>
          </div>
          <div class="output-text">${escapeHtml(r.full_text || "(Boş çıktı)")}</div>
        </div>`;
    })
    .join("");
}

/* ---------------- SEKME 3: PARAMETRELER ---------------- */

function initLabControls() {
  $("labTemp").addEventListener("input", (e) => {
    $("labTempValue").textContent = parseFloat(e.target.value).toFixed(2);
  });

  document.querySelectorAll(".chip[data-prompt]").forEach((chip) => {
    chip.addEventListener("click", () => ($("labPrompt").value = chip.dataset.prompt));
  });

  $("runLabBtn").addEventListener("click", () => runLab(false));
  $("runLabABBtn").addEventListener("click", () => runLab(true));
}

async function runLab(abMode) {
  if (!state.wavBlob) return alert("Önce bir ses dosyası yükleyin veya kayıt alın.");
  const model = $("labModel").value;
  if (!model) return alert("Yüklü model bulunamadı.");

  $("runLabBtn").disabled = true;
  $("runLabABBtn").disabled = true;
  $("labStatusText").textContent = abMode ? "A/B çalıştırılıyor..." : "İşleniyor...";

  const invoke = async (promptText) => {
    const fd = new FormData();
    fd.append("audio", state.wavBlob, "audio.wav");
    fd.append("model", model);
    fd.append("task", "transcribe");
    fd.append("language", $("labLang").value);
    fd.append("temperature", $("labTemp").value);
    fd.append("beam_size", $("labBeam").value);
    fd.append("prompt", promptText);

    const res = await fetch("/api/transcribe", { method: "POST", body: fd });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "İşlem başarısız");
    return data;
  };

  try {
    const cards = abMode
      ? [
          { title: "Promptsuz (Varsayılan)", res: await invoke("") },
          { title: "Initial Prompt ile", res: await invoke($("labPrompt").value) },
        ]
      : [{ title: "Çıktı", res: await invoke($("labPrompt").value) }];

    $("labResultContainer").classList.remove("hidden");
    $("labResultCards").innerHTML = cards
      .map(
        ({ title, res }) => `
        <div class="compare-card">
          <div class="compare-card-head">
            <span class="compare-card-title">${title}</span>
            <span class="compare-card-meta mono">${res.process_time_sec}s · %${res.avg_confidence}</span>
          </div>
          <div class="output-text">${escapeHtml(res.full_text || "(Boş çıktı)")}</div>
          <div class="cli-footer"><code>${escapeHtml(res.command_preview)}</code></div>
        </div>`
      )
      .join("");

    $("labStatusText").textContent = "";
  } catch (err) {
    $("labStatusText").textContent = "Hata: " + err.message;
  } finally {
    $("runLabBtn").disabled = false;
    $("runLabABBtn").disabled = false;
  }
}

/* ---------------- YARDIMCILAR ---------------- */

function downloadText(filename, content) {
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

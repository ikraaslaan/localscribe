/**
 * history.js — Veritabanı gerektirmeyen, tarayıcı içi (localStorage) hafif geçmiş modülü.
 */

const STORAGE_KEY = "localscribe_history_v1";
const MAX_ITEMS = 8;

/** Kayıtlı son transkripsiyonları döner. */
export function loadHistory() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Yeni bir sonucu geçmişin en üstüne ekler ve en fazla MAX_ITEMS kayıt tutar. */
export function saveHistoryEntry(entry) {
  const list = loadHistory();
  list.unshift({
    id: Date.now(),
    timestamp: new Date().toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" }),
    fileName: entry.fileName || "ses.wav",
    modelName: entry.modelName,
    task: entry.task,
    detectedLang: entry.detectedLang,
    processTimeSec: entry.processTimeSec,
    text: entry.text,
  });
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(0, MAX_ITEMS)));
  } catch {
    // Depolama kotası doluysa sessizce yoksayılır.
  }
}

/** Tüm tarayıcı geçmişini temizler. */
export function clearHistory() {
  localStorage.removeItem(STORAGE_KEY);
}

package whisper

import (
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sync"
)

// ModelInfo bir Whisper GGML modelinin teknik özelliklerini ve disk durumunu tutar.
type ModelInfo struct {
	ID             string `json:"id"`
	Name           string `json:"name"`
	FileName       string `json:"file_name"`
	Params         string `json:"params"`
	SizeLabel      string `json:"size_label"`
	VRAM           string `json:"vram"`
	RelativeSpeed  string `json:"relative_speed"`
	TurkishQuality string `json:"turkish_quality"`
	Description    string `json:"description"`
	DownloadURL    string `json:"download_url"`
	Installed      bool   `json:"installed"`
	FileSizeBytes  int64  `json:"file_size_bytes"`
}

// DownloadProgress arka planda yürüyen model indirme işleminin anlık durumudur.
type DownloadProgress struct {
	ModelID         string  `json:"model_id"`
	Status          string  `json:"status"` // idle, downloading, done, error
	DownloadedBytes int64   `json:"downloaded_bytes"`
	TotalBytes      int64   `json:"total_bytes"`
	Percent         float64 `json:"percent"`
	Error           string  `json:"error,omitempty"`
}

// Resmi Hugging Face ggerganov/whisper.cpp GGML model kataloğu.
var modelCatalog = []ModelInfo{
	{
		ID:             "tiny",
		Name:           "Whisper Tiny",
		FileName:       "ggml-tiny.bin",
		Params:         "39M",
		SizeLabel:      "~75 MB",
		VRAM:           "~1 GB",
		RelativeSpeed:  "~10x",
		TurkishQuality: "Temel",
		Description:    "En küçük ve en hızlı model. Hızlı testler için uygundur, uzun Türkçe cümlelerde hata yapabilir.",
		DownloadURL:    "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.bin",
	},
	{
		ID:             "base",
		Name:           "Whisper Base",
		FileName:       "ggml-base.bin",
		Params:         "74M",
		SizeLabel:      "~142 MB",
		VRAM:           "~1 GB",
		RelativeSpeed:  "~7x",
		TurkishQuality: "Orta",
		Description:    "Hız ve doğruluk arasında dengeli bir başlangıç modelidir.",
		DownloadURL:    "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin",
	},
	{
		ID:             "small",
		Name:           "Whisper Small",
		FileName:       "ggml-small.bin",
		Params:         "244M",
		SizeLabel:      "~466 MB",
		VRAM:           "~2 GB",
		RelativeSpeed:  "~4x",
		TurkishQuality: "İyi",
		Description:    "Türkçe tanıma ve İngilizceye çeviride belirgin kalite artışı sağlar. Günlük kullanım için idealdir.",
		DownloadURL:    "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin",
	},
	{
		ID:             "medium",
		Name:           "Whisper Medium",
		FileName:       "ggml-medium.bin",
		Params:         "769M",
		SizeLabel:      "~1.5 GB",
		VRAM:           "~5 GB",
		RelativeSpeed:  "~2x",
		TurkishQuality: "Çok İyi",
		Description:    "Gürültülü kayıtlar, aksanlar ve teknik terimler için yüksek doğruluk sunar.",
		DownloadURL:    "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-medium.bin",
	},
	{
		ID:             "large-v3-turbo",
		Name:           "Whisper Large v3 Turbo",
		FileName:       "ggml-large-v3-turbo.bin",
		Params:         "809M",
		SizeLabel:      "~1.6 GB",
		VRAM:           "~6 GB",
		RelativeSpeed:  "~6x",
		TurkishQuality: "Mükemmel",
		Description:    "Decoder katmanları optimize edilmiş (32'den 4'e), çok hızlı ve en yüksek kaliteli sürüm.",
		DownloadURL:    "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin",
	},
}

// ModelManager model listesini yönetir ve isteğe bağlı Hugging Face indirmelerini yapar.
type ModelManager struct {
	ModelsDir string

	mu       sync.RWMutex
	progress DownloadProgress
}

// NewModelManager verilen klasörü izleyen yeni bir ModelManager oluşturur.
func NewModelManager(modelsDir string) *ModelManager {
	return &ModelManager{
		ModelsDir: modelsDir,
		progress:  DownloadProgress{Status: "idle"},
	}
}

// ListModels katalogdaki tüm modelleri diskteki kurulum durumlarıyla döner.
func (m *ModelManager) ListModels() []ModelInfo {
	result := make([]ModelInfo, len(modelCatalog))
	for i, item := range modelCatalog {
		info := item
		fullPath := filepath.Join(m.ModelsDir, item.FileName)
		if st, err := os.Stat(fullPath); err == nil && !st.IsDir() && st.Size() > 1024*1024 {
			info.Installed = true
			info.FileSizeBytes = st.Size()
		}
		result[i] = info
	}
	return result
}

// GetModel kimliği verilen modelin bilgilerini ve tam dosya yolunu döner.
func (m *ModelManager) GetModel(id string) (ModelInfo, string, error) {
	for _, item := range modelCatalog {
		if item.ID == id {
			fullPath := filepath.Join(m.ModelsDir, item.FileName)
			if st, err := os.Stat(fullPath); err == nil && !st.IsDir() && st.Size() > 1024*1024 {
				item.Installed = true
				item.FileSizeBytes = st.Size()
			}
			return item, fullPath, nil
		}
	}
	return ModelInfo{}, "", fmt.Errorf("bilinmeyen model: %s", id)
}

// GetDownloadProgress aktif indirme durumunun anlık kopyasını döner.
func (m *ModelManager) GetDownloadProgress() DownloadProgress {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.progress
}

// StartDownload seçilen modeli arka planda Hugging Face üzerinden indirir.
func (m *ModelManager) StartDownload(id string) error {
	info, destPath, err := m.GetModel(id)
	if err != nil {
		return err
	}
	if info.Installed {
		return fmt.Errorf("%s modeli zaten yüklü", info.Name)
	}

	m.mu.Lock()
	if m.progress.Status == "downloading" {
		active := m.progress.ModelID
		m.mu.Unlock()
		return fmt.Errorf("şu an başka bir indirme devam ediyor (%s)", active)
	}
	m.progress = DownloadProgress{ModelID: id, Status: "downloading"}
	m.mu.Unlock()

	go m.downloadFile(info, destPath)
	return nil
}

func (m *ModelManager) downloadFile(info ModelInfo, destPath string) {
	setErr := func(err error) {
		m.mu.Lock()
		m.progress.Status = "error"
		m.progress.Error = err.Error()
		m.mu.Unlock()
	}

	if err := os.MkdirAll(m.ModelsDir, 0o755); err != nil {
		setErr(err)
		return
	}

	resp, err := http.Get(info.DownloadURL)
	if err != nil {
		setErr(fmt.Errorf("indirme bağlantısı kurulamadı: %w", err))
		return
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		setErr(fmt.Errorf("indirme başarısız (HTTP %d)", resp.StatusCode))
		return
	}

	// Yarım kalan dosyaların bozuk model sayılmaması için önce .part dosyasına yazılır.
	tmpPath := destPath + ".part"
	out, err := os.Create(tmpPath)
	if err != nil {
		setErr(err)
		return
	}

	total := resp.ContentLength
	m.mu.Lock()
	m.progress.TotalBytes = total
	m.mu.Unlock()

	buf := make([]byte, 64*1024)
	var downloaded int64
	for {
		n, readErr := resp.Body.Read(buf)
		if n > 0 {
			if _, writeErr := out.Write(buf[:n]); writeErr != nil {
				out.Close()
				os.Remove(tmpPath)
				setErr(writeErr)
				return
			}
			downloaded += int64(n)
			m.mu.Lock()
			m.progress.DownloadedBytes = downloaded
			if total > 0 {
				m.progress.Percent = float64(downloaded) * 100.0 / float64(total)
			}
			m.mu.Unlock()
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			out.Close()
			os.Remove(tmpPath)
			setErr(readErr)
			return
		}
	}

	if err := out.Close(); err != nil {
		os.Remove(tmpPath)
		setErr(err)
		return
	}
	if err := os.Rename(tmpPath, destPath); err != nil {
		os.Remove(tmpPath)
		setErr(err)
		return
	}

	m.mu.Lock()
	m.progress.Status = "done"
	m.progress.Percent = 100
	m.mu.Unlock()
}

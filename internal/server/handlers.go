package server

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/ikraaslaan/localscribe/internal/whisper"
)

type statusResponse struct {
	EngineReady bool                     `json:"engine_ready"`
	EnginePath  string                   `json:"engine_path,omitempty"`
	EngineError string                   `json:"engine_error,omitempty"`
	GoVersion   string                   `json:"go_version"`
	OSArch      string                   `json:"os_arch"`
	NumCPU      int                      `json:"num_cpu"`
	Models      []whisper.ModelInfo      `json:"models"`
	Download    whisper.DownloadProgress `json:"download"`
}

// handleStatus motor hazırlık durumunu, sistem bilgisini ve model listesini döner.
func (s *Server) handleStatus(w http.ResponseWriter, r *http.Request) {
	binPath, err := s.Runner.FindBinary()
	resp := statusResponse{
		EngineReady: err == nil,
		EnginePath:  filepath.Base(binPath),
		GoVersion:   runtime.Version(),
		OSArch:      runtime.GOOS + "/" + runtime.GOARCH,
		NumCPU:      runtime.NumCPU(),
		Models:      s.Models.ListModels(),
		Download:    s.Models.GetDownloadProgress(),
	}
	if err != nil {
		resp.EngineError = err.Error()
	}
	writeJSON(w, http.StatusOK, resp)
}

// handleTranscribe tek bir ses dosyasını seçilen Whisper modeliyle işler.
func (s *Server) handleTranscribe(w http.ResponseWriter, r *http.Request) {
	wavPath, cleanup, err := s.saveUploadedAudio(r)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	defer cleanup()

	opts := parseOptions(r)
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Minute)
	defer cancel()

	res, err := s.Runner.Transcribe(ctx, wavPath, opts)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

type compareResponse struct {
	AudioDurationSec float64                     `json:"audio_duration_sec"`
	Task             string                      `json:"task"`
	Language         string                      `json:"language"`
	Results          []*whisper.TranscribeResult `json:"results"`
}

// handleCompare aynı ses dosyasını seçilen birden fazla modelde sırayla çalıştırır.
func (s *Server) handleCompare(w http.ResponseWriter, r *http.Request) {
	wavPath, cleanup, err := s.saveUploadedAudio(r)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	defer cleanup()

	rawModels := strings.TrimSpace(r.FormValue("models"))
	if rawModels == "" {
		writeError(w, http.StatusBadRequest, "karşılaştırma için en az bir model seçilmelidir")
		return
	}

	var modelIDs []string
	for _, part := range strings.Split(rawModels, ",") {
		if id := strings.TrimSpace(part); id != "" {
			modelIDs = append(modelIDs, id)
		}
	}
	if len(modelIDs) == 0 {
		writeError(w, http.StatusBadRequest, "geçerli model seçilmedi")
		return
	}

	baseOpts := parseOptions(r)
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Minute)
	defer cancel()

	results := make([]*whisper.TranscribeResult, 0, len(modelIDs))
	var audioDur float64

	// Adil hız ölçümü için modeller paralel değil sırayla çalıştırılır.
	for _, id := range modelIDs {
		opts := baseOpts
		opts.ModelID = id
		res, err := s.Runner.Transcribe(ctx, wavPath, opts)
		if err != nil {
			info, _, _ := s.Models.GetModel(id)
			results = append(results, &whisper.TranscribeResult{
				ModelID:        id,
				ModelName:      info.Name,
				ModelParams:    info.Params,
				ModelSizeLabel: info.SizeLabel,
				Error:          err.Error(),
			})
			continue
		}
		if audioDur == 0 {
			audioDur = res.AudioDurationSec
		}
		results = append(results, res)
	}

	writeJSON(w, http.StatusOK, compareResponse{
		AudioDurationSec: audioDur,
		Task:             baseOpts.Task,
		Language:         baseOpts.Language,
		Results:          results,
	})
}

// handleModelDownload seçilen GGML modelinin Hugging Face indirmesini başlatır.
func (s *Server) handleModelDownload(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ModelID string `json:"model_id"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.ModelID == "" {
		writeError(w, http.StatusBadRequest, "geçersiz model_id")
		return
	}

	if err := s.Models.StartDownload(body.ModelID); err != nil {
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	writeJSON(w, http.StatusAccepted, s.Models.GetDownloadProgress())
}

// handleModelDownloadStatus devam eden model indirmesinin yüzdesini döner.
func (s *Server) handleModelDownloadStatus(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.Models.GetDownloadProgress())
}

func parseOptions(r *http.Request) whisper.TranscribeOptions {
	temp, _ := strconv.ParseFloat(r.FormValue("temperature"), 64)
	beam, _ := strconv.Atoi(r.FormValue("beam_size"))
	if beam == 0 {
		beam = 1
	}
	return whisper.TranscribeOptions{
		ModelID:     strings.TrimSpace(r.FormValue("model")),
		Task:        strings.TrimSpace(r.FormValue("task")),
		Language:    strings.TrimSpace(r.FormValue("language")),
		Prompt:      r.FormValue("prompt"),
		Temperature: temp,
		BeamSize:    beam,
	}
}

// saveUploadedAudio form içindeki WAV dosyasını proje içi geçici tmp/ klasörüne yazar.
func (s *Server) saveUploadedAudio(r *http.Request) (string, func(), error) {
	if err := r.ParseMultipartForm(64 << 20); err != nil {
		return "", nil, fmt.Errorf("ses verisi okunamadı: %w", err)
	}
	file, _, err := r.FormFile("audio")
	if err != nil {
		return "", nil, fmt.Errorf("ses dosyası ('audio') bulunamadı")
	}
	defer file.Close()

	tmpBase := filepath.Join(filepath.Dir(s.Runner.BinDir), "tmp")
	_ = os.MkdirAll(tmpBase, 0o755)
	tmpFile, err := os.CreateTemp(tmpBase, "whisper-input-*.wav")
	if err != nil {
		return "", nil, fmt.Errorf("geçici dosya oluşturulamadı: %w", err)
	}
	tmpPath := tmpFile.Name()

	if _, err := io.Copy(tmpFile, file); err != nil {
		tmpFile.Close()
		os.Remove(tmpPath)
		return "", nil, fmt.Errorf("ses dosyası kaydedilemedi: %w", err)
	}
	if err := tmpFile.Close(); err != nil {
		os.Remove(tmpPath)
		return "", nil, err
	}

	return tmpPath, func() { _ = os.Remove(tmpPath) }, nil
}

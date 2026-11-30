package whisper

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io/fs"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

// TranscribeOptions bir Whisper çıkarım isteğinin tüm parametrelerini taşır.
type TranscribeOptions struct {
	ModelID     string  `json:"model"`
	Task        string  `json:"task"`        // "transcribe" veya "translate"
	Language    string  `json:"language"`    // "auto", "tr", "en", vb.
	Prompt      string  `json:"prompt"`      // isteğe bağlı bağlam ipucu
	Temperature float64 `json:"temperature"` // 0.0 - 1.0
	BeamSize    int     `json:"beam_size"`   // 1 (Greedy) - 8 (Beam Search)
	Threads     int     `json:"threads"`
}

// Segment zaman damgalı tek bir konuşma parçasını temsil eder.
type Segment struct {
	ID            int     `json:"id"`
	StartSec      float64 `json:"start_sec"`
	EndSec        float64 `json:"end_sec"`
	StartStr      string  `json:"start_str"`
	EndStr        string  `json:"end_str"`
	Text          string  `json:"text"`
	AvgConfidence float64 `json:"avg_confidence"`
}

// TranscribeResult çıkarım sonrası metin, segmentler, altyazı ve performans metriklerini içerir.
type TranscribeResult struct {
	ModelID          string    `json:"model_id"`
	ModelName        string    `json:"model_name"`
	ModelParams      string    `json:"model_params"`
	ModelSizeLabel   string    `json:"model_size_label"`
	Task             string    `json:"task"`
	RequestedLang    string    `json:"requested_lang"`
	DetectedLang     string    `json:"detected_lang"`
	LanguageProb     float64   `json:"language_prob"`
	AudioDurationSec float64   `json:"audio_duration_sec"`
	ProcessTimeSec   float64   `json:"process_time_sec"`
	RealTimeFactor   float64   `json:"real_time_factor"`
	SpeedupFactor    float64   `json:"speedup_factor"`
	AvgConfidence    float64   `json:"avg_confidence"`
	ComputeBackend   string    `json:"compute_backend"`
	FullText         string    `json:"full_text"`
	Segments         []Segment `json:"segments"`
	SRT              string    `json:"srt"`
	VTT              string    `json:"vtt"`
	CommandPreview   string    `json:"command_preview"`
	Error            string    `json:"error,omitempty"`
}

// Runner lokal whisper.cpp CLI ikili dosyasını güvenli biçimde çalıştırır.
type Runner struct {
	BinDir string
	Models *ModelManager
}

// NewRunner yeni bir Whisper çalıştırıcısı oluşturur.
func NewRunner(binDir string, models *ModelManager) *Runner {
	return &Runner{BinDir: binDir, Models: models}
}

// FindBinary bin/ klasöründe öncelik sırasına göre whisper-cli ikili dosyasını arar.
func (r *Runner) FindBinary() (string, error) {
	candidates := []string{"whisper-cli.exe", "whisper-cli", "whisper.exe", "main.exe"}

	foundByName := make(map[string]string)
	_ = filepath.WalkDir(r.BinDir, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		lower := strings.ToLower(d.Name())
		if _, exists := foundByName[lower]; !exists {
			foundByName[lower] = path
		}
		return nil
	})

	for _, c := range candidates {
		if p, ok := foundByName[c]; ok {
			return p, nil
		}
	}
	for _, c := range candidates {
		if p, err := exec.LookPath(c); err == nil {
			return p, nil
		}
	}
	return "", fmt.Errorf("whisper-cli bulunamadı (scripts/setup.ps1 ile kurabilirsiniz)")
}

// whisperJSON whisper.cpp'nin -ojf bayrağıyla ürettiği JSON şemasını karşılar.
type whisperJSON struct {
	Result struct {
		Language string `json:"language"`
	} `json:"result"`
	Transcription []struct {
		Offsets struct {
			From int64 `json:"from"`
			To   int64 `json:"to"`
		} `json:"offsets"`
		Text   string `json:"text"`
		Tokens []struct {
			Text string  `json:"text"`
			P    float64 `json:"p"`
		} `json:"tokens"`
	} `json:"transcription"`
}

var reLangDetect = regexp.MustCompile(`auto-detected language:\s*([a-zA-Z_-]+)\s*\(p\s*=\s*([0-9.]+)\)`)

// Transcribe 16 kHz Mono WAV dosyası üzerinde Whisper çıkarımı yapar.
func (r *Runner) Transcribe(ctx context.Context, wavPath string, opts TranscribeOptions) (*TranscribeResult, error) {
	binPath, err := r.FindBinary()
	if err != nil {
		return nil, err
	}

	opts = normalizeOptions(opts)
	modelInfo, modelPath, err := r.Models.GetModel(opts.ModelID)
	if err != nil {
		return nil, err
	}
	if !modelInfo.Installed {
		return nil, fmt.Errorf("%s modeli henüz indirilmemiş (models/%s)", modelInfo.Name, modelInfo.FileName)
	}

	audioDur := readWavDuration(wavPath)

	// Türkçe karakterli kullanıcı profillerinde C++ dosya yolu sorunu olmaması için proje içi tmp/ kullanılır.
	tmpBase := filepath.Join(filepath.Dir(r.BinDir), "tmp")
	_ = os.MkdirAll(tmpBase, 0o755)
	tmpDir, err := os.MkdirTemp(tmpBase, "whisper-out-*")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(tmpDir)

	outPrefix := filepath.Join(tmpDir, "result")
	args := buildCLIArgs(modelPath, wavPath, outPrefix, opts)

	cmd := exec.CommandContext(ctx, binPath, args...)
	cmd.Dir = filepath.Dir(binPath)

	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	start := time.Now()
	runErr := cmd.Run()
	elapsed := time.Since(start).Seconds()
	stderrStr := stderr.String()

	if runErr != nil {
		msg := strings.TrimSpace(stderrStr)
		if msg == "" {
			msg = strings.TrimSpace(stdout.String())
		}
		if len(msg) > 500 {
			msg = msg[len(msg)-500:]
		}
		return nil, fmt.Errorf("whisper.cpp hatası: %v — %s", runErr, msg)
	}

	rawJSON, err := os.ReadFile(outPrefix + ".json")
	if err != nil {
		return nil, fmt.Errorf("whisper JSON çıktısı okunamadı: %w", err)
	}

	var parsed whisperJSON
	if err := json.Unmarshal(rawJSON, &parsed); err != nil {
		return nil, fmt.Errorf("whisper JSON ayrıştırılamadı: %w", err)
	}

	return assembleResult(modelInfo, opts, parsed, stderrStr, audioDur, elapsed), nil
}

// normalizeOptions eksik veya sınır dışı çıkarım parametrelerini güvenli varsayılanlara çeker.
func normalizeOptions(opts TranscribeOptions) TranscribeOptions {
	if opts.ModelID == "" {
		opts.ModelID = "small"
	}
	if opts.Task != "translate" {
		opts.Task = "transcribe"
	}
	if opts.Language == "" {
		opts.Language = "auto"
	}
	if opts.BeamSize < 1 {
		opts.BeamSize = 1
	}
	if opts.BeamSize > 8 {
		opts.BeamSize = 8
	}
	if opts.Temperature < 0 {
		opts.Temperature = 0
	}
	if opts.Temperature > 1 {
		opts.Temperature = 1
	}
	if opts.Threads <= 0 {
		t := runtime.NumCPU()
		if t > 8 {
			t = 8
		}
		if t < 1 {
			t = 1
		}
		opts.Threads = t
	}
	return opts
}

// buildCLIArgs whisper-cli komut satırı bayraklarını oluşturur.
func buildCLIArgs(modelPath, wavPath, outPrefix string, opts TranscribeOptions) []string {
	args := []string{
		"-m", modelPath,
		"-f", wavPath,
		"-l", opts.Language,
		"-ojf",
		"-of", outPrefix,
		"-t", strconv.Itoa(opts.Threads),
		"-tp", fmt.Sprintf("%.2f", opts.Temperature),
	}
	if opts.Task == "translate" {
		args = append(args, "-tr")
	}
	if opts.BeamSize > 1 {
		args = append(args, "-bs", strconv.Itoa(opts.BeamSize))
	}
	if p := strings.TrimSpace(opts.Prompt); p != "" {
		args = append(args, "--prompt", p)
	}
	return args
}

// assembleResult ham whisper.cpp çıktısını metrikler, güven skorları ve altyazılarla birleştirir.
func assembleResult(
	modelInfo ModelInfo,
	opts TranscribeOptions,
	parsed whisperJSON,
	stderrStr string,
	audioDur float64,
	elapsed float64,
) *TranscribeResult {
	detectedLang := parsed.Result.Language
	var langProb float64
	if m := reLangDetect.FindStringSubmatch(stderrStr); len(m) == 3 {
		if detectedLang == "" {
			detectedLang = m[1]
		}
		if p, err := strconv.ParseFloat(m[2], 64); err == nil {
			langProb = p
		}
	}
	if detectedLang == "" && opts.Language != "auto" {
		detectedLang = opts.Language
	}

	backend := detectComputeBackend(stderrStr)

	segments := make([]Segment, 0, len(parsed.Transcription))
	fullParts := make([]string, 0, len(parsed.Transcription))
	var totalProb float64
	var probCount int

	for i, seg := range parsed.Transcription {
		text := strings.TrimSpace(seg.Text)
		if text == "" {
			continue
		}
		startSec := float64(seg.Offsets.From) / 1000.0
		endSec := float64(seg.Offsets.To) / 1000.0

		var segProbSum float64
		var segProbCnt int
		for _, tok := range seg.Tokens {
			// Whisper özel kontrol token'ları ([_BEG_], [_TT_0] vb.) güven ortalamasına dahil edilmez.
			if strings.HasPrefix(tok.Text, "[_") && strings.HasSuffix(tok.Text, "]") {
				continue
			}
			if tok.P > 0 && tok.P <= 1.0 {
				segProbSum += tok.P
				segProbCnt++
				totalProb += tok.P
				probCount++
			}
		}

		segConf := 0.0
		if segProbCnt > 0 {
			segConf = math.Round((segProbSum/float64(segProbCnt))*1000) / 10.0
		}

		segments = append(segments, Segment{
			ID:            i + 1,
			StartSec:      startSec,
			EndSec:        endSec,
			StartStr:      formatClock(startSec),
			EndStr:        formatClock(endSec),
			Text:          text,
			AvgConfidence: segConf,
		})
		fullParts = append(fullParts, text)
	}

	avgConf := 0.0
	if probCount > 0 {
		avgConf = math.Round((totalProb/float64(probCount))*1000) / 10.0
	}

	rtf, speedup := 0.0, 0.0
	if audioDur > 0 && elapsed > 0 {
		rtf = math.Round((elapsed/audioDur)*1000) / 1000
		speedup = math.Round((audioDur/elapsed)*100) / 100
	}

	return &TranscribeResult{
		ModelID:          modelInfo.ID,
		ModelName:        modelInfo.Name,
		ModelParams:      modelInfo.Params,
		ModelSizeLabel:   modelInfo.SizeLabel,
		Task:             opts.Task,
		RequestedLang:    opts.Language,
		DetectedLang:     detectedLang,
		LanguageProb:     math.Round(langProb*1000) / 10.0,
		AudioDurationSec: math.Round(audioDur*100) / 100,
		ProcessTimeSec:   math.Round(elapsed*100) / 100,
		RealTimeFactor:   rtf,
		SpeedupFactor:    speedup,
		AvgConfidence:    avgConf,
		ComputeBackend:   backend,
		FullText:         strings.Join(fullParts, " "),
		Segments:         segments,
		SRT:              buildSRT(segments),
		VTT:              buildVTT(segments),
		CommandPreview:   buildCommandPreview(modelInfo.FileName, opts),
	}
}

func detectComputeBackend(stderrStr string) string {
	lower := strings.ToLower(stderrStr)
	if strings.Contains(lower, "using cuda") || strings.Contains(lower, "ggml_cuda") || strings.Contains(lower, "cublas") {
		return "GPU (CUDA)"
	}
	if strings.Contains(lower, "vulkan") {
		return "GPU (Vulkan)"
	}
	return "CPU"
}

func buildCommandPreview(modelFile string, opts TranscribeOptions) string {
	parts := []string{
		"whisper-cli",
		"-m models/" + modelFile,
		"-f audio.wav",
		"-l " + opts.Language,
		"-ojf",
		fmt.Sprintf("-tp %.2f", opts.Temperature),
	}
	if opts.Task == "translate" {
		parts = append(parts, "-tr")
	}
	if opts.BeamSize > 1 {
		parts = append(parts, fmt.Sprintf("-bs %d", opts.BeamSize))
	}
	if p := strings.TrimSpace(opts.Prompt); p != "" {
		parts = append(parts, fmt.Sprintf("--prompt %q", p))
	}
	return strings.Join(parts, " ")
}

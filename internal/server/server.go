package server

import (
	"encoding/json"
	"net/http"

	"github.com/ikraaslaan/localscribe/internal/whisper"
)

// Server LocalScribe REST API uç noktalarını yönetir.
type Server struct {
	Runner *whisper.Runner
	Models *whisper.ModelManager
}

// New yeni bir HTTP API sunucusu oluşturur.
func New(runner *whisper.Runner, models *whisper.ModelManager) *Server {
	return &Server{Runner: runner, Models: models}
}

// RegisterRoutes tüm API yollarını verilen ServeMux üzerine kaydeder.
func (s *Server) RegisterRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/status", s.handleStatus)
	mux.HandleFunc("POST /api/transcribe", s.handleTranscribe)
	mux.HandleFunc("POST /api/compare", s.handleCompare)
	mux.HandleFunc("POST /api/models/download", s.handleModelDownload)
	mux.HandleFunc("GET /api/models/download/status", s.handleModelDownloadStatus)
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}

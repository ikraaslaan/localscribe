package main

import (
	"embed"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"time"

	"github.com/ikraaslaan/localscribe/internal/server"
	"github.com/ikraaslaan/localscribe/internal/whisper"
)

// web klasöründeki tüm statik arayüz dosyaları tek binary içine gömülür.
//go:embed web/* web/js/*
var webFiles embed.FS

func main() {
	port := flag.Int("port", 8080, "HTTP sunucu portu")
	binDir := flag.String("bin", "bin", "whisper.cpp ikili dosyalarının bulunduğu klasör")
	modelsDir := flag.String("models", "models", "GGML model dosyalarının bulunduğu klasör")
	noOpen := flag.Bool("no-open", false, "Başlangıçta tarayıcıyı otomatik açma")
	flag.Parse()

	absBin, _ := filepath.Abs(*binDir)
	absModels, _ := filepath.Abs(*modelsDir)
	_ = os.MkdirAll(absBin, 0o755)
	_ = os.MkdirAll(absModels, 0o755)

	// Model yöneticisi, Whisper çalıştırıcısı ve HTTP API katmanı hazırlanır.
	modelMgr := whisper.NewModelManager(absModels)
	runner := whisper.NewRunner(absBin, modelMgr)
	api := server.New(runner, modelMgr)

	mux := http.NewServeMux()
	api.RegisterRoutes(mux)

	webSub, err := fs.Sub(webFiles, "web")
	if err != nil {
		log.Fatalf("Gömülü web dosyaları okunamadı: %v", err)
	}
	mux.Handle("/", http.FileServer(http.FS(webSub)))

	url := fmt.Sprintf("http://localhost:%d", *port)
	logStartupSummary(url, runner, modelMgr)

	// İstenirse sunucu ayağa kalktıktan kısa süre sonra varsayılan tarayıcı açılır.
	if !*noOpen {
		go func() {
			time.Sleep(600 * time.Millisecond)
			openBrowser(url)
		}()
	}

	addr := fmt.Sprintf(":%d", *port)
	if err := http.ListenAndServe(addr, mux); err != nil {
		log.Fatalf("Sunucu başlatılamadı: %v", err)
	}
}

// logStartupSummary başlangıçta motor ve yüklü model durumunu terminale yazar.
func logStartupSummary(url string, runner *whisper.Runner, models *whisper.ModelManager) {
	log.Printf("LocalScribe çalışıyor: %s", url)

	if binPath, err := runner.FindBinary(); err == nil {
		log.Printf("whisper.cpp motoru hazır: %s", binPath)
	} else {
		log.Printf("UYARI: %v", err)
	}

	installed := 0
	for _, m := range models.ListModels() {
		if m.Installed {
			installed++
		}
	}
	log.Printf("Yüklü model sayısı: %d", installed)
}

// openBrowser işletim sistemine uygun komutla varsayılan tarayıcıyı açar.
func openBrowser(url string) {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", url)
	case "darwin":
		cmd = exec.Command("open", url)
	default:
		cmd = exec.Command("xdg-open", url)
	}
	_ = cmd.Start()
}

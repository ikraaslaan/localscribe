package whisper

import (
	"encoding/binary"
	"fmt"
	"math"
	"os"
	"strings"
)

// readWavDuration 16-bit PCM WAV başlığından toplam ses süresini (saniye) hesaplar.
func readWavDuration(path string) float64 {
	f, err := os.Open(path)
	if err != nil {
		return 0
	}
	defer f.Close()

	header := make([]byte, 44)
	if _, err := f.Read(header); err != nil {
		return 0
	}
	if string(header[0:4]) != "RIFF" || string(header[8:12]) != "WAVE" {
		return 0
	}

	byteRate := binary.LittleEndian.Uint32(header[28:32])
	if byteRate == 0 {
		return 0
	}

	st, err := f.Stat()
	if err != nil || st.Size() <= 44 {
		return 0
	}
	return float64(st.Size()-44) / float64(byteRate)
}

// formatClock saniye cinsinden süreyi arayüz için MM:SS.cc formatına çevirir.
func formatClock(sec float64) string {
	if sec < 0 {
		sec = 0
	}
	mins := int(sec) / 60
	rem := sec - float64(mins*60)
	return fmt.Sprintf("%02d:%05.2f", mins, rem)
}

// formatSRTTime saniyeyi standart SRT altyazı zamanına (HH:MM:SS,mmm) dönüştürür.
func formatSRTTime(sec float64) string {
	if sec < 0 {
		sec = 0
	}
	totalMs := int64(math.Round(sec * 1000))
	hours := totalMs / 3600000
	totalMs %= 3600000
	mins := totalMs / 60000
	totalMs %= 60000
	secs := totalMs / 1000
	ms := totalMs % 1000
	return fmt.Sprintf("%02d:%02d:%02d,%03d", hours, mins, secs, ms)
}

// formatVTTTime saniyeyi WebVTT altyazı zamanına (HH:MM:SS.mmm) dönüştürür.
func formatVTTTime(sec float64) string {
	return strings.ReplaceAll(formatSRTTime(sec), ",", ".")
}

// buildSRT segment listesinden indirilebilir SRT altyazı metni üretir.
func buildSRT(segments []Segment) string {
	var b strings.Builder
	for i, s := range segments {
		fmt.Fprintf(&b, "%d\n%s --> %s\n%s\n\n", i+1, formatSRTTime(s.StartSec), formatSRTTime(s.EndSec), s.Text)
	}
	return strings.TrimSpace(b.String())
}

// buildVTT segment listesinden indirilebilir WebVTT altyazı metni üretir.
func buildVTT(segments []Segment) string {
	var b strings.Builder
	b.WriteString("WEBVTT\n\n")
	for _, s := range segments {
		fmt.Fprintf(&b, "%s --> %s\n%s\n\n", formatVTTTime(s.StartSec), formatVTTTime(s.EndSec), s.Text)
	}
	return strings.TrimSpace(b.String())
}

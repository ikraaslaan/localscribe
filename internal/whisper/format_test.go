package whisper

import (
	"strings"
	"testing"
)

func TestFormatClockAndSubtitles(t *testing.T) {
	if got := formatClock(65.25); got != "01:05.25" {
		t.Fatalf("formatClock(65.25) = %q, beklenen 01:05.25", got)
	}
	if got := formatSRTTime(3661.5); got != "01:01:01,500" {
		t.Fatalf("formatSRTTime(3661.5) = %q, beklenen 01:01:01,500", got)
	}
	if got := formatVTTTime(3661.5); got != "01:01:01.500" {
		t.Fatalf("formatVTTTime(3661.5) = %q, beklenen 01:01:01.500", got)
	}
}

func TestBuildSRTAndVTT(t *testing.T) {
	segs := []Segment{
		{ID: 1, StartSec: 0, EndSec: 2.5, Text: "Merhaba dünya."},
		{ID: 2, StartSec: 2.5, EndSec: 5.0, Text: "LocalScribe test ediliyor."},
	}

	srt := buildSRT(segs)
	if !strings.Contains(srt, "00:00:00,000 --> 00:00:02,500") || !strings.Contains(srt, "Merhaba dünya.") {
		t.Fatalf("SRT çıktısı beklenen biçimde değil:\n%s", srt)
	}

	vtt := buildVTT(segs)
	if !strings.HasPrefix(vtt, "WEBVTT") || !strings.Contains(vtt, "00:00:02.500 --> 00:00:05.000") {
		t.Fatalf("VTT çıktısı beklenen biçimde değil:\n%s", vtt)
	}
}

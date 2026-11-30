# LocalScribe 🎙️

**Go** ve **OpenAI Whisper (`whisper.cpp`)** ile geliştirilmiş, **%100 lokal, ücretsiz ve çevrimdışı** çalışan konuşmadan metne (Speech-to-Text), çeviri ve ses analizi stüdyosu.

Sıfır harici Go bağımlılığı (yalnızca standart kütüphane), veritabanısız sade mimari ve FFmpeg gerektirmeyen tarayıcı içi ses dönüştürme ile tek komutla çalışır.

---

## Öne Çıkan Özellikler

- **⚡ Çok Dilli Transkripsiyon & İngilizce Çeviri:** 99 dilde otomatik dil algılama, kendi dilinde metne dökme (`transcribe`) ve herhangi bir dilden doğrudan İngilizceye çeviri (`translate`).
- **🎙️ Dosya Yükleme & Canlı Mikrofon Kaydı:** MP3, WAV, M4A, OGG, WEBM, MP4 dosyalarını sürükle-bırak ile yükleme veya mikrofondan doğrudan kayıt. Tarayıcı içi Web Audio API tüm sesleri otomatik olarak `16 kHz Mono WAV` formatına dönüştürür (**FFmpeg gerekmez**).
- **⏱️ Etkileşimli Zaman Damgaları & Dışa Aktarma:** Segmentlere tıklayarak ses oynatıcıyı ilgili saniyeye götürme, token güven skorları (`%`) ve tek tıkla `.txt`, `.srt`, `.vtt`, `.json` indirme.
- **📊 Model Karşılaştırma (Benchmark):** Aynı ses kaydını `tiny`, `base`, `small`, `medium` veya `large-v3-turbo` modellerinde sırayla çalıştırarak işlem süresi, Gerçek Zaman Oranı (RTF) ve doğruluk farkını yan yana kıyaslama.
- **🎛️ Parametre Laboratuvarı:** `Initial Prompt` (`--prompt`) ile **İpucusuz vs. İpuçlu (A/B)** karşılaştırma, `Temperature` ve `Greedy vs. Beam Search` testleri.
- **🧠 Canlı Spektrogram & Mimari Görünümü:** Yüklenen sesin dalga formu (Waveform) ve Radix-2 FFT frekans spektrogramı çizimi + Whisper Encoder–Decoder akış özeti.
- **📖 Normal & Okuma Modu + Hafif Geçmiş:** Göz yormayan sıcak kağıt tonlu Okuma Modu ve veritabanı kullanmadan tarayıcı içi (`localStorage`) son işlemler listesi.

---

## Kurulum ve Çalıştırma (Windows)

### Gereksinimler
- [Go 1.22+](https://go.dev/dl/)

### 1. Depoyu Klonlayın
```bash
git clone https://github.com/ikraaslaan/localscribe.git
cd localscribe
```

### 2. Motoru ve Modelleri İndirin (Ücretsiz)
Büyük model dosyaları (`models/*.bin`) ve `whisper.cpp` ikili dosyaları (`bin/`) Git deposuna dahil edilmez. Aşağıdaki betik bunları otomatik olarak indirir:

```powershell
.\scripts\setup.ps1
```

> Varsayılan olarak `whisper-bin-x64.zip` ile `tiny` (~75 MB), `base` (~142 MB) ve `small` (~466 MB) modellerini indirir.
>
> **İsteğe bağlı seçenekler:**
> ```powershell
> .\scripts\setup.ps1 -Models tiny,small   # Sadece seçili modelleri indirir
> .\scripts\setup.ps1 -Cuda                # NVIDIA GPU (CUDA 12) sürümünü indirir
> ```

### 3. Uygulamayı Başlatın
```bash
go run .
```

Sunucu `http://localhost:8080` adresinde başlar ve tarayıcınızı otomatik açar.

```bash
# İsteğe bağlı bayraklar
go run . -port 3000 -no-open

# Tek çalıştırılabilir dosya (.exe) üretmek için
go build -o localscribe.exe .
```

---

## Proje Yapısı

```text
localscribe/
├── main.go                       # Uygulama giriş noktası, gömülü web sunucusu ve tarayıcı açma
├── go.mod                        # Sıfır dış bağımlılıklı Go modülü
├── internal/
│   ├── server/
│   │   ├── server.go             # HTTP sunucu tanımı, rota kaydı ve JSON yardımcıları
│   │   └── handlers.go           # API uç noktaları (/status, /transcribe, /compare, /models)
│   └── whisper/
│       ├── models.go             # Whisper model kataloğu ve Hugging Face indirici
│       ├── runner.go             # whisper-cli çalıştırıcı ve JSON sonuç ayrıştırıcı
│       └── format.go             # WAV süre okuyucu, zaman biçimlendirme, SRT/VTT üretici
├── web/
│   ├── index.html                # 4 sekmeli LocalScribe arayüzü
│   ├── styles.css                # Koyu ve Açık tema değişkenleri
│   └── js/
│       ├── audio.js              # Dosya çözme, mikrofon kaydı ve 16 kHz Mono WAV kodlayıcı
│       ├── visuals.js            # Dalga formu (Waveform) ve Radix-2 FFT spektrogram çizimi
│       ├── history.js            # Tarayıcı içi (localStorage) hafif geçmiş modülü
│       └── app.js                # Ana uygulama akışı, tema ve API yönetimi
└── scripts/
    └── setup.ps1                 # whisper.cpp ve GGML model kurulum betiği
```

---

## API Uç Noktaları

| Metot | Yol | Açıklama |
| :--- | :--- | :--- |
| `GET` | `/api/status` | Motor durumu, yüklü modeller ve sistem bilgisi |
| `POST` | `/api/transcribe` | Tek model ile transkripsiyon veya İngilizceye çeviri |
| `POST` | `/api/compare` | Aynı ses kaydını seçilen birden fazla modelde kıyaslama |
| `POST` | `/api/models/download` | Seçilen GGML modelini Hugging Face'ten arka planda indirme |
| `GET` | `/api/models/download/status` | Devam eden indirme yüzdesi ve durumu |

---

## Kaynaklar & Lisans
- [OpenAI Whisper](https://github.com/openai/whisper)
- [ggml-org/whisper.cpp](https://github.com/ggml-org/whisper.cpp)
- [ggerganov/whisper.cpp (Hugging Face)](https://huggingface.co/ggerganov/whisper.cpp)

Bu proje [MIT Lisansı](LICENSE) altında açık kaynak olarak sunulmaktadır.

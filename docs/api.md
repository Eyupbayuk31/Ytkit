# SaveKit Yerel Servis API Sözleşmesi

- **Taban URL:** `http://127.0.0.1:48721` (yalnızca loopback, `SAVEKIT_PORT` ile değiştirilebilir)
- **WebSocket:** `ws://127.0.0.1:48721/ws?token=<TOKEN>`
- **Kimlik Doğrulama:** `X-SaveKit-Token: <TOKEN>` başlığı.
  - `/api/health` temel sağlık ve sürüm özetini döner; tam sistem/iş/ayar/çerez uç noktaları geçerli token gerektirir.
  - Token ilk kurulumda rastgele üretilir (`secrets.token_urlsafe(32)`) ve `%LOCALAPPDATA%\SaveKit\config.json` içinde saklanır.
- **CORS:** Yalnızca `chrome-extension://<id>`, `moz-extension://<id>` ve `http://127.0.0.1:<port>` origin'lerine izin verilir.
- **URL Güvenliği (SSRF):** Yalnızca `http://` ve `https://` kabul edilir. `localhost`, `127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, `::1`, `fc00::/7`, `fe80::/10` ve `file://` reddedilir (`400 Bad Request`).

---

## 1. Sistem & Sağlık

### `GET /api/health`
Servis durumunu, motor sürümlerini, platform sağlık matrisini ve kuyruk özetini döner.

```json
{
  "status": "ok",
  "service": "savekit",
  "version": "0.1.0",
  "uptimeSeconds": 12.4,
  "engines": {
    "yt_dlp": { "installed": true, "version": "2026.12.13.nightly", "path": "..." },
    "gallery_dl": { "installed": true, "version": "1.29.0", "path": "..." },
    "ffmpeg": { "installed": true, "version": "7.1", "path": "..." },
    "deno": { "installed": true, "version": "2.x", "path": "..." },
    "curl_cffi": { "installed": true, "version": "0.10.x" },
    "yt_dlp_ejs": { "installed": true, "version": "0.x" }
  },
  "platforms": {
    "youtube": { "status": "green", "checkedAt": "2026-12-13T12:00:00Z", "latencyMs": 410, "message": null },
    "tiktok": { "status": "unknown", "checkedAt": null, "latencyMs": null, "message": "Henüz test edilmedi" }
  },
  "queue": {
    "active": 0,
    "queued": 0,
    "paused": false,
    "completed": 0,
    "failed": 0
  }
}
```

### `POST /api/pair/code` (Panel/Yerel) & `POST /api/pair/exchange` (Eklenti)
Eklentinin kurulum sonrası tek kullanımlık 6 haneli kodla token eşleştirmesi yapmasını sağlar.

---

## 2. Medya Bilgisi

### `POST /api/info`
URL için medya metadata'sını motor yönlendirici üzerinden çıkarır.

**İstek:**
```json
{
  "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  "cookiesRef": null,
  "hint": null
}
```

**Yanıt (`200 OK`):**
```json
{
  "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  "platform": "youtube",
  "engine": "yt-dlp",
  "engineAttempts": [
    { "engine": "yt-dlp", "ok": true, "error": null }
  ],
  "mediaType": "video",
  "title": "Örnek Video",
  "uploader": "Kanal Adı",
  "uploadDate": "20261213",
  "duration": 212,
  "thumbnails": [
    { "url": "https://...", "width": 1280, "height": 720 }
  ],
  "formats": [
    {
      "formatId": "137+140",
      "label": "1080p",
      "ext": "mp4",
      "width": 1920,
      "height": 1080,
      "fps": 60,
      "hdr": false,
      "vcodec": "avc1",
      "acodec": "mp4a",
      "codecGroup": "compatible",
      "filesizeApprox": 42150400,
      "hasVideo": true,
      "hasAudio": true,
      "watermarked": false
    }
  ],
  "audioFormats": [
    { "formatId": "251", "ext": "opus", "abr": 160, "filesizeApprox": 4200000 }
  ],
  "subtitles": [
    { "lang": "tr", "name": "Türkçe", "auto": false, "formats": ["srt", "vtt"] }
  ],
  "chapters": [
    { "title": "Giriş", "startTime": 0, "endTime": 35 }
  ],
  "items": [],
  "requiresAuth": false,
  "authReason": null,
  "watermarkWarning": null
}
```

**Hata (`401 / 403` gerektiren içerik):**
`requiresAuth: true`, `authReason: "login_required" | "age_restricted" | "forbidden"`, `domain: "instagram.com"`.

---

## 3. Çerez Köprüsü (Geçici & İzole)

### `POST /api/cookies`
Eklentiden yalnızca ilgili alan adına ait çerezleri alır, kısa ömürlü (`TTL = 300sn`) bir `cookiesRef` döner. Netscape cookie dosyasına yalnızca indirme/info anında yazılır, işlem bitince silinir.

**İstek:**
```json
{
  "domain": "instagram.com",
  "cookies": [
    {
      "domain": ".instagram.com",
      "path": "/",
      "secure": true,
      "httpOnly": true,
      "expirationDate": 1799999999,
      "name": "sessionid",
      "value": "..."
    }
  ]
}
```

**Yanıt:**
```json
{
  "cookiesRef": "ck_9f81a2...",
  "domain": "instagram.com",
  "expiresAt": "2026-12-13T12:20:00Z"
}
```

---

## 4. İndirme & Kuyruk

### `POST /api/download`
Yeni bir indirme işi kuyruğa alır.

**İstek:**
```json
{
  "url": "https://www.youtube.com/watch?v=...",
  "preset": null,
  "options": {
    "mode": "video",
    "quality": "1080p",
    "formatId": null,
    "container": "mp4",
    "codecPreference": "compatible",
    "audioFormat": "mp3",
    "audioBitrate": 320,
    "embedThumbnail": true,
    "embedMetadata": true,
    "subtitles": ["tr"],
    "embedSubtitles": false,
    "subtitleFormat": "srt",
    "clipStart": null,
    "clipEnd": null,
    "sponsorblockAction": "none",
    "slideshowToVideo": false,
    "useArchive": true,
    "playlistRange": null,
    "rateLimitBps": null
  },
  "items": null,
  "cookiesRef": null
}
```

**Yanıt (`202 Accepted`):**
```json
{
  "job": {
    "id": "job_01...",
    "url": "...",
    "platform": "youtube",
    "title": "...",
    "status": "queued",
    "engine": null,
    "progress": 0,
    "stage": "queued",
    "createdAt": "..."
  }
}
```

### `GET /api/jobs`
Aktif, kuyruktaki ve geçmiş işleri listeler (`?status=active|completed|failed|all&platform=...&q=...&limit=50`).

### `POST /api/jobs/{id}/pause`
### `POST /api/jobs/{id}/resume`
### `POST /api/jobs/{id}/cancel`
### `POST /api/jobs/{id}/retry`

### `POST /api/open-folder`
İndirilen dosyanın klasörünü Windows Gezgini'nde dosyayı seçili açar (`explorer /select,<path>`).
```json
{ "jobId": "job_01..." }
```

---

## 5. Ayarlar, İzinler, Güncellemeler & Loglar

### `GET /api/settings` & `PUT /api/settings`
İndirme klasörü, dosya adı şablonu, eş zamanlı indirme sayısı, hız sınırı, otomatik başlatma, platform presetleri, site çerez izinleri, pano izleme ve adaptör sağlık raporları.

### `DELETE /api/permissions` & `DELETE /api/permissions/{domain}`
Tüm site çerez izinlerini veya tek alan adını iptal eder.

### `POST /api/updates/check` & `POST /api/updates/run`
Motor güncelleme kontrolü ve güvenli güncelleme (yedek + smoke test + geri alma).

### `POST /api/health/platforms/run`
Platform sağlık testini manuel tetikler.

### `GET /api/logs`
Dönen servis loglarını (çerezler asla yazılmaz) son `limit` satır olarak döner.

### `POST /api/adapters/report`
Eklenti bir site adaptöründe seçici kırılması tespit ettiğinde panele bildirmek için çağırır.

---

## 6. WebSocket Protokolü (`WS /ws`)

Sunucu aşağıdaki JSON olaylarını yayınlar:

```json
{
  "type": "job.progress",
  "jobId": "job_01...",
  "status": "downloading",
  "stage": "downloading",
  "engine": "yt-dlp",
  "progress": 42.6,
  "downloadedBytes": 18240000,
  "totalBytes": 42800000,
  "speedBps": 6200000,
  "etaSeconds": 4,
  "itemIndex": 1,
  "itemTotal": 1
}
```

Diğer olay türleri: `job.created`, `job.completed`, `job.failed`, `job.cancelled`, `job.paused`, `job.resumed`, `update.status`, `health.updated`, `adapter.warning`, `queue.state`.

package waengine

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"time"

	_ "github.com/mattn/go-sqlite3"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/proto/waHistorySync"
	"go.mau.fi/whatsmeow/store/sqlstore"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
	waLog "go.mau.fi/whatsmeow/util/log"
	"google.golang.org/protobuf/proto"
)

var (
	digitsOnlyRe = regexp.MustCompile(`[^0-9]+`)
	safeExtRe    = regexp.MustCompile(`^\.[a-zA-Z0-9]{1,8}$`)
)

type phoneInfo struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type statusResponse struct {
	Provider    string     `json:"provider"`
	Engine      string     `json:"engine"`
	Status      string     `json:"status"`
	QRString    string     `json:"qrString"`
	PairingCode string     `json:"pairingCode"`
	PhoneInfo   *phoneInfo `json:"phoneInfo"`
	LastError   string     `json:"lastError"`
}

type inboxMessage struct {
	Seq         int64  `json:"seq"`
	EventType   string `json:"eventType"`   // "message" | "history" | "revoke" | "edit"
	MsgID       string `json:"msgId"`
	TargetMsgID string `json:"targetMsgId"`
	Direction   string `json:"direction"`   // "in" | "out"
	Phone       string `json:"phone"`
	JID         string `json:"jid"`
	Name        string `json:"name"`
	Body        string `json:"body"`
	MediaURL    string `json:"mediaUrl"`
	MediaType   string `json:"mediaType"`
	MediaName   string `json:"mediaName"`
	MediaMime   string `json:"mediaMime"`
	IsHistory   bool   `json:"isHistory"`
	Timestamp   int64  `json:"timestamp"`
}

type engineManager struct {
	mu            sync.Mutex
	archiveMu     sync.Mutex
	dataDir       string
	mediaDir      string
	port          int32
	server        *http.Server
	db            *sql.DB
	archiveDB     *sql.DB
	container     *sqlstore.Container
	client        *whatsmeow.Client
	status        string
	qrString      string
	pairingCode   string
	phoneInfo     *phoneInfo
	lastError     string
	inbox         []inboxMessage
	nextSeq       int64
	recentSentIDs map[string]int64
	lidToPN       map[string]string
	nameCache     map[string]string
}

var (
	globalMu sync.Mutex
	mgr      *engineManager
)

func ensureAndroidDNS() {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if _, err := net.DefaultResolver.LookupHost(ctx, "web.whatsapp.com"); err == nil {
		return
	}
	net.DefaultResolver = &net.Resolver{
		PreferGo: true,
		Dial: func(ctx context.Context, network, address string) (net.Conn, error) {
			d := net.Dialer{Timeout: 4 * time.Second}
			conn, err := d.DialContext(ctx, "udp", "8.8.8.8:53")
			if err != nil {
				return d.DialContext(ctx, "udp", "1.1.1.1:53")
			}
			return conn, nil
		},
	}
}

func ensureWritableTempDir(fallbackDir string) {
	if f, err := os.CreateTemp("", ".waengine_tmp_*"); err == nil {
		name := f.Name()
		_ = f.Close()
		_ = os.Remove(name)
		return
	}
	_ = os.Setenv("TMPDIR", fallbackDir)
}

// StartServer starts the embedded local WhatsApp Multi-Device HTTP engine inside Android.
// Returns "" on success, or an error string if binding failed.
func StartServer(dataDir string, port int32) string {
	globalMu.Lock()
	defer globalMu.Unlock()

	if mgr != nil && mgr.server != nil {
		return ""
	}
	if port <= 0 {
		port = 18456
	}
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		return fmt.Sprintf("mkdir dataDir failed: %v", err)
	}
	ensureWritableTempDir(dataDir)
	mediaDir := filepath.Join(dataDir, "media")
	_ = os.MkdirAll(mediaDir, 0o755)

	m := &engineManager{
		dataDir:       dataDir,
		mediaDir:      mediaDir,
		port:          port,
		status:        "disconnected",
		recentSentIDs: make(map[string]int64),
		lidToPN:       make(map[string]string),
		nameCache:     make(map[string]string),
	}

	if err := m.initArchiveDB(); err != nil {
		return fmt.Sprintf("init archive db failed: %v", err)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/wa/health", m.withCORS(m.handleHealth))
	mux.HandleFunc("/wa/status", m.withCORS(m.handleStatus))
	mux.HandleFunc("/wa/pairing-code", m.withCORS(m.handlePairingCode))
	mux.HandleFunc("/wa/connect", m.withCORS(m.handleConnectQR))
	mux.HandleFunc("/wa/disconnect", m.withCORS(m.handleDisconnect))
	mux.HandleFunc("/wa/send", m.withCORS(m.handleSend))
	mux.HandleFunc("/wa/inbox", m.withCORS(m.handleInbox))
	mux.HandleFunc("/wa/media/", m.withCORS(m.handleMedia))
	mux.HandleFunc("/wa/media-restore", m.withCORS(m.handleMediaRestore))

	addr := fmt.Sprintf("127.0.0.1:%d", port)
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		if m.archiveDB != nil {
			_ = m.archiveDB.Close()
		}
		return fmt.Sprintf("listen %s failed: %v", addr, err)
	}

	srv := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
	}
	m.server = srv
	mgr = m

	go func() {
		ensureAndroidDNS()
		_ = m.tryResumeExistingSession()
	}()

	go func() {
		_ = srv.Serve(ln)
	}()

	return ""
}

// StopServer stops the embedded HTTP engine and WhatsApp socket cleanly.
func StopServer() {
	globalMu.Lock()
	defer globalMu.Unlock()
	if mgr == nil {
		return
	}
	mgr.closeClient(false)
	if mgr.server != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = mgr.server.Shutdown(ctx)
		mgr.server = nil
	}
	mgr.archiveMu.Lock()
	if mgr.archiveDB != nil {
		_ = mgr.archiveDB.Close()
		mgr.archiveDB = nil
	}
	mgr.archiveMu.Unlock()
	mgr = nil
}

func (m *engineManager) initArchiveDB() error {
	dbPath := filepath.Join(m.dataDir, "archive.db")
	dsn := "file:" + dbPath + "?_journal_mode=WAL&_busy_timeout=5000&_temp_store=MEMORY"
	adb, err := sql.Open("sqlite3", dsn)
	if err != nil {
		return err
	}
	adb.SetMaxOpenConns(1)
	_, err = adb.Exec(`
		CREATE TABLE IF NOT EXISTS wa_events (
			seq INTEGER PRIMARY KEY AUTOINCREMENT,
			msg_id TEXT DEFAULT '',
			event_type TEXT DEFAULT 'message',
			payload_json TEXT NOT NULL
		);
		CREATE INDEX IF NOT EXISTS idx_wa_events_msg_id ON wa_events(msg_id);
	`)
	if err != nil {
		_ = adb.Close()
		return err
	}
	var maxSeq int64
	_ = adb.QueryRow("SELECT COALESCE(MAX(seq), 0) FROM wa_events").Scan(&maxSeq)
	m.archiveDB = adb
	m.nextSeq = maxSeq
	return nil
}

func (m *engineManager) appendArchiveEvents(eventsList []inboxMessage) {
	if len(eventsList) == 0 {
		return
	}
	m.archiveMu.Lock()
	defer m.archiveMu.Unlock()

	if m.archiveDB == nil {
		m.mu.Lock()
		for _, ev := range eventsList {
			m.nextSeq++
			ev.Seq = m.nextSeq
			m.inbox = append(m.inbox, ev)
		}
		m.mu.Unlock()
		return
	}

	tx, err := m.archiveDB.Begin()
	if err != nil {
		return
	}
	stmt, err := tx.Prepare("INSERT INTO wa_events (msg_id, event_type, payload_json) VALUES (?, ?, ?)")
	if err != nil {
		_ = tx.Rollback()
		return
	}
	defer stmt.Close()

	for _, ev := range eventsList {
		if ev.EventType == "" {
			ev.EventType = "message"
		}
		b, merr := json.Marshal(ev)
		if merr != nil {
			continue
		}
		res, ierr := stmt.Exec(ev.MsgID, ev.EventType, string(b))
		if ierr != nil {
			continue
		}
		seq, _ := res.LastInsertId()
		ev.Seq = seq
		if seq > m.nextSeq {
			m.nextSeq = seq
		}
	}
	_ = tx.Commit()
}

func (m *engineManager) appendArchiveEvent(ev inboxMessage) {
	m.appendArchiveEvents([]inboxMessage{ev})
}

func (m *engineManager) withCORS(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if rec := recover(); rec != nil {
				writeJSON(w, http.StatusInternalServerError, map[string]any{
					"error": fmt.Sprintf("engine panic: %v", rec),
					"stack": string(debug.Stack()),
				})
			}
		}()
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next(w, r)
	}
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func (m *engineManager) statusSnapshot() statusResponse {
	m.mu.Lock()
	defer m.mu.Unlock()
	var pi *phoneInfo
	if m.phoneInfo != nil {
		cp := *m.phoneInfo
		pi = &cp
	}
	return statusResponse{
		Provider:    "baileys",
		Engine:      "whatsmeow-native",
		Status:      m.status,
		QRString:    m.qrString,
		PairingCode: m.pairingCode,
		PhoneInfo:   pi,
		LastError:   m.lastError,
	}
}

func (m *engineManager) openClientLocked() (*whatsmeow.Client, error) {
	if m.client != nil {
		return m.client, nil
	}
	dbPath := filepath.Join(m.dataDir, "whatsmeow.db")
	dsn := "file:" + dbPath + "?_foreign_keys=on&_journal_mode=WAL&_busy_timeout=5000&_temp_store=MEMORY"
	rawDB, err := sql.Open("sqlite3", dsn)
	if err != nil {
		return nil, fmt.Errorf("open sqlite failed: %w", err)
	}
	rawDB.SetMaxOpenConns(1)

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	container := sqlstore.NewWithDB(rawDB, "sqlite3", waLog.Noop)
	if err := container.Upgrade(ctx); err != nil {
		_ = rawDB.Close()
		return nil, fmt.Errorf("upgrade sqlstore failed: %w", err)
	}

	deviceStore, err := container.GetFirstDevice(ctx)
	if err != nil {
		_ = rawDB.Close()
		return nil, fmt.Errorf("get device failed: %w", err)
	}

	cli := whatsmeow.NewClient(deviceStore, waLog.Noop)
	cli.AddEventHandler(m.handleEvent)

	m.db = rawDB
	m.container = container
	m.client = cli
	return cli, nil
}

func (m *engineManager) closeClient(clearAuth bool) {
	m.mu.Lock()
	cli := m.client
	rawDB := m.db
	m.client = nil
	m.container = nil
	m.db = nil
	m.status = "disconnected"
	m.qrString = ""
	m.pairingCode = ""
	m.phoneInfo = nil
	if clearAuth {
		m.lastError = ""
	}
	dataDir := m.dataDir
	m.mu.Unlock()

	if cli != nil {
		if clearAuth && cli.Store != nil && cli.Store.ID != nil {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			_ = cli.Logout(ctx)
			cancel()
		}
		cli.Disconnect()
	}
	if rawDB != nil {
		_ = rawDB.Close()
	}
	if clearAuth {
		for _, suffix := range []string{"", "-wal", "-shm"} {
			_ = os.Remove(filepath.Join(dataDir, "whatsmeow.db"+suffix))
		}
	}
}

func (m *engineManager) tryResumeExistingSession() error {
	dbPath := filepath.Join(m.dataDir, "whatsmeow.db")
	if _, err := os.Stat(dbPath); err != nil {
		return nil
	}
	m.mu.Lock()
	cli, err := m.openClientLocked()
	if err != nil {
		m.mu.Unlock()
		return err
	}
	hasSession := cli.Store != nil && cli.Store.ID != nil
	if hasSession {
		m.status = "connecting"
	}
	m.mu.Unlock()

	if !hasSession {
		return nil
	}
	if err := cli.Connect(); err != nil {
		m.mu.Lock()
		m.status = "disconnected"
		m.lastError = err.Error()
		m.mu.Unlock()
		return err
	}
	return nil
}

func unwrapE2EMessage(msg *waE2E.Message) *waE2E.Message {
	curr := msg
	for i := 0; i < 6 && curr != nil; i++ {
		if w := curr.GetEphemeralMessage(); w != nil && w.GetMessage() != nil {
			curr = w.GetMessage()
		} else if w := curr.GetViewOnceMessage(); w != nil && w.GetMessage() != nil {
			curr = w.GetMessage()
		} else if w := curr.GetViewOnceMessageV2(); w != nil && w.GetMessage() != nil {
			curr = w.GetMessage()
		} else if w := curr.GetViewOnceMessageV2Extension(); w != nil && w.GetMessage() != nil {
			curr = w.GetMessage()
		} else if w := curr.GetDocumentWithCaptionMessage(); w != nil && w.GetMessage() != nil {
			curr = w.GetMessage()
		} else if w := curr.GetEditedMessage(); w != nil && w.GetMessage() != nil {
			curr = w.GetMessage()
		} else {
			break
		}
	}
	return curr
}

func extractTextFromE2E(msg *waE2E.Message) string {
	m := unwrapE2EMessage(msg)
	if m == nil {
		return ""
	}
	if t := strings.TrimSpace(m.GetConversation()); t != "" {
		return t
	}
	if et := m.GetExtendedTextMessage(); et != nil {
		if t := strings.TrimSpace(et.GetText()); t != "" {
			return t
		}
	}
	if img := m.GetImageMessage(); img != nil {
		if t := strings.TrimSpace(img.GetCaption()); t != "" {
			return t
		}
	}
	if vid := m.GetVideoMessage(); vid != nil {
		if t := strings.TrimSpace(vid.GetCaption()); t != "" {
			return t
		}
	}
	if doc := m.GetDocumentMessage(); doc != nil {
		if t := strings.TrimSpace(doc.GetCaption()); t != "" {
			return t
		}
	}
	if aud := m.GetAudioMessage(); aud != nil {
		if t := strings.TrimSpace(aud.GetCaption()); t != "" {
			return t
		}
	}
	if br := m.GetButtonsResponseMessage(); br != nil {
		if t := strings.TrimSpace(br.GetSelectedDisplayText()); t != "" {
			return t
		}
	}
	if lr := m.GetListResponseMessage(); lr != nil {
		if t := strings.TrimSpace(lr.GetTitle()); t != "" {
			return t
		}
	}
	if tr := m.GetTemplateButtonReplyMessage(); tr != nil {
		if t := strings.TrimSpace(tr.GetSelectedDisplayText()); t != "" {
			return t
		}
	}
	return ""
}

func guessMediaExt(mime string, origName string, fallback string) string {
	if origName != "" {
		ext := strings.ToLower(filepath.Ext(origName))
		if safeExtRe.MatchString(ext) {
			return ext
		}
	}
	lm := strings.ToLower(mime)
	switch {
	case strings.Contains(lm, "png"):
		return ".png"
	case strings.Contains(lm, "webp"):
		return ".webp"
	case strings.Contains(lm, "gif"):
		return ".gif"
	case strings.Contains(lm, "jpeg"), strings.Contains(lm, "jpg"):
		return ".jpg"
	case strings.Contains(lm, "mp4"):
		return ".mp4"
	case strings.Contains(lm, "ogg"), strings.Contains(lm, "opus"):
		return ".ogg"
	case strings.Contains(lm, "mpeg"), strings.Contains(lm, "mp3"):
		return ".mp3"
	case strings.Contains(lm, "aac"), strings.Contains(lm, "m4a"):
		return ".m4a"
	case strings.Contains(lm, "pdf"):
		return ".pdf"
	case strings.Contains(lm, "sheet"), strings.Contains(lm, "excel"):
		return ".xlsx"
	case strings.Contains(lm, "word"):
		return ".docx"
	case strings.Contains(lm, "text/plain"):
		return ".txt"
	default:
		return fallback
	}
}

func (m *engineManager) downloadMedia(cli *whatsmeow.Client, msg whatsmeow.DownloadableMessage, mediaType, mime, origName string) string {
	if cli == nil || msg == nil {
		return ""
	}
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	data, err := cli.Download(ctx, msg)
	if err != nil || len(data) == 0 {
		return ""
	}
	fallback := ".bin"
	switch mediaType {
	case "image":
		fallback = ".jpg"
	case "video":
		fallback = ".mp4"
	case "audio":
		fallback = ".ogg"
	case "sticker":
		fallback = ".webp"
	}
	ext := guessMediaExt(mime, origName, fallback)
	fname := fmt.Sprintf("wa_%d%s", time.Now().UnixNano(), ext)
	if writeErr := os.WriteFile(filepath.Join(m.mediaDir, fname), data, 0o644); writeErr != nil {
		return ""
	}
	return fmt.Sprintf("http://127.0.0.1:%d/wa/media/%s", m.port, fname)
}

func isIgnoredChatJID(jid types.JID) bool {
	if jid.User == "" {
		return true
	}
	if jid.Server == types.GroupServer || jid.Server == types.BroadcastServer || jid.Server == types.NewsletterServer {
		return true
	}
	s := jid.String()
	return s == "status@broadcast" || strings.HasSuffix(s, "@g.us") || strings.HasSuffix(s, "@newsletter")
}

func (m *engineManager) resolvePeerIdentity(cli *whatsmeow.Client, chatJID, alt1, alt2 types.JID, isFromMe bool, pushName string) (phone, jidStr, name string) {
	resolved := chatJID.ToNonAD()
	if resolved.Server == types.HiddenUserServer || resolved.Server == types.HostedLIDServer {
		if alt1.User != "" && (alt1.Server == types.DefaultUserServer || alt1.Server == types.HostedServer) {
			resolved = alt1.ToNonAD()
		} else if alt2.User != "" && (alt2.Server == types.DefaultUserServer || alt2.Server == types.HostedServer) {
			resolved = alt2.ToNonAD()
		} else {
			m.mu.Lock()
			cachedPN := m.lidToPN[resolved.String()]
			m.mu.Unlock()
			if cachedPN != "" {
				if parsed, err := types.ParseJID(cachedPN); err == nil && parsed.User != "" {
					resolved = parsed.ToNonAD()
				}
			} else if cli != nil && cli.Store != nil && cli.Store.LIDs != nil {
				ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
				pnJID, err := cli.Store.LIDs.GetPNForLID(ctx, resolved)
				cancel()
				if err == nil && pnJID.User != "" {
					resolved = pnJID.ToNonAD()
					m.mu.Lock()
					m.lidToPN[chatJID.ToNonAD().String()] = resolved.String()
					m.mu.Unlock()
				}
			}
		}
	}

	phone = resolved.User
	jidStr = resolved.String()

	if cli != nil && cli.Store != nil && cli.Store.Contacts != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		if cInfo, err := cli.Store.Contacts.GetContact(ctx, resolved); err == nil && cInfo.Found {
			if cInfo.FullName != "" {
				name = cInfo.FullName
			} else if cInfo.FirstName != "" {
				name = cInfo.FirstName
			} else if cInfo.BusinessName != "" {
				name = cInfo.BusinessName
			} else if cInfo.PushName != "" {
				name = cInfo.PushName
			}
		}
		cancel()
	}

	if name == "" {
		m.mu.Lock()
		if cachedName := m.nameCache[jidStr]; cachedName != "" {
			name = cachedName
		} else if cachedName := m.nameCache[chatJID.ToNonAD().String()]; cachedName != "" {
			name = cachedName
		}
		m.mu.Unlock()
	}

	// Never use pushName from an IsFromMe stanza because WhatsApp puts YOUR own profile name there!
	if name == "" && !isFromMe {
		name = strings.TrimSpace(pushName)
	}
	if name == "" {
		name = phone
	}
	return phone, jidStr, name
}

func extractContentAndMedia(cli *whatsmeow.Client, m *engineManager, msg *waE2E.Message, allowDownload bool) (body, mediaURL, mediaType, mediaName, mediaMime string) {
	unwrapped := unwrapE2EMessage(msg)
	if unwrapped == nil {
		return "", "", "text", "", ""
	}
	body = extractTextFromE2E(unwrapped)
	mediaType = "text"

	if img := unwrapped.GetImageMessage(); img != nil {
		mediaType = "image"
		mediaMime = img.GetMimetype()
		if allowDownload {
			mediaURL = m.downloadMedia(cli, img, "image", mediaMime, "")
		}
		if body == "" && mediaURL == "" {
			body = "[صورة]"
		}
	} else if vid := unwrapped.GetVideoMessage(); vid != nil {
		mediaType = "video"
		mediaMime = vid.GetMimetype()
		if allowDownload {
			mediaURL = m.downloadMedia(cli, vid, "video", mediaMime, "")
		}
		if body == "" {
			body = "[فيديو]"
		}
	} else if aud := unwrapped.GetAudioMessage(); aud != nil {
		mediaType = "audio"
		mediaMime = aud.GetMimetype()
		if allowDownload {
			mediaURL = m.downloadMedia(cli, aud, "audio", mediaMime, "")
		}
		if body == "" {
			if aud.GetPTT() {
				body = "[رسالة صوتية]"
			} else {
				body = "[ملف صوتي]"
			}
		}
	} else if doc := unwrapped.GetDocumentMessage(); doc != nil {
		mediaType = "document"
		mediaMime = doc.GetMimetype()
		mediaName = strings.TrimSpace(doc.GetFileName())
		if mediaName == "" {
			mediaName = strings.TrimSpace(doc.GetTitle())
		}
		if mediaName == "" {
			mediaName = "مستند"
		}
		if allowDownload {
			mediaURL = m.downloadMedia(cli, doc, "document", mediaMime, mediaName)
		}
		if body == "" {
			body = "📎 " + mediaName
		}
	} else if stk := unwrapped.GetStickerMessage(); stk != nil {
		mediaType = "sticker"
		mediaMime = stk.GetMimetype()
		if allowDownload {
			mediaURL = m.downloadMedia(cli, stk, "sticker", mediaMime, "")
		}
		if body == "" {
			body = "[ملصق]"
		}
	} else if c := unwrapped.GetContactMessage(); c != nil {
		dn := strings.TrimSpace(c.GetDisplayName())
		if dn == "" {
			dn = "جهة اتصال"
		}
		if body == "" {
			body = "📇 جهة اتصال: " + dn
		}
	} else if ca := unwrapped.GetContactsArrayMessage(); ca != nil {
		var names []string
		for _, item := range ca.GetContacts() {
			if n := strings.TrimSpace(item.GetDisplayName()); n != "" {
				names = append(names, n)
			}
		}
		if body == "" && len(names) > 0 {
			body = "📇 جهات اتصال: " + strings.Join(names, "، ")
		}
	} else if loc := unwrapped.GetLocationMessage(); loc != nil {
		if body == "" {
			body = fmt.Sprintf("📍 موقع: https://maps.google.com/?q=%v,%v", loc.GetDegreesLatitude(), loc.GetDegreesLongitude())
		}
	}
	return body, mediaURL, mediaType, mediaName, mediaMime
}

func (m *engineManager) handleEvent(evt any) {
	switch v := evt.(type) {
	case *events.PairSuccess:
		m.mu.Lock()
		m.status = "connected"
		m.qrString = ""
		m.pairingCode = ""
		m.lastError = ""
		name := v.BusinessName
		if name == "" {
			name = "واتساب الأعمال"
		}
		m.phoneInfo = &phoneInfo{ID: v.ID.User, Name: name}
		m.mu.Unlock()

	case *events.Connected:
		m.mu.Lock()
		m.status = "connected"
		m.qrString = ""
		m.pairingCode = ""
		m.lastError = ""
		if m.client != nil && m.client.Store != nil && m.client.Store.ID != nil {
			name := m.client.Store.PushName
			if name == "" {
				name = m.client.Store.BusinessName
			}
			if name == "" {
				name = "واتساب الأعمال"
			}
			m.phoneInfo = &phoneInfo{
				ID:   m.client.Store.ID.User,
				Name: name,
			}
		}
		m.mu.Unlock()

	case *events.LoggedOut:
		m.closeClient(true)
		m.mu.Lock()
		m.lastError = "تم تسجيل الخروج من واتساب. يرجى إعادة الربط مجدداً."
		m.mu.Unlock()

	case *events.Message:
		if v == nil || v.Message == nil {
			return
		}
		if v.Info.IsGroup || isIgnoredChatJID(v.Info.Chat) {
			return
		}

		// Handle ProtocolMessage (Revoke / Delete for Everyone or Edit) BEFORE normal message handling
		pm := v.Message.GetProtocolMessage()
		if pm == nil && v.Message.GetEditedMessage() != nil && v.Message.GetEditedMessage().GetMessage() != nil {
			pm = v.Message.GetEditedMessage().GetMessage().GetProtocolMessage()
		}
		if pm != nil {
			targetID := pm.GetKey().GetID()
			if pm.GetType() == waE2E.ProtocolMessage_REVOKE && targetID != "" {
				m.appendArchiveEvent(inboxMessage{
					EventType:   "revoke",
					MsgID:       v.Info.ID,
					TargetMsgID: targetID,
					Timestamp:   v.Info.Timestamp.UnixMilli(),
				})
				return
			}
			if pm.GetType() == waE2E.ProtocolMessage_MESSAGE_EDIT && targetID != "" {
				editedText := extractTextFromE2E(pm.GetEditedMessage())
				if editedText != "" {
					m.appendArchiveEvent(inboxMessage{
						EventType:   "edit",
						MsgID:       v.Info.ID,
						TargetMsgID: targetID,
						Body:        editedText,
						Timestamp:   v.Info.Timestamp.UnixMilli(),
					})
				}
				return
			}
			return
		}

		if v.Info.IsFromMe && v.Info.ID != "" {
			m.mu.Lock()
			_, sentByApp := m.recentSentIDs[v.Info.ID]
			if sentByApp {
				delete(m.recentSentIDs, v.Info.ID)
			}
			m.mu.Unlock()
			if sentByApp {
				return
			}
		}

		m.mu.Lock()
		cli := m.client
		m.mu.Unlock()

		body, mediaURL, mediaType, mediaName, mediaMime := extractContentAndMedia(cli, m, v.Message, true)
		if body == "" && mediaURL == "" {
			return
		}

		phone, jidStr, name := m.resolvePeerIdentity(
			cli,
			v.Info.Chat,
			v.Info.SenderAlt,
			v.Info.RecipientAlt,
			v.Info.IsFromMe,
			v.Info.PushName,
		)

		dir := "in"
		if v.Info.IsFromMe {
			dir = "out"
		}

		m.appendArchiveEvent(inboxMessage{
			EventType: "message",
			MsgID:     v.Info.ID,
			Direction: dir,
			Phone:     phone,
			JID:       jidStr,
			Name:      name,
			Body:      body,
			MediaURL:  mediaURL,
			MediaType: mediaType,
			MediaName: mediaName,
			MediaMime: mediaMime,
			IsHistory: false,
			Timestamp: v.Info.Timestamp.UnixMilli(),
		})

	case *events.HistorySync:
		if v == nil || v.Data == nil {
			return
		}
		m.handleHistorySync(v.Data)
	}
}

func (m *engineManager) handleHistorySync(data *waHistorySync.HistorySync) {
	m.mu.Lock()
	cli := m.client
	for _, mapping := range data.GetPhoneNumberToLidMappings() {
		if mapping.GetLidJID() != "" && mapping.GetPnJID() != "" {
			m.lidToPN[mapping.GetLidJID()] = mapping.GetPnJID()
		}
	}
	for _, ic := range data.GetInlineContacts() {
		if ic.GetLidJID() != "" && ic.GetPnJID() != "" {
			m.lidToPN[ic.GetLidJID()] = ic.GetPnJID()
		}
		name := strings.TrimSpace(ic.GetFullName())
		if name == "" {
			name = strings.TrimSpace(ic.GetFirstName())
		}
		if name != "" {
			if ic.GetPnJID() != "" {
				m.nameCache[ic.GetPnJID()] = name
			}
			if ic.GetLidJID() != "" {
				m.nameCache[ic.GetLidJID()] = name
			}
		}
	}
	for _, pn := range data.GetPushnames() {
		if pn.GetID() != "" && strings.TrimSpace(pn.GetPushname()) != "" {
			if _, ok := m.nameCache[pn.GetID()]; !ok {
				m.nameCache[pn.GetID()] = strings.TrimSpace(pn.GetPushname())
			}
		}
	}
	m.mu.Unlock()

	var batch []inboxMessage
	for _, conv := range data.GetConversations() {
		if conv == nil {
			continue
		}
		rawID := conv.GetID()
		if rawID == "" || strings.HasSuffix(rawID, "@g.us") || rawID == "status@broadcast" || strings.HasSuffix(rawID, "@newsletter") {
			continue
		}
		chatJID, err := types.ParseJID(rawID)
		if err != nil || isIgnoredChatJID(chatJID) {
			continue
		}

		var altPN types.JID
		if conv.GetPnJID() != "" {
			if parsed, perr := types.ParseJID(conv.GetPnJID()); perr == nil {
				altPN = parsed
			}
		}
		convName := strings.TrimSpace(conv.GetName())
		if convName == "" {
			convName = strings.TrimSpace(conv.GetDisplayName())
		}
		phone, jidStr, peerName := m.resolvePeerIdentity(cli, chatJID, altPN, types.JID{}, true, "")
		if convName != "" && (peerName == "" || peerName == phone) {
			peerName = convName
		}

		for _, hm := range conv.GetMessages() {
			if hm == nil || hm.GetMessage() == nil {
				continue
			}
			wm := hm.GetMessage()
			if wm.GetMessage() == nil {
				continue
			}
			key := wm.GetKey()
			msgID := key.GetID()
			tsMs := int64(wm.GetMessageTimestamp()) * 1000
			if tsMs <= 0 {
				tsMs = time.Now().UnixMilli()
			}

			pm := wm.GetMessage().GetProtocolMessage()
			if pm != nil {
				if pm.GetType() == waE2E.ProtocolMessage_REVOKE && pm.GetKey().GetID() != "" {
					batch = append(batch, inboxMessage{
						EventType:   "revoke",
						MsgID:       msgID,
						TargetMsgID: pm.GetKey().GetID(),
						Timestamp:   tsMs,
					})
				} else if pm.GetType() == waE2E.ProtocolMessage_MESSAGE_EDIT && pm.GetKey().GetID() != "" {
					editedText := extractTextFromE2E(pm.GetEditedMessage())
					if editedText != "" {
						batch = append(batch, inboxMessage{
							EventType:   "edit",
							MsgID:       msgID,
							TargetMsgID: pm.GetKey().GetID(),
							Body:        editedText,
							Timestamp:   tsMs,
						})
					}
				}
				continue
			}

			body, _, mediaType, mediaName, mediaMime := extractContentAndMedia(cli, m, wm.GetMessage(), false)
			if body == "" {
				continue
			}
			dir := "in"
			if key.GetFromMe() {
				dir = "out"
			}
			msgPeerName := peerName
			if !key.GetFromMe() && (msgPeerName == "" || msgPeerName == phone) && strings.TrimSpace(wm.GetPushName()) != "" {
				msgPeerName = strings.TrimSpace(wm.GetPushName())
			}

			batch = append(batch, inboxMessage{
				EventType: "history",
				MsgID:     msgID,
				Direction: dir,
				Phone:     phone,
				JID:       jidStr,
				Name:      msgPeerName,
				Body:      body,
				MediaType: mediaType,
				MediaName: mediaName,
				MediaMime: mediaMime,
				IsHistory: true,
				Timestamp: tsMs,
			})
		}
	}

	m.appendArchiveEvents(batch)
}

func (m *engineManager) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":     true,
		"engine": "whatsmeow-native",
	})
}

func (m *engineManager) handleStatus(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, m.statusSnapshot())
}

func formatPairCode(code string) string {
	clean := strings.ReplaceAll(strings.TrimSpace(code), "-", "")
	if len(clean) == 8 {
		return clean[:4] + "-" + clean[4:]
	}
	return code
}

func (m *engineManager) handlePairingCode(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req struct {
		Phone string `json:"phone"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	cleanPhone := digitsOnlyRe.ReplaceAllString(req.Phone, "")
	cleanPhone = strings.TrimLeft(cleanPhone, "0")
	if len(cleanPhone) < 9 {
		writeJSON(w, http.StatusBadRequest, map[string]string{
			"error": "يرجى إدخال رقم واتساب الأعمال كاملاً مع رمز الدولة بدون علامة + أو أصفار في البداية (مثلاً 967771234567)",
		})
		return
	}

	ensureAndroidDNS()

	// Fresh unregistered session for reliable pairing code generation
	m.closeClient(true)

	m.mu.Lock()
	m.status = "connecting"
	m.lastError = ""
	m.qrString = ""
	m.pairingCode = ""
	cli, err := m.openClientLocked()
	m.mu.Unlock()
	if err != nil {
		m.mu.Lock()
		m.status = "disconnected"
		m.lastError = "تعذر تهيئة محرك واتساب: " + err.Error()
		m.mu.Unlock()
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": m.lastError})
		return
	}

	qrChan, err := cli.GetQRChannel(context.Background())
	if err != nil {
		m.mu.Lock()
		m.status = "disconnected"
		m.lastError = "تعذر فتح قناة الربط: " + err.Error()
		m.mu.Unlock()
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": m.lastError})
		return
	}

	if err := cli.Connect(); err != nil {
		m.mu.Lock()
		m.status = "disconnected"
		m.lastError = "تعذر الاتصال بخوادم واتساب — تأكد من توفر الإنترنت: " + err.Error()
		m.mu.Unlock()
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": m.lastError})
		return
	}

	// Wait for the initial QR handshake signal (guarantees WebSocket is ready for PairPhone)
	ready := false
	select {
	case evt, ok := <-qrChan:
		if ok && evt.Event == whatsmeow.QRChannelEventCode {
			ready = true
		} else if ok && evt.Event == whatsmeow.QRChannelEventError && evt.Error != nil {
			m.mu.Lock()
			m.status = "disconnected"
			m.lastError = "تعذر بدء جلسة الربط: " + evt.Error.Error()
			m.mu.Unlock()
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": m.lastError})
			return
		}
	case <-time.After(15 * time.Second):
	}

	// Drain remaining QR events in background so channel never blocks during pairing
	go func() {
		for evt := range qrChan {
			if evt.Event == "success" {
				return
			}
			if evt.Event == "timeout" {
				m.mu.Lock()
				if m.status == "pairing_code_ready" {
					m.status = "disconnected"
					m.pairingCode = ""
					m.lastError = "انتهت صلاحية كود الربط. اضغط «إصدار كود الربط» للحصول على كود جديد."
				}
				m.mu.Unlock()
				return
			}
		}
	}()

	if !ready {
		time.Sleep(1500 * time.Millisecond)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	code, err := cli.PairPhone(ctx, cleanPhone, true, whatsmeow.PairClientChrome, "Chrome (Linux)")
	if err != nil {
		m.mu.Lock()
		m.status = "disconnected"
		m.lastError = "تعذر إصدار كود الربط من واتساب: " + err.Error()
		m.mu.Unlock()
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": m.lastError})
		return
	}

	formatted := formatPairCode(code)
	m.mu.Lock()
	m.pairingCode = formatted
	m.qrString = ""
	m.status = "pairing_code_ready"
	m.lastError = ""
	m.mu.Unlock()

	writeJSON(w, http.StatusOK, m.statusSnapshot())
}

func (m *engineManager) handleConnectQR(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	ensureAndroidDNS()

	m.mu.Lock()
	if m.status == "connected" && m.client != nil && m.client.IsConnected() {
		m.mu.Unlock()
		writeJSON(w, http.StatusOK, m.statusSnapshot())
		return
	}
	m.mu.Unlock()

	m.closeClient(true)

	m.mu.Lock()
	m.status = "connecting"
	m.lastError = ""
	m.qrString = ""
	m.pairingCode = ""
	cli, err := m.openClientLocked()
	m.mu.Unlock()
	if err != nil {
		m.mu.Lock()
		m.status = "disconnected"
		m.lastError = err.Error()
		m.mu.Unlock()
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}

	qrChan, err := cli.GetQRChannel(context.Background())
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	if err := cli.Connect(); err != nil {
		m.mu.Lock()
		m.status = "disconnected"
		m.lastError = "تعذر الاتصال بخوادم واتساب: " + err.Error()
		m.mu.Unlock()
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": m.lastError})
		return
	}

	firstReady := make(chan struct{}, 1)
	go func() {
		sentFirst := false
		for evt := range qrChan {
			switch evt.Event {
			case whatsmeow.QRChannelEventCode:
				m.mu.Lock()
				m.qrString = evt.Code
				m.pairingCode = ""
				m.status = "qr_ready"
				m.lastError = ""
				m.mu.Unlock()
				if !sentFirst {
					sentFirst = true
					select {
					case firstReady <- struct{}{}:
					default:
					}
				}
			case "success":
				return
			case "timeout":
				m.mu.Lock()
				if m.status == "qr_ready" {
					m.status = "disconnected"
					m.qrString = ""
					m.lastError = "انتهت صلاحية رمز QR. اضغط لتوليد رمز جديد."
				}
				m.mu.Unlock()
				return
			case whatsmeow.QRChannelEventError:
				m.mu.Lock()
				m.status = "disconnected"
				if evt.Error != nil {
					m.lastError = evt.Error.Error()
				}
				m.mu.Unlock()
				if !sentFirst {
					sentFirst = true
					select {
					case firstReady <- struct{}{}:
					default:
					}
				}
				return
			}
		}
	}()

	select {
	case <-firstReady:
	case <-time.After(12 * time.Second):
	}
	writeJSON(w, http.StatusOK, m.statusSnapshot())
}

func (m *engineManager) handleDisconnect(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req struct {
		ClearAuth bool `json:"clearAuth"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	m.closeClient(req.ClearAuth)
	writeJSON(w, http.StatusOK, m.statusSnapshot())
}

func (m *engineManager) handleSend(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req struct {
		Phone string `json:"phone"`
		JID   string `json:"jid"`
		Text  string `json:"text"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	text := strings.TrimSpace(req.Text)
	if text == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"delivered": false, "error": "empty text"})
		return
	}

	m.mu.Lock()
	cli := m.client
	connected := m.status == "connected" && cli != nil && cli.IsConnected()
	m.mu.Unlock()

	if !connected {
		writeJSON(w, http.StatusOK, map[string]any{"delivered": false, "channel": "not_connected"})
		return
	}

	var target types.JID
	var err error
	if strings.Contains(req.JID, "@") {
		target, err = types.ParseJID(req.JID)
	}
	if err != nil || target.User == "" {
		clean := digitsOnlyRe.ReplaceAllString(req.Phone, "")
		if len(clean) < 7 {
			writeJSON(w, http.StatusBadRequest, map[string]any{"delivered": false, "error": "invalid phone"})
			return
		}
		target = types.NewJID(clean, types.DefaultUserServer)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	resp, err := cli.SendMessage(ctx, target, &waE2E.Message{
		Conversation: proto.String(text),
	})
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"delivered": false, "channel": "error", "error": err.Error()})
		return
	}
	if resp.ID != "" {
		m.mu.Lock()
		now := time.Now().Unix()
		m.recentSentIDs[resp.ID] = now
		if len(m.recentSentIDs) > 250 {
			for k, ts := range m.recentSentIDs {
				if now-ts > 120 {
					delete(m.recentSentIDs, k)
				}
			}
		}
		m.mu.Unlock()
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"delivered": true,
		"channel":   "whatsmeow",
		"id":        resp.ID,
	})
}

func (m *engineManager) handleInbox(w http.ResponseWriter, r *http.Request) {
	since, _ := strconv.ParseInt(r.URL.Query().Get("since"), 10, 64)
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if limit <= 0 || limit > 500 {
		limit = 200
	}

	m.archiveMu.Lock()
	defer m.archiveMu.Unlock()

	out := []inboxMessage{}
	var maxSeq int64
	hasMore := false

	if m.archiveDB != nil {
		_ = m.archiveDB.QueryRow("SELECT COALESCE(MAX(seq), 0) FROM wa_events").Scan(&maxSeq)
		rows, err := m.archiveDB.Query(
			"SELECT seq, payload_json FROM wa_events WHERE seq > ? ORDER BY seq ASC LIMIT ?",
			since,
			limit+1,
		)
		if err == nil {
			defer rows.Close()
			for rows.Next() {
				var seq int64
				var raw string
				if serr := rows.Scan(&seq, &raw); serr != nil {
					continue
				}
				var ev inboxMessage
				if uerr := json.Unmarshal([]byte(raw), &ev); uerr != nil {
					continue
				}
				ev.Seq = seq
				if len(out) < limit {
					out = append(out, ev)
				} else {
					hasMore = true
				}
			}
		}
	} else {
		m.mu.Lock()
		maxSeq = m.nextSeq
		for _, msg := range m.inbox {
			if msg.Seq > since {
				if len(out) < limit {
					out = append(out, msg)
				} else {
					hasMore = true
					break
				}
			}
		}
		m.mu.Unlock()
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"messages": out,
		"maxSeq":   maxSeq,
		"hasMore":  hasMore,
	})
}

func (m *engineManager) handleMedia(w http.ResponseWriter, r *http.Request) {
	name := filepath.Base(strings.TrimPrefix(r.URL.Path, "/wa/media/"))
	if name == "" || name == "." || name == "/" {
		http.NotFound(w, r)
		return
	}
	http.ServeFile(w, r, filepath.Join(m.mediaDir, name))
}

func (m *engineManager) handleMediaRestore(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 40*1024*1024)
	var req struct {
		Filename string `json:"filename"`
		Base64   string `json:"base64"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid json payload"})
		return
	}
	name := filepath.Base(strings.TrimSpace(req.Filename))
	name = strings.Map(func(c rune) rune {
		if (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '.' || c == '_' || c == '-' {
			return c
		}
		return '_'
	}, name)
	if name == "" || name == "." || name == ".." || name == "/" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid filename"})
		return
	}

	dataStr := strings.TrimSpace(req.Base64)
	if idx := strings.Index(dataStr, ";base64,"); idx >= 0 {
		dataStr = dataStr[idx+8:]
	}
	raw, err := base64.StdEncoding.DecodeString(dataStr)
	if err != nil {
		raw, err = base64.RawStdEncoding.DecodeString(strings.TrimRight(dataStr, "="))
	}
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid base64 payload"})
		return
	}

	if err := os.MkdirAll(m.mediaDir, 0o755); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	targetPath := filepath.Join(m.mediaDir, name)
	if err := os.WriteFile(targetPath, raw, 0o644); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"filename": name,
		"mediaUrl": fmt.Sprintf("http://127.0.0.1:%d/wa/media/%s", m.port, name),
	})
}

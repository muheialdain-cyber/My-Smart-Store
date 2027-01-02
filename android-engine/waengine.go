package waengine

import (
	"context"
	"crypto/subtle"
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
	Provider      string     `json:"provider"`
	Engine        string     `json:"engine"`
	Status        string     `json:"status"`
	StatusLabelAr string     `json:"statusLabelAr"`
	HasSession    bool       `json:"hasSession"`
	QRString      string     `json:"qrString"`
	PairingCode   string     `json:"pairingCode"`
	PhoneInfo     *phoneInfo `json:"phoneInfo"`
	LastError     string     `json:"lastError"`
}

type inboxMessage struct {
	Seq           int64    `json:"seq"`
	EventType     string   `json:"eventType"`   // "message" | "history" | "revoke" | "edit" | "receipt"
	MsgID         string   `json:"msgId"`
	TargetMsgID   string   `json:"targetMsgId"`
	TargetMsgIDs  []string `json:"targetMsgIds,omitempty"`
	ReceiptStatus string   `json:"receiptStatus,omitempty"` // "delivered" | "read" | "failed"
	Direction     string   `json:"direction"`               // "in" | "out"
	IsOwnerManual bool     `json:"isOwnerManual,omitempty"`
	Phone         string   `json:"phone"`
	JID           string   `json:"jid"`
	Name          string   `json:"name"`
	Body          string   `json:"body"`
	MediaURL      string   `json:"mediaUrl"`
	MediaType     string   `json:"mediaType"`
	MediaName     string   `json:"mediaName"`
	MediaMime     string   `json:"mediaMime"`
	IsHistory     bool     `json:"isHistory"`
	BGReplied     bool     `json:"bgReplied,omitempty"`
	NeedsHuman    bool     `json:"needsHuman,omitempty"`
	Timestamp     int64    `json:"timestamp"`
}

type bgAutoReplyConfig struct {
	BotMode        string   `json:"botMode"` // "auto" | "approve" | "manual"
	StoreName      string   `json:"storeName"`
	Greeting       string   `json:"greeting"`
	MutedJIDs      []string `json:"mutedJids"`
	SupplierPhones []string `json:"supplierPhones"`
}

type engineManager struct {
	mu               sync.Mutex
	archiveMu        sync.Mutex
	dataDir          string
	mediaDir         string
	port             int32
	authToken        string
	server           *http.Server
	db               *sql.DB
	archiveDB        *sql.DB
	container        *sqlstore.Container
	client           *whatsmeow.Client
	status           string
	manualDisconnect bool
	stopCh           chan struct{}
	reconnectWakeCh  chan struct{}
	qrString         string
	pairingCode      string
	phoneInfo        *phoneInfo
	lastError        string
	nextSeq          int64
	ackedSeq         int64
	lastInboxPollMs  int64
	bgConfig         bgAutoReplyConfig
	bgLastReplyAt    map[string]int64
	recentSentIDs    map[string]int64
	lidToPN          map[string]string
	nameCache        map[string]string
}

var (
	globalMu sync.Mutex
	mgr      *engineManager
)

func statusArabicLabel(status string) string {
	switch status {
	case "connected":
		return "متصل"
	case "connecting":
		return "جاري الاتصال"
	case "reconnecting":
		return "يعيد الاتصال"
	case "qr_ready":
		return "بانتظار مسح رمز الربط"
	case "pairing_code_ready":
		return "بانتظار إدخال كود الربط"
	case "needs_relink":
		return "يحتاج ربطاً جديداً"
	case "banned_temp":
		return "محظور مؤقتاً"
	case "outdated":
		return "التطبيق قديم"
	default:
		return "غير متصل"
	}
}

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

func isAllowedAppOrigin(origin string) bool {
	if origin == "" {
		return true
	}
	o := strings.ToLower(strings.TrimSpace(origin))
	if o == "https://localhost" || o == "capacitor://localhost" || o == "http://localhost" || o == "http://127.0.0.1" {
		return true
	}
	if strings.HasPrefix(o, "http://localhost:") || strings.HasPrefix(o, "http://127.0.0.1:") || strings.HasPrefix(o, "https://localhost:") {
		return true
	}
	return false
}

// StartServer starts the embedded local WhatsApp Multi-Device HTTP engine inside Android.
// Returns "" on success, or an error string if binding failed.
func StartServer(dataDir string, port int32, authToken string) string {
	globalMu.Lock()
	defer globalMu.Unlock()

	if mgr != nil && mgr.server != nil {
		return ""
	}
	if port <= 0 {
		port = 18457
	}
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		return fmt.Sprintf("mkdir dataDir failed: %v", err)
	}
	ensureWritableTempDir(dataDir)
	mediaDir := filepath.Join(dataDir, "media")
	_ = os.MkdirAll(mediaDir, 0o755)

	m := &engineManager{
		dataDir:         dataDir,
		mediaDir:        mediaDir,
		port:            port,
		authToken:       strings.TrimSpace(authToken),
		status:          "disconnected",
		stopCh:          make(chan struct{}),
		reconnectWakeCh: make(chan struct{}, 1),
		bgLastReplyAt:   make(map[string]int64),
		recentSentIDs:   make(map[string]int64),
		lidToPN:         make(map[string]string),
		nameCache:       make(map[string]string),
	}

	if err := m.initArchiveDB(); err != nil {
		return fmt.Sprintf("init archive db failed: %v", err)
	}
	m.loadBGAutoReplyConfig()

	mux := http.NewServeMux()
	mux.HandleFunc("/wa/health", m.withGuard(false, false, m.handleHealth))
	mux.HandleFunc("/wa/status", m.withGuard(true, false, m.handleStatus))
	mux.HandleFunc("/wa/reconnect", m.withGuard(true, false, m.handleReconnect))
	mux.HandleFunc("/wa/pairing-code", m.withGuard(true, false, m.handlePairingCode))
	mux.HandleFunc("/wa/connect", m.withGuard(true, false, m.handleConnectQR))
	mux.HandleFunc("/wa/disconnect", m.withGuard(true, false, m.handleDisconnect))
	mux.HandleFunc("/wa/send", m.withGuard(true, false, m.handleSend))
	mux.HandleFunc("/wa/auto-reply-config", m.withGuard(true, false, m.handleAutoReplyConfig))
	mux.HandleFunc("/wa/inbox", m.withGuard(true, false, m.handleInbox))
	mux.HandleFunc("/wa/inbox/ack", m.withGuard(true, false, m.handleInboxAck))
	mux.HandleFunc("/wa/media/", m.withGuard(true, true, m.handleMedia))
	mux.HandleFunc("/wa/media-restore", m.withGuard(true, false, m.handleMediaRestore))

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

	go m.reconnectSupervisorLoop()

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
	select {
	case <-mgr.stopCh:
	default:
		close(mgr.stopCh)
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
			dedup_key TEXT DEFAULT '',
			payload_json TEXT NOT NULL
		);
		CREATE INDEX IF NOT EXISTS idx_wa_events_msg_id ON wa_events(msg_id);
		CREATE TABLE IF NOT EXISTS wa_meta (
			key TEXT PRIMARY KEY,
			value TEXT NOT NULL
		);
	`)
	if err != nil {
		_ = adb.Close()
		return err
	}
	// Migrate older archive.db tables that did not yet have dedup_key
	hasDedup := false
	rows, qerr := adb.Query("PRAGMA table_info(wa_events)")
	if qerr == nil {
		for rows.Next() {
			var cid int
			var name, ctype string
			var notnull int
			var dflt sql.NullString
			var pk int
			if err := rows.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk); err == nil && name == "dedup_key" {
				hasDedup = true
			}
		}
		_ = rows.Close()
	}
	if !hasDedup {
		_, _ = adb.Exec("ALTER TABLE wa_events ADD COLUMN dedup_key TEXT DEFAULT '';")
	}
	_, _ = adb.Exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_wa_events_dedup ON wa_events(dedup_key) WHERE dedup_key != '';")

	var maxSeq int64
	_ = adb.QueryRow("SELECT COALESCE(MAX(seq), 0) FROM wa_events").Scan(&maxSeq)
	var ackStr string
	_ = adb.QueryRow("SELECT value FROM wa_meta WHERE key = 'acked_seq'").Scan(&ackStr)
	ackSeq, _ := strconv.ParseInt(ackStr, 10, 64)

	m.archiveDB = adb
	m.nextSeq = maxSeq
	m.ackedSeq = ackSeq
	return nil
}

func computeEventDedupKey(ev inboxMessage) string {
	switch ev.EventType {
	case "", "message", "history":
		if ev.MsgID != "" {
			return "msg:" + ev.MsgID
		}
	case "revoke":
		if ev.TargetMsgID != "" {
			return "revoke:" + ev.TargetMsgID
		}
	case "edit":
		if ev.MsgID != "" {
			return "edit:" + ev.MsgID
		}
	case "receipt":
		if len(ev.TargetMsgIDs) > 0 && ev.ReceiptStatus != "" {
			return "rcpt:" + ev.ReceiptStatus + ":" + strings.Join(ev.TargetMsgIDs, ",")
		}
	}
	return ""
}

func (m *engineManager) appendArchiveEvents(eventsList []inboxMessage) {
	if len(eventsList) == 0 {
		return
	}
	m.archiveMu.Lock()
	defer m.archiveMu.Unlock()

	if m.archiveDB == nil {
		return
	}

	tx, err := m.archiveDB.Begin()
	if err != nil {
		return
	}
	stmt, err := tx.Prepare("INSERT OR IGNORE INTO wa_events (msg_id, event_type, dedup_key, payload_json) VALUES (?, ?, ?, ?)")
	if err != nil {
		_ = tx.Rollback()
		return
	}
	defer stmt.Close()

	for _, ev := range eventsList {
		if ev.EventType == "" {
			ev.EventType = "message"
		}
		dedupKey := computeEventDedupKey(ev)
		b, merr := json.Marshal(ev)
		if merr != nil {
			continue
		}
		res, ierr := stmt.Exec(ev.MsgID, ev.EventType, dedupKey, string(b))
		if ierr != nil {
			continue
		}
		affected, _ := res.RowsAffected()
		if affected == 0 {
			continue
		}
		seq, _ := res.LastInsertId()
		if seq > m.nextSeq {
			m.nextSeq = seq
		}
	}
	_ = tx.Commit()
}

func (m *engineManager) appendArchiveEvent(ev inboxMessage) {
	m.appendArchiveEvents([]inboxMessage{ev})
}

func (m *engineManager) checkAuthToken(r *http.Request, allowQueryToken bool) bool {
	if m.authToken == "" {
		return true
	}
	var candidate string
	authHdr := strings.TrimSpace(r.Header.Get("Authorization"))
	if strings.HasPrefix(strings.ToLower(authHdr), "bearer ") {
		candidate = strings.TrimSpace(authHdr[7:])
	}
	if candidate == "" {
		candidate = strings.TrimSpace(r.Header.Get("X-Engine-Token"))
	}
	if candidate == "" && allowQueryToken {
		candidate = strings.TrimSpace(r.URL.Query().Get("token"))
	}
	if len(candidate) != len(m.authToken) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(candidate), []byte(m.authToken)) == 1
}

func (m *engineManager) withGuard(requireAuth bool, allowQueryToken bool, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if rec := recover(); rec != nil {
				writeJSON(w, http.StatusInternalServerError, map[string]any{
					"error": fmt.Sprintf("engine panic: %v", rec),
					"stack": string(debug.Stack()),
				})
			}
		}()

		origin := strings.TrimSpace(r.Header.Get("Origin"))
		if origin != "" {
			if !isAllowedAppOrigin(origin) {
				writeJSON(w, http.StatusForbidden, map[string]string{"error": "origin not allowed"})
				return
			}
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Vary", "Origin")
		}
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Engine-Token")

		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}

		if requireAuth && !m.checkAuthToken(r, allowQueryToken) {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized engine request"})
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

func (m *engineManager) hasSavedDeviceOnDisk() bool {
	dbPath := filepath.Join(m.dataDir, "whatsmeow.db")
	if _, err := os.Stat(dbPath); err != nil {
		return false
	}
	dsn := "file:" + dbPath + "?mode=ro&_busy_timeout=2000&_temp_store=MEMORY"
	rdb, err := sql.Open("sqlite3", dsn)
	if err != nil {
		return false
	}
	defer rdb.Close()
	var count int
	if err := rdb.QueryRow("SELECT COUNT(*) FROM whatsmeow_device WHERE jid IS NOT NULL AND jid != ''").Scan(&count); err != nil {
		return false
	}
	return count > 0
}

func (m *engineManager) hasSessionLocked() bool {
	if m.client != nil && m.client.Store != nil && m.client.Store.ID != nil {
		return true
	}
	return m.hasSavedDeviceOnDisk()
}

func (m *engineManager) statusSnapshot() statusResponse {
	m.mu.Lock()
	defer m.mu.Unlock()
	var pi *phoneInfo
	if m.phoneInfo != nil {
		cp := *m.phoneInfo
		pi = &cp
	}
	hasSess := m.hasSessionLocked()
	return statusResponse{
		Provider:      "baileys",
		Engine:        "whatsmeow-native",
		Status:        m.status,
		StatusLabelAr: statusArabicLabel(m.status),
		HasSession:    hasSess,
		QRString:      m.qrString,
		PairingCode:   m.pairingCode,
		PhoneInfo:     pi,
		LastError:     m.lastError,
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
	cli.EnableAutoReconnect = true
	cli.InitialAutoReconnect = true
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
	if clearAuth {
		m.phoneInfo = nil
		m.lastError = ""
		m.manualDisconnect = false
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

func (m *engineManager) signalReconnectWake() {
	select {
	case m.reconnectWakeCh <- struct{}{}:
	default:
	}
}

func (m *engineManager) reconnectSupervisorLoop() {
	backoff := 3 * time.Second
	for {
		select {
		case <-m.stopCh:
			return
		case <-m.reconnectWakeCh:
			backoff = 2 * time.Second
		case <-time.After(backoff):
		}

		select {
		case <-m.stopCh:
			return
		default:
		}

		m.mu.Lock()
		manual := m.manualDisconnect
		st := m.status
		cli := m.client
		hasSess := m.hasSessionLocked()
		m.mu.Unlock()

		if manual || !hasSess {
			backoff = 6 * time.Second
			continue
		}
		if st == "needs_relink" || st == "outdated" || st == "banned_temp" || st == "qr_ready" || st == "pairing_code_ready" {
			backoff = 8 * time.Second
			continue
		}
		if cli != nil && cli.IsConnected() {
			backoff = 8 * time.Second
			continue
		}

		ensureAndroidDNS()
		if err := m.tryResumeExistingSession(); err != nil {
			if backoff < 30*time.Second {
				backoff *= 2
				if backoff > 30*time.Second {
					backoff = 30 * time.Second
				}
			}
		} else {
			backoff = 6 * time.Second
		}
	}
}

func (m *engineManager) tryResumeExistingSession() error {
	dbPath := filepath.Join(m.dataDir, "whatsmeow.db")
	if _, err := os.Stat(dbPath); err != nil {
		return nil
	}
	m.mu.Lock()
	if m.manualDisconnect {
		m.mu.Unlock()
		return nil
	}
	cli, err := m.openClientLocked()
	if err != nil {
		m.mu.Unlock()
		return err
	}
	hasSession := cli.Store != nil && cli.Store.ID != nil
	if hasSession && cli.IsConnected() {
		m.status = "connected"
		m.mu.Unlock()
		return nil
	}
	if hasSession {
		if m.status != "reconnecting" {
			m.status = "connecting"
		}
		if m.phoneInfo == nil {
			name := cli.Store.PushName
			if name == "" {
				name = cli.Store.BusinessName
			}
			if name == "" {
				name = "واتساب الأعمال"
			}
			m.phoneInfo = &phoneInfo{ID: cli.Store.ID.User, Name: name}
		}
	}
	m.mu.Unlock()

	if !hasSession {
		return nil
	}
	if err := cli.Connect(); err != nil {
		errLower := strings.ToLower(err.Error())
		if strings.Contains(errLower, "already connected") || strings.Contains(errLower, "already connecting") {
			return nil
		}
		m.mu.Lock()
		m.status = "reconnecting"
		m.lastError = "بانتظار اتصال الشبكة لإعادة الاتصال تلقائياً..."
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

func isLIDServer(server string) bool {
	return server == types.HiddenUserServer || server == types.HostedLIDServer || server == "lid" || server == "hosted.lid"
}

func (m *engineManager) resolvePeerIdentity(cli *whatsmeow.Client, chatJID, alt1, alt2 types.JID, isFromMe bool, pushName string) (phone, jidStr, name string) {
	resolved := chatJID.ToNonAD()
	if isLIDServer(resolved.Server) {
		if alt1.User != "" && !isLIDServer(alt1.Server) && (alt1.Server == types.DefaultUserServer || alt1.Server == types.HostedServer) {
			resolved = alt1.ToNonAD()
		} else if alt2.User != "" && !isLIDServer(alt2.Server) && (alt2.Server == types.DefaultUserServer || alt2.Server == types.HostedServer) {
			resolved = alt2.ToNonAD()
		} else {
			m.mu.Lock()
			cachedPN := m.lidToPN[resolved.String()]
			m.mu.Unlock()
			if cachedPN != "" {
				if parsed, err := types.ParseJID(cachedPN); err == nil && parsed.User != "" && !isLIDServer(parsed.Server) {
					resolved = parsed.ToNonAD()
				}
			} else if cli != nil && cli.Store != nil && cli.Store.LIDs != nil {
				ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
				pnJID, err := cli.Store.LIDs.GetPNForLID(ctx, resolved)
				cancel()
				if err == nil && pnJID.User != "" && !isLIDServer(pnJID.Server) {
					resolved = pnJID.ToNonAD()
					m.mu.Lock()
					m.lidToPN[chatJID.ToNonAD().String()] = resolved.String()
					m.mu.Unlock()
				}
			}
		}
	}

	jidStr = resolved.String()
	// CRITICAL: If LID could not be resolved to a real phone number, NEVER store LID digits as a phone number!
	if isLIDServer(resolved.Server) {
		phone = ""
	} else {
		phone = digitsOnlyRe.ReplaceAllString(resolved.User, "")
	}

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
		if phone != "" {
			name = phone
		} else {
			name = "زبونة واتساب"
		}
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
		// PairSuccess precedes actual session establishment; wait for Connected before marking connected!
		if m.status != "connected" {
			m.status = "connecting"
		}
		m.manualDisconnect = false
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
		m.manualDisconnect = false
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

	case *events.Disconnected:
		m.mu.Lock()
		if m.manualDisconnect {
			m.status = "disconnected"
		} else if m.status != "needs_relink" && m.status != "outdated" && m.status != "banned_temp" {
			m.status = "reconnecting"
			m.lastError = "انقطع الاتصال مؤقتاً — يعيد الاتصال تلقائياً..."
			m.signalReconnectWake()
		}
		m.mu.Unlock()

	case *events.KeepAliveTimeout:
		m.mu.Lock()
		if m.status == "connected" || m.status == "connecting" {
			m.status = "reconnecting"
			m.lastError = "ضعف في اتصال الشبكة — جاري استعادة الاتصال..."
		}
		m.mu.Unlock()

	case *events.KeepAliveRestored:
		m.mu.Lock()
		if m.status == "reconnecting" || m.status == "connecting" {
			m.status = "connected"
			m.lastError = ""
		}
		m.mu.Unlock()

	case *events.StreamReplaced:
		m.mu.Lock()
		m.manualDisconnect = true
		m.status = "disconnected"
		m.lastError = "تم فتح جلسة واتساب من نافذة أخرى. اضغطي «إعادة الاتصال» للمتابعة هنا."
		m.mu.Unlock()

	case *events.ConnectFailure:
		loggedOut := v != nil && (v.Reason.IsLoggedOut() || int(v.Reason) == 401 || int(v.Reason) == 403)
		if loggedOut {
			m.closeClient(true)
			m.mu.Lock()
			m.status = "needs_relink"
			m.lastError = "انتهت صلاحية الجلسة من واتساب — يرجى إعادة الربط."
			m.mu.Unlock()
		} else {
			m.mu.Lock()
			m.status = "needs_relink"
			msg := ""
			if v != nil && v.Message != "" {
				msg = " (" + v.Message + ")"
			}
			m.lastError = "تعذر إتمام مصادقة واتساب" + msg + " — يرجى إعادة الاتصال أو الربط."
			m.mu.Unlock()
		}

	case *events.ClientOutdated:
		m.mu.Lock()
		m.manualDisconnect = true
		m.status = "outdated"
		m.lastError = "إصدار بروتوكول واتساب قديم ويحتاج تحديث التطبيق."
		m.mu.Unlock()

	case *events.TemporaryBan:
		m.mu.Lock()
		m.manualDisconnect = true
		m.status = "banned_temp"
		waitHint := ""
		if v != nil && v.Expire > 0 {
			mins := int(v.Expire.Minutes())
			if mins > 0 {
				waitHint = fmt.Sprintf(" (لمدة %d دقيقة تقريباً)", mins)
			}
		}
		m.lastError = "حساب واتساب محظور مؤقتاً" + waitHint + " — يرجى الانتظار قبل إعادة المحاولة."
		m.mu.Unlock()

	case *events.LoggedOut:
		m.closeClient(true)
		m.mu.Lock()
		m.status = "needs_relink"
		m.lastError = "تم تسجيل الخروج من واتساب. يرجى إعادة الربط مجدداً."
		m.mu.Unlock()

	case *events.Receipt:
		if v == nil || len(v.MessageIDs) == 0 || v.IsGroup || isIgnoredChatJID(v.Chat) {
			return
		}
		// Ignore self-echo receipts from our own companion devices
		if v.Type == types.ReceiptTypeSender || v.Type == types.ReceiptTypeReadSelf || v.Type == types.ReceiptTypePlayedSelf || v.Type == types.ReceiptTypeHistorySync || v.Type == types.ReceiptTypeRetry || v.Type == types.ReceiptTypePeerMsg || v.Type == types.ReceiptTypeInactive {
			return
		}
		var receiptStatus string
		switch v.Type {
		case types.ReceiptTypeDelivered:
			if v.IsFromMe {
				return
			}
			receiptStatus = "delivered"
		case types.ReceiptTypeRead, types.ReceiptTypePlayed:
			if v.IsFromMe {
				return
			}
			receiptStatus = "read"
		case types.ReceiptTypeServerError:
			receiptStatus = "failed"
		default:
			return
		}
		ids := make([]string, 0, len(v.MessageIDs))
		for _, id := range v.MessageIDs {
			if string(id) != "" {
				ids = append(ids, string(id))
			}
		}
		if len(ids) == 0 {
			return
		}
		m.appendArchiveEvent(inboxMessage{
			EventType:     "receipt",
			TargetMsgIDs:  ids,
			ReceiptStatus: receiptStatus,
			Timestamp:     v.Timestamp.UnixMilli(),
		})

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
		isOwnerManual := false
		if v.Info.IsFromMe {
			dir = "out"
			isOwnerManual = true
		}

		bgReplied := false
		bgNeedsHuman := false
		if dir == "in" && !isOwnerManual && strings.TrimSpace(body) != "" {
			bgReplied, bgNeedsHuman = m.maybeSendBackgroundAutoReply(cli, v.Info.Chat, phone, jidStr, name, body)
		}

		m.appendArchiveEvent(inboxMessage{
			EventType:     "message",
			MsgID:         v.Info.ID,
			Direction:     dir,
			IsOwnerManual: isOwnerManual,
			Phone:         phone,
			JID:           jidStr,
			Name:          name,
			Body:          body,
			MediaURL:      mediaURL,
			MediaType:     mediaType,
			MediaName:     mediaName,
			MediaMime:     mediaMime,
			IsHistory:     false,
			BGReplied:     bgReplied,
			NeedsHuman:    bgNeedsHuman,
			Timestamp:     v.Info.Timestamp.UnixMilli(),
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
		if convName != "" && (peerName == "" || peerName == phone || peerName == "زبونة واتساب") {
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
			if !key.GetFromMe() && (msgPeerName == "" || msgPeerName == phone || msgPeerName == "زبونة واتساب") && strings.TrimSpace(wm.GetPushName()) != "" {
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
		"port":   m.port,
	})
}

func (m *engineManager) handleStatus(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, m.statusSnapshot())
}

func (m *engineManager) handleReconnect(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	ensureAndroidDNS()

	m.mu.Lock()
	hasSess := m.hasSessionLocked()
	if !hasSess {
		m.mu.Unlock()
		writeJSON(w, http.StatusBadRequest, map[string]string{
			"error": "لا توجد جلسة واتساب محفوظة لإعادة الاتصال — يرجى الربط أولاً.",
		})
		return
	}
	m.manualDisconnect = false
	m.lastError = ""
	m.mu.Unlock()

	_ = m.tryResumeExistingSession()
	m.signalReconnectWake()

	// Give quick handshake up to 2.5s to transition to connected if network is warm
	deadline := time.Now().Add(2500 * time.Millisecond)
	for time.Now().Before(deadline) {
		snap := m.statusSnapshot()
		if snap.Status == "connected" {
			break
		}
		time.Sleep(150 * time.Millisecond)
	}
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
		Phone          string `json:"phone"`
		ReplaceSession bool   `json:"replaceSession"`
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

	m.mu.Lock()
	hasSess := m.hasSessionLocked()
	m.mu.Unlock()
	if hasSess && !req.ReplaceSession {
		writeJSON(w, http.StatusConflict, map[string]string{
			"error": "توجد جلسة واتساب محفوظة بالفعل. اضغطي «إعادة الاتصال» لاستعادتها، أو اختاري «تغيير الرقم» بعد التأكيد.",
		})
		return
	}

	ensureAndroidDNS()

	// Only cleared when no session exists or user explicitly confirmed ReplaceSession
	m.closeClient(true)

	m.mu.Lock()
	m.manualDisconnect = false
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
	var req struct {
		ReplaceSession bool `json:"replaceSession"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)

	ensureAndroidDNS()

	m.mu.Lock()
	if m.status == "connected" && m.client != nil && m.client.IsConnected() && !req.ReplaceSession {
		m.mu.Unlock()
		writeJSON(w, http.StatusOK, m.statusSnapshot())
		return
	}
	hasSess := m.hasSessionLocked()
	m.mu.Unlock()

	// Preserve existing session unless ReplaceSession was explicitly requested!
	if hasSess && !req.ReplaceSession {
		m.handleReconnect(w, r)
		return
	}

	m.closeClient(true)

	m.mu.Lock()
	m.manualDisconnect = false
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
	m.mu.Lock()
	m.manualDisconnect = !req.ClearAuth
	m.mu.Unlock()
	m.closeClient(req.ClearAuth)
	writeJSON(w, http.StatusOK, m.statusSnapshot())
}

func (m *engineManager) handleSend(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 20*1024*1024)
	var req struct {
		Phone       string `json:"phone"`
		JID         string `json:"jid"`
		Text        string `json:"text"`
		ImageBase64 string `json:"imageBase64"`
		ImageMime   string `json:"imageMime"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	text := strings.TrimSpace(req.Text)
	imgDataStr := strings.TrimSpace(req.ImageBase64)
	if text == "" && imgDataStr == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"delivered": false, "status": "failed", "error": "empty message"})
		return
	}

	m.mu.Lock()
	cli := m.client
	connected := m.status == "connected" && cli != nil && cli.IsConnected()
	m.mu.Unlock()

	if !connected {
		writeJSON(w, http.StatusOK, map[string]any{"delivered": false, "status": "failed", "channel": "not_connected", "error": "واتساب غير متصل حالياً"})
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
			writeJSON(w, http.StatusBadRequest, map[string]any{"delivered": false, "status": "failed", "error": "invalid phone"})
			return
		}
		target = types.NewJID(clean, types.DefaultUserServer)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()

	var msgProto *waE2E.Message
	if imgDataStr != "" {
		if idx := strings.Index(imgDataStr, ";base64,"); idx >= 0 {
			imgDataStr = imgDataStr[idx+8:]
		}
		rawBytes, decErr := base64.StdEncoding.DecodeString(imgDataStr)
		if decErr != nil {
			rawBytes, decErr = base64.RawStdEncoding.DecodeString(strings.TrimRight(imgDataStr, "="))
		}
		if decErr != nil || len(rawBytes) == 0 {
			writeJSON(w, http.StatusBadRequest, map[string]any{"delivered": false, "status": "failed", "error": "invalid image base64"})
			return
		}
		upResp, upErr := cli.Upload(ctx, rawBytes, whatsmeow.MediaImage)
		if upErr != nil {
			writeJSON(w, http.StatusOK, map[string]any{"delivered": false, "status": "failed", "channel": "error", "error": upErr.Error()})
			return
		}
		mime := strings.TrimSpace(req.ImageMime)
		if mime == "" {
			mime = "image/png"
		}
		msgProto = &waE2E.Message{
			ImageMessage: &waE2E.ImageMessage{
				URL:           proto.String(upResp.URL),
				DirectPath:    proto.String(upResp.DirectPath),
				MediaKey:      upResp.MediaKey,
				Mimetype:      proto.String(mime),
				FileEncSHA256: upResp.FileEncSHA256,
				FileSHA256:    upResp.FileSHA256,
				FileLength:    proto.Uint64(upResp.FileLength),
				Caption:       proto.String(text),
			},
		}
	} else {
		msgProto = &waE2E.Message{
			Conversation: proto.String(text),
		}
	}

	resp, err := cli.SendMessage(ctx, target, msgProto)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"delivered": false, "status": "failed", "channel": "error", "error": err.Error()})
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
		"status":    "sent",
		"channel":   "whatsmeow",
		"id":        resp.ID,
	})
}

func (m *engineManager) handleInbox(w http.ResponseWriter, r *http.Request) {
	sinceParam := strings.TrimSpace(r.URL.Query().Get("since"))
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if limit <= 0 || limit > 500 {
		limit = 200
	}

	m.mu.Lock()
	m.lastInboxPollMs = time.Now().UnixMilli()
	m.mu.Unlock()

	m.archiveMu.Lock()
	defer m.archiveMu.Unlock()

	since := m.ackedSeq
	if sinceParam != "" {
		if parsed, err := strconv.ParseInt(sinceParam, 10, 64); err == nil && parsed >= 0 {
			since = parsed
		}
	}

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
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"messages": out,
		"maxSeq":   maxSeq,
		"ackedSeq": m.ackedSeq,
		"hasMore":  hasMore,
	})
}

func (m *engineManager) handleInboxAck(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req struct {
		Seq int64 `json:"seq"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Seq < 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid seq"})
		return
	}
	m.archiveMu.Lock()
	defer m.archiveMu.Unlock()
	if req.Seq > m.ackedSeq {
		m.ackedSeq = req.Seq
		if m.archiveDB != nil {
			_, _ = m.archiveDB.Exec(
				"INSERT INTO wa_meta (key, value) VALUES ('acked_seq', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
				strconv.FormatInt(m.ackedSeq, 10),
			)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"ackedSeq": m.ackedSeq,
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

func (m *engineManager) loadBGAutoReplyConfig() {
	m.archiveMu.Lock()
	defer m.archiveMu.Unlock()
	if m.archiveDB == nil {
		return
	}
	var raw string
	if err := m.archiveDB.QueryRow("SELECT value FROM wa_meta WHERE key = 'bg_auto_reply_config'").Scan(&raw); err == nil && raw != "" {
		var cfg bgAutoReplyConfig
		if json.Unmarshal([]byte(raw), &cfg) == nil {
			m.mu.Lock()
			m.bgConfig = cfg
			m.mu.Unlock()
		}
	}
}

func (m *engineManager) handleAutoReplyConfig(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		m.mu.Lock()
		cfg := m.bgConfig
		lastPoll := m.lastInboxPollMs
		m.mu.Unlock()
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":              true,
			"config":          cfg,
			"lastInboxPollMs": lastPoll,
			"backgroundReady": cfg.BotMode == "auto",
		})
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var cfg bgAutoReplyConfig
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256*1024)).Decode(&cfg); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid config payload"})
		return
	}
	if cfg.BotMode != "auto" && cfg.BotMode != "approve" && cfg.BotMode != "manual" {
		cfg.BotMode = "approve"
	}
	if strings.TrimSpace(cfg.StoreName) == "" {
		cfg.StoreName = "متجري الذكي"
	}

	m.mu.Lock()
	m.bgConfig = cfg
	m.mu.Unlock()

	if b, err := json.Marshal(cfg); err == nil {
		m.archiveMu.Lock()
		if m.archiveDB != nil {
			_, _ = m.archiveDB.Exec(
				"INSERT INTO wa_meta (key, value) VALUES ('bg_auto_reply_config', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
				string(b),
			)
		}
		m.archiveMu.Unlock()
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":              true,
		"backgroundReady": cfg.BotMode == "auto",
	})
}

func normalizeArSimple(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	replacer := strings.NewReplacer(
		"أ", "ا", "إ", "ا", "آ", "ا",
		"ة", "ه", "ى", "ي", "ؤ", "و", "ئ", "ي",
		"ـ", "",
	)
	return replacer.Replace(s)
}

func evaluateBackgroundAutoReplyText(cfg bgAutoReplyConfig, body string) (reply string, needsHuman bool) {
	norm := normalizeArSimple(body)
	if norm == "" {
		return "", false
	}
	store := strings.TrimSpace(cfg.StoreName)
	if store == "" {
		store = "متجري الذكي"
	}

	// 1) Human handoff keywords -> stop bot & alert owner!
	handoffKeys := []string{"كلميني", "اكلم الموظفه", "صاحبه المتجر", "حوليني", "شكوي", "مشكله في الطلب", "قطعه ناقصه", "وصلني غلط"}
	for _, k := range handoffKeys {
		if strings.Contains(norm, k) {
			return fmt.Sprintf("أبشري يا غالية 🌸 تم تحويل محادثتك مباشرة إلى صاحبة *%s*، وأوقفنا الرد الآلي هنا لترد عليكِ بنفسها في أقرب وقت ✨", store), true
		}
	}

	// 2) Negation / refusal -> acknowledge politely without confirming anything
	negKeys := []string{"ما اريد", "مااريد", "مو حلو", "مش مناسب", "غالي", "كنسل", "الغي", "لا شكرا", "بطلت"}
	for _, k := range negKeys {
		if strings.Contains(norm, k) {
			return fmt.Sprintf("ولا يهمك يا غالية 🌸 ما أضفنا أي شيء لسلتك. إذا حابة خيار آخر من *%s* أرسلي لنا بأي وقت ✨", store), false
		}
	}

	// 3) Avoid mutating orders/balances while WebView DB is asleep — queue confirmations & balance lookups for WebView sync
	skipKeys := []string{"اعتمد", "ضيفي", "سجلي", "احجزي", "اطلبي", "حسابي", "فاتورت", "كم علي", "المتبقي", "وين طلب", "حاله الطلب"}
	for _, k := range skipKeys {
		if strings.Contains(norm, k) {
			return "", false
		}
	}

	// 4) Safe greeting / first inquiry reply when screen is locked
	greeting := strings.TrimSpace(cfg.Greeting)
	if greeting == "" {
		greeting = fmt.Sprintf("أهلاً بكِ يا غالية في *%s* 🌸 وصلت رسالتك وسيتم الرد عليكِ بالتسعير والتفاصيل خلال لحظات ✨", store)
	}
	return greeting, false
}

func (m *engineManager) maybeSendBackgroundAutoReply(cli *whatsmeow.Client, chatJID types.JID, phone, jidStr, name, body string) (bool, bool) {
	if cli == nil || !cli.IsConnected() {
		return false, false
	}

	nowMs := time.Now().UnixMilli()
	m.mu.Lock()
	cfg := m.bgConfig
	lastPoll := m.lastInboxPollMs
	if m.bgLastReplyAt == nil {
		m.bgLastReplyAt = make(map[string]int64)
	}
	// Only fire native background auto-reply when botMode=="auto" AND WebView has been inactive >15s (screen locked / backgrounded)
	if cfg.BotMode != "auto" || (lastPoll > 0 && nowMs-lastPoll < 15000) {
		m.mu.Unlock()
		return false, false
	}
	senderKey := jidStr
	if senderKey == "" {
		senderKey = phone
	}
	for _, mj := range cfg.MutedJIDs {
		if mj != "" && (mj == jidStr || mj == phone) {
			m.mu.Unlock()
			return false, false
		}
	}
	for _, sp := range cfg.SupplierPhones {
		if sp != "" && sp == phone {
			m.mu.Unlock()
			return false, false
		}
	}
	if prevTs, ok := m.bgLastReplyAt[senderKey]; ok && nowMs-prevTs < 10*60*1000 {
		m.mu.Unlock()
		return false, false
	}
	replyText, needsHuman := evaluateBackgroundAutoReplyText(cfg, body)
	if replyText == "" {
		m.mu.Unlock()
		return false, false
	}
	m.bgLastReplyAt[senderKey] = nowMs
	if needsHuman {
		m.bgConfig.MutedJIDs = append(m.bgConfig.MutedJIDs, senderKey)
	}
	m.mu.Unlock()

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	resp, err := cli.SendMessage(ctx, chatJID, &waE2E.Message{Conversation: proto.String(replyText)})
	if err != nil {
		return false, needsHuman
	}

	m.mu.Lock()
	m.recentSentIDs[resp.ID] = time.Now().UnixMilli()
	m.mu.Unlock()

	m.appendArchiveEvent(inboxMessage{
		EventType: "message",
		MsgID:     resp.ID,
		Direction: "out",
		Phone:     phone,
		JID:       jidStr,
		Name:      name,
		Body:      replyText,
		MediaType: "text",
		BGReplied: true,
		Timestamp: time.Now().UnixMilli(),
	})
	return true, needsHuman
}


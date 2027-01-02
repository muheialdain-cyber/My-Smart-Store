package waengine

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"go.mau.fi/whatsmeow/proto/waCommon"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/proto/waHistorySync"
	"go.mau.fi/whatsmeow/proto/waWeb"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
	"google.golang.org/protobuf/proto"
)

func authedReq(t *testing.T, method, url, token, origin, body string) *http.Response {
	t.Helper()
	var reader *bytes.Buffer
	if body != "" {
		reader = bytes.NewBufferString(body)
	} else {
		reader = bytes.NewBuffer(nil)
	}
	req, err := http.NewRequest(method, url, reader)
	if err != nil {
		t.Fatalf("NewRequest failed: %v", err)
	}
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if origin != "" {
		req.Header.Set("Origin", origin)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("HTTP %s %s failed: %v", method, url, err)
	}
	return resp
}

func TestEngineHealthAuthCORSAndConnectQR(t *testing.T) {
	dir := t.TempDir()
	token := "test-secret-token-200"
	if errMsg := StartServer(dir, 18459, token); errMsg != "" {
		t.Fatalf("StartServer failed: %s", errMsg)
	}
	defer StopServer()

	// 1. Health endpoint works locally
	resp, err := http.Get("http://127.0.0.1:18459/wa/health")
	if err != nil {
		t.Fatalf("health GET failed: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Fatalf("expected 200 from /wa/health, got %d", resp.StatusCode)
	}

	// 2. Unauthenticated /wa/status must return 401
	unauth := authedReq(t, http.MethodGet, "http://127.0.0.1:18459/wa/status", "", "", "")
	unauth.Body.Close()
	if unauth.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d", unauth.StatusCode)
	}

	// 3. Disallowed foreign Origin must return 403 even with token
	badOrigin := authedReq(t, http.MethodGet, "http://127.0.0.1:18459/wa/status", token, "https://evil.example.com", "")
	badOrigin.Body.Close()
	if badOrigin.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for foreign Origin, got %d", badOrigin.StatusCode)
	}

	// 4. Allowed Capacitor WebView Origin + Bearer token succeeds
	goodOrigin := authedReq(t, http.MethodGet, "http://127.0.0.1:18459/wa/status", token, "https://localhost", "")
	if goodOrigin.Header.Get("Access-Control-Allow-Origin") != "https://localhost" {
		t.Fatalf("expected CORS header for https://localhost, got %q", goodOrigin.Header.Get("Access-Control-Allow-Origin"))
	}
	goodOrigin.Body.Close()
	if goodOrigin.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for allowed Origin + token, got %d", goodOrigin.StatusCode)
	}

	// 5. Connect QR live handshake
	cResp := authedReq(t, http.MethodPost, "http://127.0.0.1:18459/wa/connect", token, "https://localhost", `{}`)
	defer cResp.Body.Close()
	var body map[string]any
	_ = json.NewDecoder(cResp.Body).Decode(&body)
	t.Logf("connect status=%d body=%+v", cResp.StatusCode, body)
	if cResp.StatusCode != 200 {
		t.Fatalf("expected 200 from /wa/connect, got %d: %+v", cResp.StatusCode, body)
	}
	if body["status"] != "qr_ready" {
		t.Fatalf("expected qr_ready, got %v (lastError=%v)", body["status"], body["lastError"])
	}
}

func TestArchivePersistenceRevokeEditHistoryAndProtectedMedia(t *testing.T) {
	dir := t.TempDir()
	token := "archive-token-999"
	if errMsg := StartServer(dir, 18460, token); errMsg != "" {
		t.Fatalf("StartServer failed: %s", errMsg)
	}

	chatJID := types.NewJID("967771112233", types.DefaultUserServer)

	// 1. Incoming customer text
	mgr.handleEvent(&events.Message{
		Info: types.MessageInfo{
			MessageSource: types.MessageSource{Chat: chatJID, Sender: chatJID, IsFromMe: false},
			ID:            "MSG_IN_1",
			PushName:      "هند",
			Timestamp:     time.Unix(1700000010, 0),
		},
		Message: &waE2E.Message{Conversation: proto.String("كم سعر هذا الفستان؟")},
	})

	// 2. Outgoing owner reply from phone (PushName must NOT overwrite customer name + IsOwnerManual=true!)
	mgr.handleEvent(&events.Message{
		Info: types.MessageInfo{
			MessageSource: types.MessageSource{Chat: chatJID, Sender: chatJID, IsFromMe: true},
			ID:            "MSG_OUT_1",
			PushName:      "StoreOwner",
			Timestamp:     time.Unix(1700000020, 0),
		},
		Message: &waE2E.Message{Conversation: proto.String("أهلاً بكِ السعر 65 ر.س")},
	})

	// 3. Edit & Revoke protocol messages
	mgr.handleEvent(&events.Message{
		Info: types.MessageInfo{
			MessageSource: types.MessageSource{Chat: chatJID, Sender: chatJID, IsFromMe: false},
			ID:            "MSG_PROTO_EDIT",
			Timestamp:     time.Unix(1700000030, 0),
		},
		Message: &waE2E.Message{
			ProtocolMessage: &waE2E.ProtocolMessage{
				Key:  &waCommon.MessageKey{ID: proto.String("MSG_IN_1")},
				Type: waE2E.ProtocolMessage_MESSAGE_EDIT.Enum(),
				EditedMessage: &waE2E.Message{
					Conversation: proto.String("كم سعر هذا الفستان مقاس M؟"),
				},
			},
		},
	})
	mgr.handleEvent(&events.Message{
		Info: types.MessageInfo{
			MessageSource: types.MessageSource{Chat: chatJID, Sender: chatJID, IsFromMe: false},
			ID:            "MSG_PROTO_REVOKE",
			Timestamp:     time.Unix(1700000040, 0),
		},
		Message: &waE2E.Message{
			ProtocolMessage: &waE2E.ProtocolMessage{
				Key:  &waCommon.MessageKey{ID: proto.String("MSG_IN_1")},
				Type: waE2E.ProtocolMessage_REVOKE.Enum(),
			},
		},
	})

	// 4. HistorySync batch with LID mapping
	mgr.handleEvent(&events.HistorySync{
		Data: &waHistorySync.HistorySync{
			PhoneNumberToLidMappings: []*waHistorySync.PhoneNumberToLIDMapping{
				{LidJID: proto.String("1122334455@lid"), PnJID: proto.String("967779998877@s.whatsapp.net")},
			},
			Conversations: []*waHistorySync.Conversation{
				{
					ID:          proto.String("1122334455@lid"),
					DisplayName: proto.String("مؤسسة الهدايا التجارية"),
					Messages: []*waHistorySync.HistorySyncMsg{
						{
							Message: &waWeb.WebMessageInfo{
								Key: &waCommon.MessageKey{
									ID:     proto.String("HIST_1"),
									FromMe: proto.Bool(false),
								},
								MessageTimestamp: proto.Uint64(1699990000),
								Message:          &waE2E.Message{Conversation: proto.String("وصلت بضاعة أدوات منزلية جديدة")},
							},
						},
					},
				},
			},
		},
	})

	resp := authedReq(t, http.MethodGet, "http://127.0.0.1:18460/wa/inbox?since=0&limit=3", token, "", "")
	var page1 struct {
		Messages []inboxMessage `json:"messages"`
		MaxSeq   int64          `json:"maxSeq"`
		HasMore  bool           `json:"hasMore"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&page1)
	resp.Body.Close()

	if len(page1.Messages) != 3 || !page1.HasMore || page1.MaxSeq != 5 {
		t.Fatalf("unexpected page1: len=%d hasMore=%v maxSeq=%d", len(page1.Messages), page1.HasMore, page1.MaxSeq)
	}
	if page1.Messages[1].Direction != "out" || !page1.Messages[1].IsOwnerManual || page1.Messages[1].Name == "StoreOwner" {
		t.Fatalf("outgoing message failed direction/IsOwnerManual or leaked PushName: %+v", page1.Messages[1])
	}
	if page1.Messages[2].EventType != "edit" || page1.Messages[2].TargetMsgID != "MSG_IN_1" {
		t.Fatalf("expected edit event: %+v", page1.Messages[2])
	}

	// Acknowledge seq=3 before restart and verify persistence across restart with a NEW per-run token!
	ackRes := authedReq(t, http.MethodPost, "http://127.0.0.1:18460/wa/inbox/ack", token, "", `{"seq":3}`)
	ackRes.Body.Close()
	if ackRes.StatusCode != 200 {
		t.Fatalf("ack failed: %d", ackRes.StatusCode)
	}

	StopServer()
	token2 := "new-run-token-after-restart"
	if errMsg := StartServer(dir, 18461, token2); errMsg != "" {
		t.Fatalf("restart failed: %s", errMsg)
	}
	defer StopServer()

	// Omitting ?since= must automatically resume from persisted ackedSeq=3!
	resp2 := authedReq(t, http.MethodGet, "http://127.0.0.1:18461/wa/inbox?limit=10", token2, "", "")
	var page2 struct {
		Messages []inboxMessage `json:"messages"`
		MaxSeq   int64          `json:"maxSeq"`
		AckedSeq int64          `json:"ackedSeq"`
		HasMore  bool           `json:"hasMore"`
	}
	_ = json.NewDecoder(resp2.Body).Decode(&page2)
	resp2.Body.Close()

	if page2.AckedSeq != 3 || len(page2.Messages) != 2 || page2.HasMore {
		t.Fatalf("unexpected page2 after restart: ackedSeq=%d len=%d hasMore=%v", page2.AckedSeq, len(page2.Messages), page2.HasMore)
	}
	if page2.Messages[0].EventType != "revoke" || page2.Messages[1].Phone != "967779998877" || !page2.Messages[1].IsHistory {
		t.Fatalf("unexpected page2 items: %+v", page2.Messages)
	}

	// 5. Protected /wa/media-restore + /wa/media/<file>?token=...
	restorePayload := `{"filename":"restored_test.jpg","base64":"data:image/jpeg;base64,aGVsbG8td2FFbmdpbmU="}`
	resResp := authedReq(t, http.MethodPost, "http://127.0.0.1:18461/wa/media-restore", token2, "", restorePayload)
	var restoreOut struct {
		OK       bool   `json:"ok"`
		Filename string `json:"filename"`
		MediaURL string `json:"mediaUrl"`
	}
	_ = json.NewDecoder(resResp.Body).Decode(&restoreOut)
	resResp.Body.Close()
	if resResp.StatusCode != 200 || !restoreOut.OK {
		t.Fatalf("unexpected media-restore response: status=%d out=%+v", resResp.StatusCode, restoreOut)
	}

	// Without token -> 401
	unauthMedia, err := http.Get(restoreOut.MediaURL)
	if err != nil {
		t.Fatalf("unauth media GET err: %v", err)
	}
	unauthMedia.Body.Close()
	if unauthMedia.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for media without token, got %d", unauthMedia.StatusCode)
	}

	// With ?token= query parameter (for <img src>) -> 200 with exact bytes
	mediaGet, err := http.Get(restoreOut.MediaURL + "?token=" + token2)
	if err != nil {
		t.Fatalf("media GET with query token failed: %v", err)
	}
	var buf bytes.Buffer
	_, _ = buf.ReadFrom(mediaGet.Body)
	mediaGet.Body.Close()
	if mediaGet.StatusCode != 200 || buf.String() != "hello-waEngine" {
		t.Fatalf("expected restored bytes 'hello-waEngine', got status=%d body=%q", mediaGet.StatusCode, buf.String())
	}
}

func TestPhase1StateTransitionsLIDDedupReceiptsAndSessionSafety(t *testing.T) {
	dir := t.TempDir()
	token := "phase1-test-token"
	if errMsg := StartServer(dir, 18462, token); errMsg != "" {
		t.Fatalf("StartServer failed: %s", errMsg)
	}
	defer StopServer()

	// 1. PairSuccess must set "connecting", NOT "connected" prematurely
	mgr.handleEvent(&events.PairSuccess{
		ID:           types.NewJID("967771234567", types.DefaultUserServer),
		BusinessName: "متجري الذكي",
	})
	if st := mgr.statusSnapshot().Status; st != "connecting" {
		t.Fatalf("PairSuccess set status=%q, expected 'connecting'", st)
	}

	// Connected transitions to "connected"
	mgr.handleEvent(&events.Connected{})
	if st := mgr.statusSnapshot().Status; st != "connected" {
		t.Fatalf("expected 'connected' after Connected, got %q", st)
	}

	// 2. Disconnected, KeepAliveTimeout, KeepAliveRestored, StreamReplaced, ClientOutdated, TemporaryBan, ConnectFailure
	mgr.handleEvent(&events.Disconnected{})
	if st := mgr.statusSnapshot().Status; st != "reconnecting" {
		t.Fatalf("expected 'reconnecting' after Disconnected, got %q", st)
	}

	mgr.handleEvent(&events.KeepAliveRestored{})
	if st := mgr.statusSnapshot().Status; st != "connected" {
		t.Fatalf("expected 'connected' after KeepAliveRestored, got %q", st)
	}

	mgr.handleEvent(&events.KeepAliveTimeout{})
	if st := mgr.statusSnapshot().Status; st != "reconnecting" {
		t.Fatalf("expected 'reconnecting' on KeepAliveTimeout, got %q", st)
	}

	mgr.handleEvent(&events.StreamReplaced{})
	if st := mgr.statusSnapshot().Status; st != "disconnected" {
		t.Fatalf("expected 'disconnected' on StreamReplaced, got %q", st)
	}

	mgr.handleEvent(&events.ClientOutdated{})
	if st := mgr.statusSnapshot().Status; st != "outdated" {
		t.Fatalf("expected 'outdated' on ClientOutdated, got %q", st)
	}

	mgr.handleEvent(&events.TemporaryBan{Code: 101, Expire: 5 * time.Minute})
	if st := mgr.statusSnapshot().Status; st != "banned_temp" {
		t.Fatalf("expected 'banned_temp' on TemporaryBan, got %q", st)
	}

	mgr.handleEvent(&events.ConnectFailure{Reason: 401, Message: "logged out"})
	if st := mgr.statusSnapshot().Status; st != "needs_relink" {
		t.Fatalf("expected 'needs_relink' on ConnectFailure(401), got %q", st)
	}

	// 3. Unresolved @lid must NOT save LID digits as Phone or Name
	unmappedLID, _ := types.ParseJID("998877665544@lid")
	mgr.handleEvent(&events.Message{
		Info: types.MessageInfo{
			MessageSource: types.MessageSource{Chat: unmappedLID, Sender: unmappedLID, IsFromMe: false},
			ID:            "MSG_UNMAPPED_LID_1",
			PushName:      "",
			Timestamp:     time.Unix(1700001000, 0),
		},
		Message: &waE2E.Message{Conversation: proto.String("مرحبا بكم")},
	})

	// 4. Duplicate MsgID (even via HistorySync) must be deduplicated in SQLite
	mgr.handleEvent(&events.Message{
		Info: types.MessageInfo{
			MessageSource: types.MessageSource{Chat: unmappedLID, Sender: unmappedLID, IsFromMe: false},
			ID:            "MSG_UNMAPPED_LID_1",
			Timestamp:     time.Unix(1700001000, 0),
		},
		Message: &waE2E.Message{Conversation: proto.String("مرحبا بكم")},
	})

	// 5. Delivery & Read Receipts
	peerJID := types.NewJID("967771112233", types.DefaultUserServer)
	mgr.handleEvent(&events.Receipt{
		MessageSource: types.MessageSource{Chat: peerJID, Sender: peerJID, IsFromMe: false},
		MessageIDs:    []types.MessageID{"OUT_SENT_99"},
		Timestamp:     time.Unix(1700001050, 0),
		Type:          types.ReceiptTypeDelivered,
	})
	mgr.handleEvent(&events.Receipt{
		MessageSource: types.MessageSource{Chat: peerJID, Sender: peerJID, IsFromMe: false},
		MessageIDs:    []types.MessageID{"OUT_SENT_99"},
		Timestamp:     time.Unix(1700001060, 0),
		Type:          types.ReceiptTypeRead,
	})

	inboxResp := authedReq(t, http.MethodGet, "http://127.0.0.1:18462/wa/inbox?since=0&limit=50", token, "", "")
	var inboxData struct {
		Messages []inboxMessage `json:"messages"`
	}
	_ = json.NewDecoder(inboxResp.Body).Decode(&inboxData)
	inboxResp.Body.Close()

	if len(inboxData.Messages) != 3 {
		t.Fatalf("expected 3 events (1 msg + 2 receipts), got %d: %+v", len(inboxData.Messages), inboxData.Messages)
	}
	if inboxData.Messages[0].Phone != "" || inboxData.Messages[0].JID != "998877665544@lid" {
		t.Fatalf("unresolved LID saved as fake phone=%q jid=%q", inboxData.Messages[0].Phone, inboxData.Messages[0].JID)
	}
	if inboxData.Messages[0].Name == "998877665544" {
		t.Fatalf("unresolved LID exposed raw LID digits as Name=%q", inboxData.Messages[0].Name)
	}
	if inboxData.Messages[1].EventType != "receipt" || inboxData.Messages[1].ReceiptStatus != "delivered" {
		t.Fatalf("expected delivered receipt, got %+v", inboxData.Messages[1])
	}
	if inboxData.Messages[2].EventType != "receipt" || inboxData.Messages[2].ReceiptStatus != "read" {
		t.Fatalf("expected read receipt, got %+v", inboxData.Messages[2])
	}

	// 6. Session safety: simulate an existing paired session in whatsmeow.db and verify /wa/pairing-code refuses to delete it without replaceSession=true, and /wa/disconnect without clearAuth preserves it!
	dbPath := filepath.Join(dir, "whatsmeow.db")
	sdb, err := sql.Open("sqlite3", "file:"+dbPath+"?_journal_mode=WAL&_temp_store=MEMORY")
	if err != nil {
		t.Fatalf("open whatsmeow.db failed: %v", err)
	}
	_, err = sdb.Exec(`CREATE TABLE IF NOT EXISTS whatsmeow_device (jid TEXT PRIMARY KEY); INSERT INTO whatsmeow_device (jid) VALUES ('967771234567:1@s.whatsapp.net');`)
	_ = sdb.Close()
	if err != nil {
		t.Fatalf("seed whatsmeow_device failed: %v", err)
	}

	stResp := authedReq(t, http.MethodGet, "http://127.0.0.1:18462/wa/status", token, "", "")
	var snap statusResponse
	_ = json.NewDecoder(stResp.Body).Decode(&snap)
	stResp.Body.Close()
	if !snap.HasSession {
		t.Fatalf("expected HasSession=true when whatsmeow_device has paired JID")
	}

	// Calling /wa/pairing-code without replaceSession=true must return 409 Conflict instead of wiping whatsmeow.db!
	pairConflict := authedReq(t, http.MethodPost, "http://127.0.0.1:18462/wa/pairing-code", token, "", `{"phone":"967771234567"}`)
	pairConflict.Body.Close()
	if pairConflict.StatusCode != http.StatusConflict {
		t.Fatalf("expected 409 Conflict when saved session exists and replaceSession=false, got %d", pairConflict.StatusCode)
	}

	// Temporary disconnect (clearAuth=false) must preserve HasSession=true
	discResp := authedReq(t, http.MethodPost, "http://127.0.0.1:18462/wa/disconnect", token, "", `{"clearAuth":false}`)
	var afterDisc statusResponse
	_ = json.NewDecoder(discResp.Body).Decode(&afterDisc)
	discResp.Body.Close()
	if !afterDisc.HasSession {
		t.Fatalf("temporary disconnect wiped saved session!")
	}
}

func TestPhase3BackgroundAutoReplyConfigAndRules(t *testing.T) {
	dir := t.TempDir()
	token := "phase3_bg_token_xyz"
	if errStr := StartServer(dir, 18463, token); errStr != "" {
		t.Fatalf("StartServer failed: %s", errStr)
	}
	defer StopServer()

	// Configure background auto-reply via /wa/auto-reply-config
	cfgBody := `{"botMode":"auto","storeName":"متجر الأناقة","greeting":"أهلاً بكِ في متجر الأناقة","mutedJids":["967700000001@s.whatsapp.net"],"supplierPhones":["967700000002"]}`
	resp := authedReq(t, http.MethodPost, "http://127.0.0.1:18463/wa/auto-reply-config", token, "", cfgBody)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on POST /wa/auto-reply-config, got %d", resp.StatusCode)
	}

	getResp := authedReq(t, http.MethodGet, "http://127.0.0.1:18463/wa/auto-reply-config", token, "", "")
	var out struct {
		OK              bool              `json:"ok"`
		BackgroundReady bool              `json:"backgroundReady"`
		Config          bgAutoReplyConfig `json:"config"`
	}
	_ = json.NewDecoder(getResp.Body).Decode(&out)
	getResp.Body.Close()
	if !out.OK || !out.BackgroundReady || out.Config.StoreName != "متجر الأناقة" {
		t.Fatalf("unexpected auto-reply config response: %+v", out)
	}

	// Verify human handoff rule
	handoffReply, needsHuman := evaluateBackgroundAutoReplyText(out.Config, "ابغى اكلم الموظفة عندي مشكلة في الطلب")
	if !needsHuman || !strings.Contains(handoffReply, "متجر الأناقة") {
		t.Fatalf("expected needsHuman=true with store name, got needsHuman=%v reply=%q", needsHuman, handoffReply)
	}

	// Verify negation rule does NOT confirm
	negReply, negHuman := evaluateBackgroundAutoReplyText(out.Config, "ما اريده غالي")
	if negHuman || !strings.Contains(negReply, "ما أضفنا") {
		t.Fatalf("expected polite refusal acknowledgement, got reply=%q", negReply)
	}

	// Verify confirmation/balance queries are safely queued for WebView DB instead of mutated in Go
	skipReply, _ := evaluateBackgroundAutoReplyText(out.Config, "اعتمدي الطلب مقاس M")
	if skipReply != "" {
		t.Fatalf("expected empty bg reply for order confirmation so WebView handles DB atomically, got %q", skipReply)
	}

	// Verify safe greeting works when screen is off
	greetReply, _ := evaluateBackgroundAutoReplyText(out.Config, "السلام عليكم")
	if greetReply != "أهلاً بكِ في متجر الأناقة" {
		t.Fatalf("expected configured greeting, got %q", greetReply)
	}
}


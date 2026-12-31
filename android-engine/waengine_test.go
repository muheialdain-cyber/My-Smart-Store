package waengine

import (
	"bytes"
	"encoding/json"
	"net/http"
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

func TestEngineHealthAndConnectQR(t *testing.T) {
	dir := t.TempDir()
	if errMsg := StartServer(dir, 18459); errMsg != "" {
		t.Fatalf("StartServer failed: %s", errMsg)
	}
	defer StopServer()

	resp, err := http.Get("http://127.0.0.1:18459/wa/health")
	if err != nil {
		t.Fatalf("health GET failed: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Fatalf("expected 200, got %d", resp.StatusCode)
	}

	cResp, err := http.Post("http://127.0.0.1:18459/wa/connect", "application/json", bytes.NewBufferString("{}"))
	if err != nil {
		t.Fatalf("connect POST failed: %v", err)
	}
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

func TestArchivePersistenceRevokeEditAndHistory(t *testing.T) {
	dir := t.TempDir()
	if errMsg := StartServer(dir, 18460); errMsg != "" {
		t.Fatalf("StartServer failed: %s", errMsg)
	}

	chatJID := types.NewJID("967771112233", types.DefaultUserServer)

	// 1. Incoming customer text
	mgr.handleEvent(&events.Message{
		Info: types.MessageInfo{
			MessageSource: types.MessageSource{Chat: chatJID, Sender: chatJID, IsFromMe: false},
			ID:            "MSG_IN_1",
			PushName:      "أم سارة",
			Timestamp:     time.Unix(1700000010, 0),
		},
		Message: &waE2E.Message{Conversation: proto.String("كم سعر هذا الفستان؟")},
	})

	// 2. Outgoing owner reply from phone (PushName must NOT overwrite customer name!)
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

	// Verify pagination & contents before restart
	resp, err := http.Get("http://127.0.0.1:18460/wa/inbox?since=0&limit=3")
	if err != nil {
		t.Fatalf("inbox GET failed: %v", err)
	}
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
	if page1.Messages[1].Direction != "out" || page1.Messages[1].Name == "StoreOwner" {
		t.Fatalf("outgoing message failed direction or leaked PushName: %+v", page1.Messages[1])
	}
	if page1.Messages[2].EventType != "edit" || page1.Messages[2].TargetMsgID != "MSG_IN_1" {
		t.Fatalf("expected edit event: %+v", page1.Messages[2])
	}

	// Restart server on same dataDir to verify SQLite archive.db persistence
	StopServer()
	if errMsg := StartServer(dir, 18461); errMsg != "" {
		t.Fatalf("restart failed: %s", errMsg)
	}
	defer StopServer()

	resp2, err := http.Get("http://127.0.0.1:18461/wa/inbox?since=3&limit=10")
	if err != nil {
		t.Fatalf("inbox GET after restart failed: %v", err)
	}
	var page2 struct {
		Messages []inboxMessage `json:"messages"`
		MaxSeq   int64          `json:"maxSeq"`
		HasMore  bool           `json:"hasMore"`
	}
	_ = json.NewDecoder(resp2.Body).Decode(&page2)
	resp2.Body.Close()

	if len(page2.Messages) != 2 || page2.HasMore {
		t.Fatalf("unexpected page2 after restart: len=%d hasMore=%v", len(page2.Messages), page2.HasMore)
	}
	if page2.Messages[0].EventType != "revoke" || page2.Messages[1].Phone != "967779998877" || !page2.Messages[1].IsHistory {
		t.Fatalf("unexpected page2 items: %+v", page2.Messages)
	}

	// 5. Test /wa/media-restore + /wa/media/ serving for Phase C backup portability
	restorePayload := `{"filename":"restored_test.jpg","base64":"data:image/jpeg;base64,aGVsbG8td2FFbmdpbmU="}`
	resResp, err := http.Post("http://127.0.0.1:18461/wa/media-restore", "application/json", bytes.NewBufferString(restorePayload))
	if err != nil {
		t.Fatalf("media-restore POST failed: %v", err)
	}
	var restoreOut struct {
		OK       bool   `json:"ok"`
		Filename string `json:"filename"`
		MediaURL string `json:"mediaUrl"`
	}
	_ = json.NewDecoder(resResp.Body).Decode(&restoreOut)
	resResp.Body.Close()
	if resResp.StatusCode != 200 || !restoreOut.OK || restoreOut.Filename != "restored_test.jpg" {
		t.Fatalf("unexpected media-restore response: status=%d out=%+v", resResp.StatusCode, restoreOut)
	}

	mediaGet, err := http.Get(restoreOut.MediaURL)
	if err != nil {
		t.Fatalf("media GET failed: %v", err)
	}
	var buf bytes.Buffer
	_, _ = buf.ReadFrom(mediaGet.Body)
	mediaGet.Body.Close()
	if mediaGet.StatusCode != 200 || buf.String() != "hello-waEngine" {
		t.Fatalf("expected restored bytes 'hello-waEngine', got status=%d body=%q", mediaGet.StatusCode, buf.String())
	}
}

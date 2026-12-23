package http

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"raven/services/api/internal/auth"
	"raven/services/api/internal/database"
	profilemedia "raven/services/api/internal/media"
)

// fakeS3 answers the four requests the store makes.
type fakeS3 struct {
	mu      sync.Mutex
	objects map[string][]byte
}

func (f *fakeS3) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	switch r.Method {
	case http.MethodPut:
		body, _ := io.ReadAll(r.Body)
		f.objects[r.URL.Path] = body
	case http.MethodDelete:
		delete(f.objects, r.URL.Path)
		w.WriteHeader(http.StatusNoContent)
	default:
		body, ok := f.objects[r.URL.Path]
		if !ok {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(body))
	}
}

// chatFileSetup is chatPair on a store that takes files, in chunks of 256 KB. stored
// counts the objects left in the store.
func chatFileSetup(t *testing.T, kind string) (s *Server, alice, bob chatPerson, dm ChatConversation, stored func() int) {
	t.Helper()
	t.Setenv("RAVEN_FILES_CHUNK_KB", "256")
	t.Setenv("RAVEN_FILES_MIN_FREE_MB", "0")
	s, alice, bob, dm = chatPair(t)
	if kind == "s3" {
		fake := &fakeS3{objects: map[string][]byte{}}
		server := httptest.NewServer(fake)
		t.Cleanup(server.Close)
		store, err := profilemedia.NewS3Store(server.URL, "test", "us-east-1", "test", "test", true)
		if err != nil {
			t.Fatal(err)
		}
		s.profileMedia = store
		return s, alice, bob, dm, func() int {
			fake.mu.Lock()
			defer fake.mu.Unlock()
			return len(fake.objects)
		}
	}
	root := t.TempDir()
	store, err := profilemedia.NewDiskStore(root)
	if err != nil {
		t.Fatal(err)
	}
	s.profileMedia = store
	return s, alice, bob, dm, func() int {
		count := 0
		_ = filepath.WalkDir(root, func(_ string, entry os.DirEntry, err error) error {
			if err == nil && !entry.IsDir() {
				count++
			}
			return nil
		})
		return count
	}
}

func onBothStores(t *testing.T, test func(t *testing.T, kind string)) {
	for _, kind := range []string{"disk", "s3"} {
		t.Run(kind, func(t *testing.T) { test(t, kind) })
	}
}

func randomBytes(size int) []byte {
	body := make([]byte, size)
	_, _ = rand.New(rand.NewSource(int64(size))).Read(body)
	return body
}

func chatFileInput(size int64) map[string]any {
	return map[string]any{"clientUploadId": auth.NewID(), "kind": "file", "source": "stored", "name": "notes.zip", "contentType": "application/zip", "size": size}
}

func chatFileDeclare(t *testing.T, s *Server, person chatPerson, conversation string, size int64) ChatAttachment {
	t.Helper()
	a := chatDecode[attachmentPayload](t, chatDo(t, s, "POST", person.token, attachmentBase(conversation)+"/attachments", chatFileInput(size), 201)).Attachment
	if a.FileState != chatFileUploading || a.ChunkSize != 256<<10 || a.Name != "notes.zip" {
		t.Fatalf("declared file: %+v", a)
	}
	return a
}

func chatFilePath(conversation, attachment, rest string) string {
	return attachmentBase(conversation) + "/attachments/" + attachment + "/file" + rest
}

func chunkOf(body []byte, index int) []byte {
	return body[index*256<<10 : min(len(body), (index+1)*256<<10)]
}

func chatFileRequest(s *Server, method, token, path string, body []byte, header map[string]string) (int, []byte, http.Header, error) {
	req := httptest.NewRequest(method, path, bytes.NewReader(body))
	setTestCompatibilityHeaders(req)
	req.Header.Set("X-Raven-Capabilities", chatCapability)
	req.Header.Set("X-Session-ID", token)
	for name, value := range header {
		req.Header.Set(name, value)
	}
	resp, err := s.app.Test(req, 60000)
	if err != nil {
		return 0, nil, nil, err
	}
	defer resp.Body.Close()
	payload, err := io.ReadAll(resp.Body)
	return resp.StatusCode, payload, resp.Header, err
}

func putChunk(s *Server, person chatPerson, conversation, attachment string, index int, chunk []byte) (int, []byte, error) {
	sum := sha256.Sum256(chunk)
	status, raw, _, err := chatFileRequest(s, "PUT", person.token, chatFilePath(conversation, attachment, "/chunks/"+strconv.Itoa(index)), chunk,
		map[string]string{chatFileHashHeader: hex.EncodeToString(sum[:])})
	return status, raw, err
}

func mustPutChunks(t *testing.T, s *Server, person chatPerson, conversation, attachment string, body []byte, indexes ...int) {
	t.Helper()
	for _, index := range indexes {
		if status, raw, err := putChunk(s, person, conversation, attachment, index, chunkOf(body, index)); err != nil || status != 200 {
			t.Fatalf("chunk %d: %d %s %v", index, status, raw, err)
		}
	}
}

func chatFileGet(t *testing.T, s *Server, person chatPerson, conversation, attachment, rest string, want int, header map[string]string) ([]byte, http.Header) {
	t.Helper()
	status, raw, headers, err := chatFileRequest(s, "GET", person.token, chatFilePath(conversation, attachment, rest), nil, header)
	if err != nil || status != want {
		t.Fatalf("GET %s: %d, want %d: %.200s %v", rest, status, want, raw, err)
	}
	return raw, headers
}

// chatFileSent is a complete file in a sent message.
func chatFileSent(t *testing.T, s *Server, person chatPerson, conversation string, body []byte) ChatMessage {
	t.Helper()
	a := chatFileDeclare(t, s, person, conversation, int64(len(body)))
	for index := range (len(body) + 256<<10 - 1) / (256 << 10) {
		mustPutChunks(t, s, person, conversation, a.ID, body, index)
	}
	return attachmentSend(t, s, person.token, conversation, []string{a.ID}, 201)
}

type accountFilesPayload struct {
	UsedBytes  int64         `json:"usedBytes"`
	LimitBytes int64         `json:"limitBytes"`
	Allowed    bool          `json:"allowed"`
	Files      []AccountFile `json:"files"`
	More       bool          `json:"more"`
}

func accountFiles(t *testing.T, s *Server, person chatPerson) accountFilesPayload {
	t.Helper()
	return chatDecode[accountFilesPayload](t, chatDo(t, s, "GET", person.token, "/v1/account/files", nil, 200))
}

func deleteForEveryone(t *testing.T, s *Server, person chatPerson, m ChatMessage) {
	t.Helper()
	chatDo(t, s, "DELETE", person.token, attachmentBase(m.ConversationID)+"/messages/"+m.ID+"?for=everyone", nil, 200)
}

func drainFiles(t *testing.T, s *Server) {
	t.Helper()
	if err := s.drainChatObjectPurges(); err != nil {
		t.Fatal(err)
	}
}

func TestChatFileArrivesInAnyOrderResumesAndIsReadBack(t *testing.T) {
	onBothStores(t, func(t *testing.T, kind string) {
		s, alice, bob, dm, _ := chatFileSetup(t, kind)
		body := randomBytes(3*256<<10 + 1234)
		a := chatFileDeclare(t, s, alice, dm.ID, int64(len(body)))
		mustPutChunks(t, s, alice, dm.ID, a.ID, body, 3, 1)

		// Sent before it is all here.
		stream := chatListen(s, bob)
		m := attachmentSend(t, s, alice.token, dm.ID, []string{a.ID}, 201)
		if event := nextChatEvent(t, stream); event.Type != "message.created" || event.Message.Attachments[0].FileState != chatFileUploading {
			t.Fatalf("sent: %+v", event)
		}
		if raw, _ := chatFileGet(t, s, bob, dm.ID, a.ID, "/chunks/1", 200, nil); !bytes.Equal(raw, chunkOf(body, 1)) {
			t.Fatal("a chunk that has arrived reads back wrong")
		}
		chatFileGet(t, s, bob, dm.ID, a.ID, "/content", 409, nil)
		chatForward(t, s, bob, dm.ID, 409, []string{m.ID}, nil)
		chatSave(t, s, bob, 409, m.ID)

		// The uploader asks what is missing. Nobody else may.
		progress := chatDecode[struct {
			State     string   `json:"state"`
			ChunkSize int64    `json:"chunkSize"`
			Hashes    []string `json:"hashes"`
		}](t, first(chatFileGet(t, s, alice, dm.ID, a.ID, "", 200, nil)))
		if progress.State != chatFileUploading || len(progress.Hashes) != 4 || progress.Hashes[0] != "" || progress.Hashes[1] == "" || progress.Hashes[2] != "" || progress.Hashes[3] == "" {
			t.Fatalf("progress: %+v", progress)
		}
		chatFileGet(t, s, bob, dm.ID, a.ID, "", 404, nil)

		// The same chunk again is harmless; other bytes, a wrong length or a wrong hash are not.
		mustPutChunks(t, s, alice, dm.ID, a.ID, body, 1)
		for _, c := range []struct {
			index int
			chunk []byte
			want  int
		}{{1, chunkOf(body, 0), 409}, {0, body[:100], 422}, {4, body[:100], 404}} {
			if status, raw, err := putChunk(s, alice, dm.ID, a.ID, c.index, c.chunk); err != nil || status != c.want {
				t.Fatalf("bad chunk %d: %d, want %d %s %v", c.index, status, c.want, raw, err)
			}
		}
		if status, _, _, err := chatFileRequest(s, "PUT", alice.token, chatFilePath(dm.ID, a.ID, "/chunks/0"), chunkOf(body, 0), map[string]string{chatFileHashHeader: "00"}); err != nil || status != 422 {
			t.Fatalf("wrong hash: %d %v", status, err)
		}
		if status, _, err := putChunk(s, bob, dm.ID, a.ID, 0, chunkOf(body, 0)); err != nil || status != 404 {
			t.Fatalf("somebody else's upload: %d %v", status, err)
		}

		mustPutChunks(t, s, alice, dm.ID, a.ID, body, 0, 2)
		if event := nextChatEvent(t, stream); event.Type != "message.updated" || event.Message.Attachments[0].FileState != chatFileComplete {
			t.Fatalf("finished: %+v", event)
		}
		if page := chatChanges(t, s, bob.token, dm.ID, m.Seq); len(page.Messages) != 1 || page.Messages[0].Attachments[0].FileState != chatFileComplete {
			t.Fatalf("someone who was away misses that it finished: %+v", page)
		}
		// Asking again, or sending the last chunk again, changes nothing.
		mustPutChunks(t, s, alice, dm.ID, a.ID, body, 2)
		if n := attachmentCount(t, s, "chat_file_chunks"); n != 0 {
			t.Fatalf("%d chunk rows are left", n)
		}

		raw, headers := chatFileGet(t, s, bob, dm.ID, a.ID, "/content", 200, nil)
		if !bytes.Equal(raw, body) || headers.Get("Content-Disposition") != "attachment" || headers.Get("X-Content-Type-Options") != "nosniff" || headers.Get("Content-Type") != "application/octet-stream" {
			t.Fatalf("content: %d bytes, %v", len(raw), headers)
		}
		last := len(body) - 1
		for header, want := range map[string][2]int{
			"bytes=0-0":                    {0, 0},
			"bytes=262000-262500":          {262000, 262500},
			"bytes=700000-":                {700000, last},
			"bytes=-10":                    {last - 9, last},
			"bytes=5-99999999":             {5, last},
			fmt.Sprintf("bytes=%d-", last): {last, last},
		} {
			raw, headers := chatFileGet(t, s, bob, dm.ID, a.ID, "/content", 206, map[string]string{"Range": header})
			if !bytes.Equal(raw, body[want[0]:want[1]+1]) || headers.Get("Content-Range") != fmt.Sprintf("bytes %d-%d/%d", want[0], want[1], len(body)) {
				t.Fatalf("%s: %d bytes, %s", header, len(raw), headers.Get("Content-Range"))
			}
		}
		chatFileGet(t, s, bob, dm.ID, a.ID, "/content", 416, map[string]string{"Range": "bytes=99999999-"})
		chunk, headers := chatFileGet(t, s, bob, dm.ID, a.ID, "/chunks/3", 200, nil)
		sum := sha256.Sum256(chunk)
		if !bytes.Equal(chunk, chunkOf(body, 3)) || headers.Get(chatFileHashHeader) != hex.EncodeToString(sum[:]) {
			t.Fatal("the last chunk reads back wrong")
		}
		// The route for pictures would load it whole.
		attachmentRaw(t, s, "GET", bob.token, attachmentBase(dm.ID)+"/attachments/"+a.ID+"/variants/original", nil, 404)
		carol := chatNewPerson(t, s, "carol")
		chatFileGet(t, s, carol, dm.ID, a.ID, "/chunks/0", 404, nil)
	})
}

func first(raw []byte, _ http.Header) []byte { return raw }

func TestChatFileRacingUploads(t *testing.T) {
	onBothStores(t, func(t *testing.T, kind string) {
		s, alice, bob, dm, _ := chatFileSetup(t, kind)
		body := randomBytes(6 * 256 << 10)
		a := chatFileDeclare(t, s, alice, dm.ID, int64(len(body)))
		attachmentSend(t, s, alice.token, dm.ID, []string{a.ID}, 201)
		stream := chatListen(s, bob)
		var wg sync.WaitGroup
		for range 3 {
			for index := range 6 {
				wg.Add(1)
				go func() {
					defer wg.Done()
					if status, raw, err := putChunk(s, alice, dm.ID, a.ID, index, chunkOf(body, index)); err != nil || status != 200 {
						t.Errorf("chunk %d: %d %s %v", index, status, raw, err)
					}
				}()
			}
		}
		wg.Wait()
		if raw, _ := chatFileGet(t, s, bob, dm.ID, a.ID, "/content", 200, nil); !bytes.Equal(raw, body) {
			t.Fatal("the file reads back wrong")
		}
		if event := nextChatEvent(t, stream); event.Type != "message.updated" {
			t.Fatalf("event: %+v", event)
		}
		noChatEvent(t, stream, "bob, told once already,")
	})
}

// A chunk that waits its turn while another request finishes the file must not touch it.
func TestChatFileFinishedWhileAChunkWaits(t *testing.T) {
	onBothStores(t, func(t *testing.T, kind string) {
		s, alice, _, dm, _ := chatFileSetup(t, kind)
		body := randomBytes(256 << 10)
		a := chatFileDeclare(t, s, alice, dm.ID, int64(len(body)))
		var file chatFile
		if err := s.db.QueryRow(`SELECT ` + chatFileColumns + ` FROM chat_files f`).Scan(file.fields()...); err != nil {
			t.Fatal(err)
		}
		unlock := s.chatFileLocks.lock(file.Key + "#0")
		late := make(chan int, 1)
		go func() {
			status, _, _ := putChunk(s, alice, dm.ID, a.ID, 0, make([]byte, len(body)))
			late <- status
		}()
		time.Sleep(300 * time.Millisecond)
		sum := sha256.Sum256(body)
		if err := s.chatFileStore().PutChunk(t.Context(), file.layout(), 0, body); err != nil {
			t.Fatal(err)
		}
		if ok, err := s.recordChatFileChunk(file.Key, 0, hex.EncodeToString(sum[:])); err != nil || !ok {
			t.Fatal(ok, err)
		}
		if err := s.finishChatFile(file); err != nil {
			t.Fatal(err)
		}
		unlock()
		if status := <-late; status != 409 {
			t.Fatalf("the late chunk: %d", status)
		}
		if raw, _ := chatFileGet(t, s, alice, dm.ID, a.ID, "/content", 200, nil); !bytes.Equal(raw, body) {
			t.Fatal("the late chunk changed a finished file")
		}
	})
}

func TestChatFileDownloadFollowsTheUpload(t *testing.T) {
	s, alice, bob, dm, _ := chatFileSetup(t, "disk")
	body := randomBytes(2 * 256 << 10)
	a := chatFileDeclare(t, s, alice, dm.ID, int64(len(body)))
	attachmentSend(t, s, alice.token, dm.ID, []string{a.ID}, 201)
	type answer struct {
		status int
		body   []byte
		took   time.Duration
	}
	ask := func(index int) chan answer {
		out := make(chan answer, 1)
		go func() {
			start := time.Now()
			status, raw, _, _ := chatFileRequest(s, "GET", bob.token, chatFilePath(dm.ID, a.ID, "/chunks/"+strconv.Itoa(index)), nil, nil)
			out <- answer{status, raw, time.Since(start)}
		}()
		time.Sleep(200 * time.Millisecond)
		return out
	}
	waiting := ask(1)
	mustPutChunks(t, s, alice, dm.ID, a.ID, body, 0)
	mustPutChunks(t, s, alice, dm.ID, a.ID, body, 1)
	if got := <-waiting; got.status != 200 || !bytes.Equal(got.body, chunkOf(body, 1)) || got.took > 5*time.Second {
		t.Fatalf("waited for a chunk: %d after %s", got.status, got.took)
	}

	// The message goes while somebody waits for its file: they are told once it is purged.
	a = chatFileDeclare(t, s, alice, dm.ID, int64(len(body)))
	m := attachmentSend(t, s, alice.token, dm.ID, []string{a.ID}, 201)
	waiting = ask(0)
	deleteForEveryone(t, s, alice, m)
	drainFiles(t, s)
	if got := <-waiting; got.status != 404 || got.took > 5*time.Second {
		t.Fatalf("waited on a deleted file: %d after %s", got.status, got.took)
	}

	// Nothing comes.
	defer func(wait time.Duration) { chatFileWait = wait }(chatFileWait)
	chatFileWait = 100 * time.Millisecond
	c := chatFileDeclare(t, s, alice, dm.ID, int64(len(body)))
	attachmentSend(t, s, alice.token, dm.ID, []string{c.ID}, 201)
	chatFileGet(t, s, bob, dm.ID, c.ID, "/chunks/0", 204, nil)
}

func TestChatFileDeletedWhileItArrives(t *testing.T) {
	onBothStores(t, func(t *testing.T, kind string) {
		s, alice, _, dm, stored := chatFileSetup(t, kind)
		body := randomBytes(3 * 256 << 10)
		a := chatFileDeclare(t, s, alice, dm.ID, int64(len(body)))
		m := attachmentSend(t, s, alice.token, dm.ID, []string{a.ID}, 201)
		mustPutChunks(t, s, alice, dm.ID, a.ID, body, 0)
		var file chatFile
		if err := s.db.QueryRow(`SELECT ` + chatFileColumns + ` FROM chat_files f`).Scan(file.fields()...); err != nil {
			t.Fatal(err)
		}
		deleteForEveryone(t, s, alice, m)
		if status, _, err := putChunk(s, alice, dm.ID, a.ID, 1, chunkOf(body, 1)); err != nil || status != 404 {
			t.Fatalf("chunk after the delete: %d %v", status, err)
		}
		drainFiles(t, s)
		// A chunk that was on its way when the file was purged is not recorded.
		if recorded, err := s.recordChatFileChunk(file.Key, 2, "x"); err != nil || recorded {
			t.Fatalf("late chunk recorded: %v %v", recorded, err)
		}
		if stored() != 0 || attachmentCount(t, s, "chat_files") != 0 || attachmentCount(t, s, "chat_file_chunks") != 0 || attachmentCount(t, s, "chat_object_purges") != 0 {
			t.Fatalf("left behind: %d objects", stored())
		}
		if used := accountFiles(t, s, alice).UsedBytes; used != 0 {
			t.Fatalf("still counts %d", used)
		}
	})
}

func TestChatFileStopsAndExpires(t *testing.T) {
	onBothStores(t, func(t *testing.T, kind string) {
		s, alice, bob, dm, stored := chatFileSetup(t, kind)
		body := randomBytes(2 * 256 << 10)
		a := chatFileDeclare(t, s, alice, dm.ID, int64(len(body)))
		m := attachmentSend(t, s, alice.token, dm.ID, []string{a.ID}, 201)
		mustPutChunks(t, s, alice, dm.ID, a.ID, body, 0)
		stream := chatListen(s, bob)
		chatDo(t, s, "POST", bob.token, chatFilePath(dm.ID, a.ID, "/stop"), nil, 404)
		chatDo(t, s, "POST", alice.token, chatFilePath(dm.ID, a.ID, "/stop"), nil, 204)
		if event := nextChatEvent(t, stream); event.Type != "message.updated" || event.Message.Attachments[0].FileState != chatFileStopped {
			t.Fatalf("stopped: %+v", event)
		}
		chatFileGet(t, s, bob, dm.ID, a.ID, "/chunks/0", 404, nil)
		chatForward(t, s, bob, dm.ID, 409, []string{m.ID}, nil)
		if used := accountFiles(t, s, alice).UsedBytes; used != 0 {
			t.Fatalf("a stopped file counts %d", used)
		}

		// One left alone for three days stops by itself; one a chunk reached since does not.
		old := chatFileDeclare(t, s, alice, dm.ID, int64(len(body)))
		attachmentSend(t, s, alice.token, dm.ID, []string{old.ID}, 201)
		if _, err := s.db.Exec(`UPDATE chat_files SET last_chunk_at = ? WHERE state = 'uploading'`, database.Timestamp(time.Now().Add(-73*time.Hour))); err != nil {
			t.Fatal(err)
		}
		fresh := chatFileDeclare(t, s, alice, dm.ID, int64(len(body)))
		freshMessage := attachmentSend(t, s, alice.token, dm.ID, []string{fresh.ID}, 201)
		if err := s.expireChatFiles(time.Now()); err != nil {
			t.Fatal(err)
		}
		drainFiles(t, s)
		if status, _, err := putChunk(s, alice, dm.ID, old.ID, 0, chunkOf(body, 0)); err != nil || status != 404 {
			t.Fatalf("chunk for an expired file: %d %v", status, err)
		}
		mustPutChunks(t, s, alice, dm.ID, fresh.ID, body, 0, 1)
		if got := chatHistoryFind(t, s, bob, dm.ID, freshMessage.ID); got.Attachments[0].FileState != chatFileComplete {
			t.Fatalf("the other upload: %+v", got.Attachments)
		}
		chatDo(t, s, "POST", alice.token, chatFilePath(dm.ID, fresh.ID, "/stop"), nil, 409)
		if want := map[string]int{"disk": 1, "s3": 2}[kind]; stored() != want {
			t.Fatalf("%d objects stored, want %d", stored(), want)
		}
	})
}

func TestChatFileCopiesShareTheFileAndGoWithTheOriginal(t *testing.T) {
	onBothStores(t, func(t *testing.T, kind string) {
		s, alice, bob, dm, stored := chatFileSetup(t, kind)
		body := randomBytes(300 << 10)
		m := chatFileSent(t, s, alice, dm.ID, body)
		objects := stored()
		var copies []ChatMessage
		for range 10 {
			group := chatNewGroup(t, s, bob, "Group", alice)
			copies = append(copies, chatForward(t, s, bob, group.ID, 201, []string{m.ID}, nil)...)
		}
		saved := chatSave(t, s, bob, 201, m.ID).Saved[0]
		if stored() != objects {
			t.Fatal("a copy stored the file again")
		}
		if used := accountFiles(t, s, alice); used.UsedBytes != int64(len(body)) || len(used.Files) != 1 || used.Files[0].MessageID != m.ID || used.Files[0].Name != "notes.zip" {
			t.Fatalf("the sender: %+v", used)
		}
		if used := accountFiles(t, s, bob); used.UsedBytes != 0 || len(used.Files) != 0 {
			t.Fatalf("someone who forwarded it: %+v", used)
		}
		if raw, _ := chatFileGet(t, s, bob, saved.ConversationID, saved.Attachments[0].ID, "/content", 200, nil); !bytes.Equal(raw, body) {
			t.Fatal("the saved copy reads back wrong")
		}

		// Deleting one copy leaves the rest.
		deleteForEveryone(t, s, bob, copies[0])
		drainFiles(t, s)
		chatFileGet(t, s, alice, dm.ID, m.Attachments[0].ID, "/content", 200, nil)

		deleteForEveryone(t, s, alice, m)
		drainFiles(t, s)
		for _, copied := range append(copies[1:], saved) {
			if !chatMessageDeleted(t, s, copied.ID) {
				t.Fatal("a copy outlived the original")
			}
			chatFileGet(t, s, bob, copied.ConversationID, copied.Attachments[0].ID, "/chunks/0", 404, nil)
		}
		if stored() != 0 || attachmentCount(t, s, "chat_files") != 0 {
			t.Fatalf("%d objects are left", stored())
		}
	})
}

func TestChatFileQuota(t *testing.T) {
	s, alice, _, dm, _ := chatFileSetup(t, "disk")
	_, adminToken := newAdmin(t, s, "root")
	one := 1
	setCapability(t, s, adminToken, alice.user.ID, database.CapabilityFilesSend, "allow", &one)
	declare := func(size int64) (int, []byte) {
		status, raw, _, err := chatCall(s, "POST", alice.token, attachmentBase(dm.ID)+"/attachments", chatFileInput(size))
		if err != nil {
			t.Error(err)
		}
		return status, raw
	}

	// Six at once, with room for three.
	var wg sync.WaitGroup
	var mu sync.Mutex
	statuses := map[int]int{}
	for range 6 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			status, _ := declare(300 << 20)
			mu.Lock()
			statuses[status]++
			mu.Unlock()
		}()
	}
	wg.Wait()
	if statuses[201] != 3 || statuses[413] != 3 {
		t.Fatalf("statuses: %v", statuses)
	}
	files := accountFiles(t, s, alice)
	if files.UsedBytes != 900<<20 || files.LimitBytes != 1<<30 || len(files.Files) != 3 {
		t.Fatalf("account files: %+v", files)
	}
	detail := chatDecode[struct {
		FilesBytes int64 `json:"filesBytes"`
	}](t, chatDo(t, s, "GET", adminToken, "/v1/admin/users/"+alice.user.ID, nil, 200))
	if detail.FilesBytes != 900<<20 {
		t.Fatalf("the dashboard says %d", detail.FilesBytes)
	}
	if status, raw := declare(200 << 20); status != 413 || !strings.Contains(string(raw), "124 MB of 1 GB") {
		t.Fatalf("over the limit: %d %s", status, raw)
	}
	chatDo(t, s, "DELETE", alice.token, "/v1/account/files/"+files.Files[0].ID, nil, 204)
	if status, raw := declare(300 << 20); status != 201 {
		t.Fatalf("after making room: %d %s", status, raw)
	}
	// Pictures have their own limit; files do not use it up.
	t.Setenv("RAVEN_CHAT_PENDING_MB", "1")
	attachmentCreate(t, s, alice.token, dm.ID, true)

	setCapability(t, s, adminToken, alice.user.ID, database.CapabilityFilesSend, "deny", nil)
	if status, _ := declare(1); status != 403 {
		t.Fatalf("not allowed: %d", status)
	}
	setCapability(t, s, adminToken, alice.user.ID, database.CapabilityFilesSend, "allow", nil)
	if status, _ := declare(2<<30 + 1); status != 413 {
		t.Fatalf("over the size limit: %d", status)
	}
	if status, _ := declare(0); status != 422 {
		t.Fatalf("empty: %d", status)
	}
	for _, name := range []string{"", "a/b", `a\b`, "a\nb", strings.Repeat("a", 256)} {
		in := chatFileInput(1)
		in["name"] = name
		chatDo(t, s, "POST", alice.token, attachmentBase(dm.ID)+"/attachments", in, 422)
	}
	t.Setenv("RAVEN_FILES_MIN_FREE_MB", "100000000")
	if status, _ := declare(1); status != 507 {
		t.Fatalf("a full disk: %d", status)
	}
}

func TestAccountFilesCanBeDeletedAfterLeaving(t *testing.T) {
	onBothStores(t, func(t *testing.T, kind string) {
		s, alice, bob, dm, stored := chatFileSetup(t, kind)
		group := chatNewGroup(t, s, alice, "Group", bob)
		m := chatFileSent(t, s, bob, group.ID, randomBytes(300<<10))
		copied := chatForward(t, s, alice, dm.ID, 201, []string{m.ID}, nil)[0]
		file := accountFiles(t, s, bob).Files[0]
		chatDo(t, s, "DELETE", alice.token, attachmentBase(group.ID)+"/members/"+bob.user.ID, nil, 204)
		chatFileGet(t, s, bob, group.ID, m.Attachments[0].ID, "/chunks/0", 404, nil)

		after := accountFiles(t, s, bob).Files
		if len(after) != 1 || after[0].ID != file.ID || after[0].ConversationID != "" {
			t.Fatalf("after leaving: %+v", after)
		}
		chatDo(t, s, "DELETE", alice.token, "/v1/account/files/"+file.ID, nil, 404)
		stream := chatListen(s, alice)
		chatDo(t, s, "DELETE", bob.token, "/v1/account/files/"+file.ID, nil, 204)
		for range 2 {
			if event := nextChatEvent(t, stream); event.Type != "message.updated" || event.Message.DeletedAt == nil {
				t.Fatalf("event: %+v", event)
			}
		}
		drainFiles(t, s)
		if !chatMessageDeleted(t, s, m.ID) || !chatMessageDeleted(t, s, copied.ID) || stored() != 0 {
			t.Fatal("the file is still somewhere")
		}
		chatDo(t, s, "DELETE", bob.token, "/v1/account/files/"+file.ID, nil, 404)
	})
}

func TestAccountExportHoldsLargeFiles(t *testing.T) {
	onBothStores(t, func(t *testing.T, kind string) {
		s, alice, _, dm, _ := chatFileSetup(t, kind)
		body := randomBytes(11 << 20)
		m := chatFileSent(t, s, alice, dm.ID, body)
		unfinished := chatFileDeclare(t, s, alice, dm.ID, 100)
		attachmentSend(t, s, alice.token, dm.ID, []string{unfinished.ID}, 201)
		files := readExportZip(t, chatDo(t, s, "GET", alice.token, "/v1/account/export", nil, 200))
		found := 0
		for name, content := range files {
			if strings.HasPrefix(name, "files/"+m.Attachments[0].ID) && strings.HasSuffix(name, "notes.zip") && bytes.Equal(content, body) {
				found++
			}
			if strings.Contains(name, unfinished.ID) {
				t.Fatal("an unfinished file is in the export")
			}
		}
		if found != 1 {
			t.Fatalf("the file is not in the export: %v", keysOf(files))
		}
	})
}

func TestChatFileIsNamedInPreviewsAndAnnounced(t *testing.T) {
	s, alice, bob, dm, _ := chatFileSetup(t, "disk")
	m := chatFileSent(t, s, alice, dm.ID, randomBytes(10))
	last := chatFind(chatList(t, s, bob.token), dm.ID).LastMessage
	if last == nil || len(last.Attachments) != 1 || last.Attachments[0].Kind != "file" || last.Attachments[0].Name != "notes.zip" {
		t.Fatalf("preview: %+v", last)
	}
	reply := chatDecode[chatMessagePayload](t, chatReply(t, s, bob.token, dm.ID, "thanks", m.ID, 201)).Message
	if reply.ReplyTo == nil || len(reply.ReplyTo.Attachments) != 1 || reply.ReplyTo.Attachments[0].Name != "notes.zip" {
		t.Fatalf("reply: %+v", reply.ReplyTo)
	}
	if raw := string(chatDo(t, s, "GET", "", "/v1/server/properties", nil, 200)); !strings.Contains(raw, `"chunkSize":262144`) {
		t.Fatalf("not announced: %s", raw)
	}
	s.profileMedia = &memoryProfileMedia{objects: map[string]profilemedia.Object{}}
	if raw := string(chatDo(t, s, "GET", "", "/v1/server/properties", nil, 200)); strings.Contains(raw, `"chunkSize"`) {
		t.Fatalf("announced without a store for it: %s", raw)
	}
	chatDo(t, s, "POST", alice.token, attachmentBase(dm.ID)+"/attachments", chatFileInput(10), 422)
}

func TestParseByteRange(t *testing.T) {
	for header, want := range map[string]string{
		"": "0 10 false true", "bytes=0-3": "0 4 true true", "bytes=-0": "0 0 false false", "bytes=-20": "0 10 true true",
		"bytes=10-": "0 0 false false", "bytes=5-2": "0 10 false true", "bytes=0-1,3-4": "0 10 false true", "items=0-1": "0 10 false true", "bytes=a-b": "0 10 false true",
	} {
		offset, length, partial, ok := parseByteRange(header, 10)
		if got := fmt.Sprint(offset, length, partial, ok); got != want {
			t.Errorf("%q: %s, want %s", header, got, want)
		}
	}
}

var _ profilemedia.FileStore = (*profilemedia.DiskStore)(nil)

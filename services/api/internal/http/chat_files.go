package http

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/gofiber/fiber/v2"
	"raven/services/api/internal/auth"
	"raven/services/api/internal/database"
	profilemedia "raven/services/api/internal/media"
)

// Files of any type. A file is a chat attachment of kind "file" with one variant,
// chatFileVariant, whose object key names a row in chat_files. It arrives in chunks, over
// as many connections as the client likes, and its message may be sent before the last
// one: people can then download the chunks that are here while the rest arrive.

const (
	chatKindFile = "file"
	// chatFileVariant is the one variant of a file. Its key is set when the file is
	// declared, and cleared if the file is never finished.
	chatFileVariant = "original"

	chatFileUploading = "uploading"
	chatFileComplete  = "complete"
	// chatFileStopped is what an attachment says once its unfinished file is gone.
	chatFileStopped = "stopped"

	// chatFileHashHeader carries a chunk's SHA-256 in hex, both ways.
	chatFileHashHeader = "X-Chunk-SHA256"

	chatFileMaxMBDefault     = 2048
	chatFileMinFreeMBDefault = 3072
	chatFileChunkKBDefault   = 4096
	chatFileChunkKBMin       = 256
	// chatFileMaxChunkBytes is the most one chunk request may carry.
	chatFileMaxChunkBytes = 16 * 1024 * 1024
	// chatFileUnfinishedFor is how long an unfinished file waits for its next chunk.
	chatFileUnfinishedFor = 72 * time.Hour
	// chatFileMaxName is in bytes, what most file systems allow.
	chatFileMaxName = 255
)

// chatFileWait is how long a request for a chunk that is not here yet waits for it. A
// variable so tests need not wait as long.
var chatFileWait = 25 * time.Second

var (
	errChatFileInvalid     = fiber.NewError(422, "That file can’t be sent. Choose it again.")
	errChatFileEmpty       = fiber.NewError(422, "That file is empty.")
	errChatFileChunk       = fiber.NewError(422, "Part of the file arrived damaged. It will be sent again.")
	errChatFileChanged     = fiber.NewError(409, "The file changed while it was being sent.")
	errChatFileNotSending  = fiber.NewError(409, "That file is no longer being sent.")
	errChatFileIncomplete  = fiber.NewError(409, "That file is still being sent. Try again when it’s done.")
	errChatFileStoppedCopy = fiber.NewError(409, "That file was never fully sent.")
	errChatFileStore       = fiber.NewError(503, "The file couldn’t be stored. Try again.")
	errChatFileRead        = fiber.NewError(503, "The file couldn’t be loaded. Try again.")
	errChatFileDiskFull    = fiber.NewError(fiber.StatusInsufficientStorage, "This server is running out of space for files.")
	errCapabilitySendFiles = fiber.NewError(403, "Your account can’t send files.")
)

// chatFile is a row of chat_files.
type chatFile struct {
	Key        string
	UploaderID string
	Size       int64
	ChunkBytes int64
	State      string
	Hashes     string
}

func (f chatFile) layout() profilemedia.FileLayout {
	return profilemedia.FileLayout{Key: f.Key, Size: f.Size, ChunkSize: f.ChunkBytes}
}

// hash is chunk index's recorded hash once the file is complete.
func (f chatFile) hash(index int) string {
	start := index * sha256.Size * 2
	if end := start + sha256.Size*2; end <= len(f.Hashes) {
		return f.Hashes[start:end]
	}
	return ""
}

const chatFileColumns = `f.object_key, f.uploader_id, f.size_bytes, f.chunk_bytes, f.state, f.chunk_hashes`

func (f *chatFile) fields() []any {
	return []any{&f.Key, &f.UploaderID, &f.Size, &f.ChunkBytes, &f.State, &f.Hashes}
}

// chatFileStore is the store files go to, or nil when this server's store has no room for
// them.
func (s *Server) chatFileStore() profilemedia.FileStore {
	store, _ := s.profileMedia.(profilemedia.FileStore)
	return store
}

func chatFileMaxBytes() int64 {
	if limit := quotaLimit("RAVEN_FILES_MAX_MB", chatFileMaxMBDefault); limit > 0 {
		return limit << 20
	}
	return chatFileMaxMBDefault << 20
}

func chatFileChunkBytes() int64 {
	size := quotaLimit("RAVEN_FILES_CHUNK_KB", chatFileChunkKBDefault) << 10
	return max(chatFileChunkKBMin<<10, min(size, chatFileMaxChunkBytes))
}

func chatFilePrefix() string {
	if prefix := strings.Trim(strings.TrimSpace(os.Getenv("RAVEN_FILES_MEDIA_PREFIX")), "/"); prefix != "" {
		return prefix
	}
	return "chat-files"
}

// ---- Declaring ---------------------------------------------------------------

func validateChatFile(in chatAttachmentInput) error {
	if in.Source != "stored" || !validClientMessageID(in.ClientUploadID) || len(in.Variants) != 0 ||
		in.Width != nil || in.Height != nil || in.Placeholder != "" {
		return errChatFileInvalid
	}
	if in.Name == "" || len(in.Name) > chatFileMaxName || !utf8.ValidString(in.Name) || chatHasControl(in.Name, false) || strings.ContainsAny(in.Name, `/\`) {
		return fiber.NewError(422, "That file’s name can’t be used. Rename it and try again.")
	}
	if len(in.ContentType) > 255 || !utf8.ValidString(in.ContentType) || chatHasControl(in.ContentType, false) {
		return errChatFileInvalid
	}
	if in.Size <= 0 {
		return errChatFileEmpty
	}
	if limit := chatFileMaxBytes(); in.Size > limit {
		return fiber.NewError(fiber.StatusRequestEntityTooLarge, "Files on this server can be up to "+byteText(limit)+".")
	}
	return nil
}

// byteText is a size in words: "2 GB", "1.5 GB", "300 MB".
func byteText(bytes int64) string {
	if bytes >= 1<<30 {
		return strings.TrimSuffix(strconv.FormatFloat(float64(bytes)/(1<<30), 'f', 1, 64), ".0") + " GB"
	}
	if bytes >= 1<<20 {
		return strconv.FormatInt(bytes>>20, 10) + " MB"
	}
	return strconv.FormatInt((bytes+1023)>>10, 10) + " KB"
}

// chatFilesUsed is how much a person's sent files take. A file counts once, whatever
// number of messages hold it, and stops counting when the last of them goes. One that is
// still arriving counts in full.
func chatFilesUsed(q chatQuerier, userID string) (int64, error) {
	var used int64
	err := q.QueryRow(
		`SELECT COALESCE(SUM(f.size_bytes), 0) FROM chat_files f
		 WHERE f.uploader_id = ? AND EXISTS (SELECT 1 FROM chat_attachment_variants v WHERE v.object_key = f.object_key)`,
		userID,
	).Scan(&used)
	return used, err
}

// chatFileRoomTx checks the person's quota and the server's disk. The caller holds
// chatFileDeclare, so two declarations cannot both take the last of either.
func (s *Server) chatFileRoomTx(tx *database.Tx, userID string, size int64) error {
	caps, err := s.capabilitiesForUserID(tx, userID)
	if err != nil {
		return err
	}
	if !caps.SendFiles {
		return errCapabilitySendFiles
	}
	if caps.MaxFilesGB != nil {
		used, err := chatFilesUsed(tx, userID)
		if err != nil {
			return err
		}
		limit := int64(*caps.MaxFilesGB) << 30
		if used+size > limit {
			return fiber.NewError(fiber.StatusRequestEntityTooLarge,
				fmt.Sprintf("That file needs %s, and you have %s of %s left.", byteText(size), byteText(max(0, limit-used)), byteText(limit)))
		}
	}
	minimum := quotaLimit("RAVEN_FILES_MIN_FREE_MB", chatFileMinFreeMBDefault) << 20
	if minimum <= 0 {
		return nil
	}
	free, known := s.chatFileStore().FreeBytes()
	if !known {
		return nil
	}
	// Files still arriving have been promised the rest of their space.
	var promised int64
	if err := tx.QueryRow(
		`SELECT COALESCE(SUM(f.size_bytes - f.chunk_bytes * (SELECT COUNT(*) FROM chat_file_chunks c WHERE c.object_key = f.object_key)), 0)
		 FROM chat_files f WHERE f.state = ?`, chatFileUploading,
	).Scan(&promised); err != nil {
		return err
	}
	if free-max(0, promised)-size < minimum {
		return errChatFileDiskFull
	}
	return nil
}

// createChatFileTx records a file about to arrive and makes room for it in the store. If
// the transaction then fails, the caller deletes what the store made.
func (s *Server) createChatFileTx(c *fiber.Ctx, tx *database.Tx, attachmentID, userID string, size int64) (chatFile, error) {
	now := database.Now()
	name := auth.NewID()
	file := chatFile{
		Key: chatFilePrefix() + "/" + name[:2] + "/" + name, UploaderID: userID,
		Size: size, ChunkBytes: chatFileChunkBytes(), State: chatFileUploading,
	}
	if _, err := tx.Exec(
		`INSERT INTO chat_files (object_key, uploader_id, size_bytes, chunk_bytes, state, created_at, last_chunk_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		file.Key, userID, size, file.ChunkBytes, file.State, now, now,
	); err != nil {
		return file, err
	}
	// The key is set from the start: a file may be sent before it has all arrived.
	if _, err := tx.Exec(
		`INSERT INTO chat_attachment_variants (attachment_id, variant, content_type, size_bytes, object_key, uploaded_at) VALUES (?, ?, 'application/octet-stream', ?, ?, ?)`,
		attachmentID, chatFileVariant, size, file.Key, now,
	); err != nil {
		return file, err
	}
	if err := s.chatFileStore().CreateFile(c.UserContext(), file.layout()); err != nil {
		return file, errChatFileStore
	}
	return file, nil
}

// ---- Arriving ----------------------------------------------------------------

// chatFileArrivals wakes requests waiting for a chunk of a file.
type chatFileArrivals struct {
	mu      sync.Mutex
	waiting map[string]chan struct{}
}

func newChatFileArrivals() *chatFileArrivals {
	return &chatFileArrivals{waiting: map[string]chan struct{}{}}
}

// next returns a channel closed at the file's next change. Take it before looking at the
// file, so a change in between is not missed.
func (a *chatFileArrivals) next(key string) <-chan struct{} {
	a.mu.Lock()
	defer a.mu.Unlock()
	changed := a.waiting[key]
	if changed == nil {
		changed = make(chan struct{})
		a.waiting[key] = changed
	}
	return changed
}

func (a *chatFileArrivals) changed(key string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if changed := a.waiting[key]; changed != nil {
		close(changed)
		delete(a.waiting, key)
	}
}

// ownChatFile is the file behind the caller's own attachment, while they may still send
// in that conversation. A forwarded copy is not their upload.
func (s *Server) ownChatFile(c *fiber.Ctx) (chatFile, error) {
	var file chatFile
	conversation, user := c.Params("id"), currentUser(c).ID
	access, err := s.chatAccessFor(s.db, conversation, user)
	if err != nil {
		return file, err
	}
	if !access.CanSend {
		return file, access.sendError()
	}
	err = s.db.QueryRow(
		`SELECT `+chatFileColumns+` FROM chat_attachments a
		 JOIN chat_attachment_variants v ON v.attachment_id = a.id AND v.variant = ?
		 JOIN chat_files f ON f.object_key = v.object_key
		 WHERE a.id = ? AND a.conversation_id = ? AND a.uploader_id = ? AND f.uploader_id = ?`,
		chatFileVariant, c.Params("attachmentId"), conversation, user, user,
	).Scan(file.fields()...)
	if errors.Is(err, sql.ErrNoRows) {
		return file, errChatMessageGone
	}
	return file, err
}

func chatChunkIndex(c *fiber.Ctx, file chatFile) (int, error) {
	index, err := strconv.Atoi(c.Params("chunk"))
	if err != nil || index < 0 || index >= file.layout().Chunks() {
		return 0, errChatMessageGone
	}
	return index, nil
}

// storedChunkHash is the hash of a chunk that is stored, or "" for one that is not.
func (s *Server) storedChunkHash(file chatFile, index int) (string, error) {
	if file.State == chatFileComplete {
		return file.hash(index), nil
	}
	var hash string
	err := s.db.QueryRow(`SELECT sha256 FROM chat_file_chunks WHERE object_key = ? AND chunk = ?`, file.Key, index).Scan(&hash)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return hash, err
}

// putChatFileChunk stores one chunk. The same chunk again is a no-op, so a client that
// did not hear the answer just repeats it.
func (s *Server) putChatFileChunk(c *fiber.Ctx) error {
	store := s.chatFileStore()
	if store == nil {
		return errChatMessageGone
	}
	file, err := s.ownChatFile(c)
	if err != nil {
		return err
	}
	index, err := chatChunkIndex(c, file)
	if err != nil {
		return err
	}
	body := c.Body()
	sum := sha256.Sum256(body)
	hash := hex.EncodeToString(sum[:])
	if _, length := file.layout().ChunkBounds(index); int64(len(body)) != length || !strings.EqualFold(c.Get(chatFileHashHeader), hash) {
		return errChatFileChunk
	}

	// Two requests for one chunk take turns, so what is stored is what was recorded.
	unlock := s.chatFileLocks.lock(file.Key + "#" + strconv.Itoa(index))
	defer unlock()
	// Read again: the file may have been finished while this request waited its turn.
	file, err = s.chatFileByKey(file.Key)
	if errors.Is(err, sql.ErrNoRows) {
		return errChatFileNotSending
	}
	if err != nil {
		return err
	}
	known, err := s.storedChunkHash(file, index)
	if err != nil {
		return err
	}
	if known != "" && known != hash {
		return errChatFileChanged
	}
	if known == "" {
		if file.State != chatFileUploading {
			return errChatFileNotSending
		}
		if err := store.PutChunk(c.UserContext(), file.layout(), index, body); err != nil {
			return errChatFileStore
		}
		recorded, err := s.recordChatFileChunk(file.Key, index, hash)
		if err != nil {
			return err
		}
		if !recorded {
			// Deleted or stopped while the bytes were on their way. On disk they went with the
			// file. In S3 the chunk is an object of its own and would stay. It can't have been
			// finished meanwhile: that needs this chunk, whose lock is held here.
			if now, err := s.chatFileByKey(file.Key); errors.Is(err, sql.ErrNoRows) || (err == nil && now.State == chatFileStopped) {
				if err := store.DropChunk(context.Background(), file.layout(), index); err != nil {
					log.Printf("chat: drop late chunk of %s: %v", file.Key, err)
				}
			}
			return errChatFileNotSending
		}
		s.chatFileArrivals.changed(file.Key)
	}
	return s.answerChatFileProgress(c, file)
}

// recordChatFileChunk notes that a chunk is stored. It answers false when the file is no
// longer arriving.
func (s *Server) recordChatFileChunk(key string, index int, hash string) (bool, error) {
	// The update below makes chunks of one file take turns in the database. Taking turns
	// here keeps SQLite from giving up on one that waits too long.
	unlock := s.chatFileLocks.lock(key)
	defer unlock()
	tx, err := s.db.Begin()
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	result, err := tx.Exec(`UPDATE chat_files SET last_chunk_at = ? WHERE object_key = ? AND state = ?`, database.Now(), key, chatFileUploading)
	if err != nil {
		return false, err
	}
	if n, err := result.RowsAffected(); err != nil || n == 0 {
		return false, err
	}
	if _, err := tx.Exec(
		`INSERT INTO chat_file_chunks (object_key, chunk, sha256) VALUES (?, ?, ?) ON CONFLICT (object_key, chunk) DO NOTHING`, key, index, hash,
	); err != nil {
		return false, err
	}
	return true, tx.Commit()
}

func (s *Server) chatFileByKey(key string) (chatFile, error) {
	var file chatFile
	err := s.db.QueryRow(`SELECT `+chatFileColumns+` FROM chat_files f WHERE f.object_key = ?`, key).Scan(file.fields()...)
	return file, err
}

// answerChatFileProgress says how many chunks are stored, and finishes the file when that
// is all of them.
func (s *Server) answerChatFileProgress(c *fiber.Ctx, file chatFile) error {
	total := file.layout().Chunks()
	stored := total
	if file.State == chatFileUploading {
		if err := s.db.QueryRow(`SELECT COUNT(*) FROM chat_file_chunks WHERE object_key = ?`, file.Key).Scan(&stored); err != nil {
			return err
		}
		if stored == total {
			if err := s.finishChatFile(file); err != nil {
				return err
			}
			file.State = chatFileComplete
		} else if now, err := s.chatFileByKey(file.Key); err == nil && now.State == chatFileComplete {
			// Another request finished it, which clears the rows just counted.
			stored, file.State = total, chatFileComplete
		}
	}
	return c.JSON(fiber.Map{"state": file.State, "stored": stored, "chunks": total})
}

// finishChatFile marks a file whose chunks are all stored as complete and tells everyone
// who has its message. Finishing it twice is harmless.
func (s *Server) finishChatFile(file chatFile) error {
	if err := s.chatFileStore().FinishFile(context.Background(), file.layout()); err != nil {
		return errChatFileStore
	}
	_, err := s.changeChatFile(file.Key, func(tx *database.Tx) (bool, error) {
		hashes, err := stringColumnTx(tx, `SELECT sha256 FROM chat_file_chunks WHERE object_key = ? ORDER BY chunk`, file.Key)
		if err != nil {
			return false, err
		}
		if len(hashes) != file.layout().Chunks() {
			return false, nil
		}
		result, err := tx.Exec(
			`UPDATE chat_files SET state = ?, chunk_hashes = ?, completed_at = ? WHERE object_key = ? AND state = ?`,
			chatFileComplete, strings.Join(hashes, ""), database.Now(), file.Key, chatFileUploading,
		)
		if err != nil {
			return false, err
		}
		if n, err := result.RowsAffected(); err != nil || n == 0 {
			return false, err
		}
		_, err = tx.Exec(`DELETE FROM chat_file_chunks WHERE object_key = ?`, file.Key)
		return true, err
	})
	if errors.Is(err, errChatMessageGone) {
		return errChatFileNotSending
	}
	return err
}

// stopChatFile gives up on an unfinished file: its bytes are purged and its message says
// it was stopped. With idleSince set, a chunk that arrived after it keeps the file going.
func (s *Server) stopChatFile(key, idleSince string) (bool, error) {
	stopped, err := s.changeChatFile(key, func(tx *database.Tx) (bool, error) {
		query, args := `UPDATE chat_files SET state = ? WHERE object_key = ? AND state = ?`, []any{chatFileStopped, key, chatFileUploading}
		if idleSince != "" {
			query, args = query+` AND last_chunk_at < ?`, append(args, idleSince)
		}
		result, err := tx.Exec(query, args...)
		if err != nil {
			return false, err
		}
		if n, err := result.RowsAffected(); err != nil || n == 0 {
			return false, err
		}
		if _, err := tx.Exec(`UPDATE chat_attachment_variants SET object_key = NULL WHERE object_key = ?`, key); err != nil {
			return false, err
		}
		_, err = tx.Exec(`INSERT INTO chat_object_purges (object_key, queued_at) VALUES (?, ?) ON CONFLICT (object_key) DO NOTHING`, key, database.Now())
		return true, err
	})
	return stopped, err
}

// changeChatFile runs change on a file under its conversation's lock. When change answers
// true and the file's message has been sent, the message counts as changed and everyone
// who can see it is told. Only the original message can hold an unfinished file, so there
// are no copies to tell.
func (s *Server) changeChatFile(key string, change func(tx *database.Tx) (bool, error)) (bool, error) {
	var attachmentID, conversationID string
	err := s.db.QueryRow(
		`SELECT a.id, a.conversation_id FROM chat_attachment_variants v JOIN chat_attachments a ON a.id = v.attachment_id WHERE v.object_key = ? LIMIT 1`, key,
	).Scan(&attachmentID, &conversationID)
	if errors.Is(err, sql.ErrNoRows) {
		return false, errChatMessageGone
	}
	if err != nil {
		return false, err
	}
	defer s.chatFileArrivals.changed(key)
	unlock := s.chatLocks.lock(conversationID)
	defer unlock()
	tx, err := s.db.Begin()
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	if err := chatLockAttachmentConversation(tx, conversationID); err != nil {
		return false, err
	}
	changed, err := change(tx)
	if err != nil || !changed {
		return false, err
	}
	var messageID sql.NullString
	var senderID string
	access := chatAccess{ConversationID: conversationID}
	err = tx.QueryRow(
		`SELECT a.message_id, a.uploader_id, c.kind, COALESCE(c.tree_id, '') FROM chat_attachments a
		 JOIN chat_conversations c ON c.id = a.conversation_id WHERE a.id = ?`, attachmentID,
	).Scan(&messageID, &senderID, &access.Kind, &access.TreeID)
	if errors.Is(err, sql.ErrNoRows) {
		return false, errChatMessageGone
	}
	if err != nil {
		return false, err
	}
	if !messageID.Valid {
		return true, tx.Commit()
	}
	seq, err := chatNextSeq(tx, conversationID, false, database.Now())
	if err != nil {
		return false, err
	}
	if _, err := tx.Exec(`UPDATE chat_messages SET changed_seq = ? WHERE id = ?`, seq, messageID.String); err != nil {
		return false, err
	}
	recipients, err := s.chatAudience(tx, access, messageID.String)
	if err != nil {
		return false, err
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	committedAt := time.Now()
	message, err := s.loadChatMessage(s.db, conversationID, messageID.String, senderID, 0)
	if err != nil {
		log.Printf("chat: load message for file event: %v", err)
		return true, nil
	}
	message.ReplyTo = nil
	s.publishChatMessage("message.updated", message, seq, nil, recipients, committedAt)
	return true, nil
}

func (s *Server) stopChatFileUpload(c *fiber.Ctx) error {
	file, err := s.ownChatFile(c)
	if err != nil {
		return err
	}
	stopped, err := s.stopChatFile(file.Key, "")
	if err != nil {
		return err
	}
	if !stopped {
		return errChatFileNotSending
	}
	return c.SendStatus(204)
}

// getChatFile describes a file for its uploader to resume: the hash of each stored chunk,
// "" for one that is missing.
func (s *Server) getChatFile(c *fiber.Ctx) error {
	file, err := s.ownChatFile(c)
	if err != nil {
		return err
	}
	hashes := make([]string, file.layout().Chunks())
	missing := 0
	if file.State == chatFileComplete {
		for i := range hashes {
			hashes[i] = file.hash(i)
		}
	} else {
		rows, err := s.db.Query(`SELECT chunk, sha256 FROM chat_file_chunks WHERE object_key = ?`, file.Key)
		if err != nil {
			return err
		}
		defer rows.Close()
		missing = len(hashes)
		for rows.Next() {
			var index int
			var hash string
			if err := rows.Scan(&index, &hash); err != nil {
				return err
			}
			if index >= 0 && index < len(hashes) {
				hashes[index] = hash
				missing--
			}
		}
		if err := rows.Err(); err != nil {
			return err
		}
		_ = rows.Close()
		// The API stopped between the last chunk and finishing the file.
		if missing == 0 && file.State == chatFileUploading {
			if err := s.finishChatFile(file); err != nil {
				return err
			}
			file.State = chatFileComplete
		}
	}
	return c.JSON(fiber.Map{"state": file.State, "size": file.Size, "chunkSize": file.ChunkBytes, "hashes": hashes})
}

// ---- Leaving -----------------------------------------------------------------

// readableChatFile is the file behind an attachment the caller may see.
func (s *Server) readableChatFile(c *fiber.Ctx) (chatFile, error) {
	key, _, err := s.readableChatObject(c, chatFileVariant)
	if err != nil {
		return chatFile{}, err
	}
	file, err := s.chatFileByKey(key)
	if errors.Is(err, sql.ErrNoRows) {
		return file, errChatMessageGone
	}
	return file, err
}

func (s *Server) sendChatFileRange(c *fiber.Ctx, file chatFile, offset, length int64) error {
	c.Set(fiber.HeaderCacheControl, "private, no-store")
	c.Set("X-Content-Type-Options", "nosniff")
	c.Set(fiber.HeaderContentType, fiber.MIMEOctetStream)
	// The body is written after this handler returns, so it can't use the request's context.
	reader, err := s.chatFileStore().OpenRange(context.Background(), file.layout(), offset, length)
	if err != nil {
		return errChatFileRead
	}
	c.Context().SetBodyStream(reader, int(length))
	return nil
}

// getChatFileChunk sends one chunk. One that has not arrived yet is waited for; after
// chatFileWait the answer is 204, and the client asks again.
func (s *Server) getChatFileChunk(c *fiber.Ctx) error {
	if s.chatFileStore() == nil {
		return errChatMessageGone
	}
	deadline := time.NewTimer(chatFileWait)
	defer deadline.Stop()
	watching := ""
	var changed <-chan struct{}
	for {
		// Checked again after every wait: the message may be gone, or the person removed.
		file, err := s.readableChatFile(c)
		if err != nil {
			return err
		}
		index, err := chatChunkIndex(c, file)
		if err != nil {
			return err
		}
		hash, err := s.storedChunkHash(file, index)
		if err != nil {
			return err
		}
		if hash != "" {
			c.Set(chatFileHashHeader, hash)
			offset, length := file.layout().ChunkBounds(index)
			return s.sendChatFileRange(c, file, offset, length)
		}
		if watching == "" {
			// Watch, then look once more: the chunk may have landed in between.
			watching, changed = file.Key, s.chatFileArrivals.next(file.Key)
			continue
		}
		select {
		case <-changed:
			changed = s.chatFileArrivals.next(watching)
		case <-deadline.C:
			return c.SendStatus(204)
		}
	}
}

// getChatFileContent sends a complete file, or the part a Range header asks for.
func (s *Server) getChatFileContent(c *fiber.Ctx) error {
	if s.chatFileStore() == nil {
		return errChatMessageGone
	}
	file, err := s.readableChatFile(c)
	if err != nil {
		return err
	}
	if file.State != chatFileComplete {
		return errChatFileIncomplete
	}
	c.Set(fiber.HeaderAcceptRanges, "bytes")
	c.Set(fiber.HeaderContentDisposition, "attachment")
	offset, length, partial, ok := parseByteRange(c.Get(fiber.HeaderRange), file.Size)
	if !ok {
		c.Set(fiber.HeaderContentRange, fmt.Sprintf("bytes */%d", file.Size))
		return c.SendStatus(fiber.StatusRequestedRangeNotSatisfiable)
	}
	if err := s.sendChatFileRange(c, file, offset, length); err != nil {
		return err
	}
	if partial {
		c.Set(fiber.HeaderContentRange, fmt.Sprintf("bytes %d-%d/%d", offset, offset+length-1, file.Size))
		c.Status(fiber.StatusPartialContent)
	}
	return nil
}

// parseByteRange reads a Range header with one range. No header, or one it does not
// understand (several ranges, another unit), means the whole file, as RFC 9110 allows. ok
// is false when the range lies outside the file.
func parseByteRange(header string, size int64) (offset, length int64, partial, ok bool) {
	spec, isBytes := strings.CutPrefix(strings.TrimSpace(header), "bytes=")
	from, to, isRange := strings.Cut(spec, "-")
	if !isBytes || !isRange || strings.Contains(spec, ",") {
		return 0, size, false, true
	}
	from, to = strings.TrimSpace(from), strings.TrimSpace(to)
	if from == "" {
		last, err := strconv.ParseInt(to, 10, 64)
		if err != nil || last < 0 {
			return 0, size, false, true
		}
		if last == 0 {
			return 0, 0, false, false
		}
		last = min(last, size)
		return size - last, last, true, true
	}
	start, err := strconv.ParseInt(from, 10, 64)
	if err != nil || start < 0 {
		return 0, size, false, true
	}
	end := size - 1
	if to != "" {
		if end, err = strconv.ParseInt(to, 10, 64); err != nil || end < start {
			return 0, size, false, true
		}
		end = min(end, size-1)
	}
	if start >= size {
		return 0, 0, false, false
	}
	return start, end - start + 1, true, true
}

// chatFileCopyableTx refuses to copy a file that is not all here. Copies share the stored
// file, and an unfinished one can still go away. Other attachments pass.
func chatFileCopyableTx(tx *database.Tx, attachmentID string) error {
	var kind, state string
	err := tx.QueryRow(
		`SELECT a.kind, COALESCE(f.state, '') FROM chat_attachments a
		 LEFT JOIN chat_attachment_variants v ON v.attachment_id = a.id AND v.variant = ?
		 LEFT JOIN chat_files f ON f.object_key = v.object_key WHERE a.id = ?`, chatFileVariant, attachmentID,
	).Scan(&kind, &state)
	switch {
	case err != nil:
		return err
	case kind != chatKindFile || state == chatFileComplete:
		return nil
	case state == chatFileUploading:
		return errChatFileIncomplete
	default:
		return errChatFileStoppedCopy
	}
}

// ---- Upkeep ------------------------------------------------------------------

// expireChatFiles gives up on files whose next chunk has not come for
// chatFileUnfinishedFor.
func (s *Server) expireChatFiles(now time.Time) error {
	if s.chatFileStore() == nil {
		return nil
	}
	cutoff := database.Timestamp(now.Add(-chatFileUnfinishedFor))
	keys, err := s.stringColumn(`SELECT object_key FROM chat_files WHERE state = ? AND last_chunk_at < ? ORDER BY last_chunk_at LIMIT 100`, chatFileUploading, cutoff)
	if err != nil {
		return err
	}
	for _, key := range keys {
		if _, err := s.stopChatFile(key, cutoff); err != nil && !errors.Is(err, errChatMessageGone) && !errors.Is(err, errChatNotFound) {
			return err
		}
	}
	return nil
}

// purgeChatObject deletes a stored object, whether a picture or a file in chunks.
func (s *Server) purgeChatObject(key string) error {
	file, err := s.chatFileByKey(key)
	if errors.Is(err, sql.ErrNoRows) {
		return s.profileMedia.Delete(context.Background(), key)
	}
	if err != nil {
		return err
	}
	store := s.chatFileStore()
	if store == nil {
		return errors.New("this store keeps no files")
	}
	// Stopped first, so a chunk still on its way is not recorded, and is dropped again.
	if _, err := s.db.Exec(`UPDATE chat_files SET state = ? WHERE object_key = ?`, chatFileStopped, key); err != nil {
		return err
	}
	// Every way a file can go leads here, so this is where waiting downloads learn of it.
	s.chatFileArrivals.changed(key)
	if err := store.DeleteFile(context.Background(), file.layout()); err != nil {
		return err
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`DELETE FROM chat_file_chunks WHERE object_key = ?`, key); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM chat_files WHERE object_key = ?`, key); err != nil {
		return err
	}
	return tx.Commit()
}

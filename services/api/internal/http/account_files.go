package http

import (
	"database/sql"
	"errors"
	"log"
	"time"

	"github.com/gofiber/fiber/v2"
	"raven/services/api/internal/database"
)

// What a person's sent files take on the server, and deleting them, for Settings › Files.

// accountFilesPage is how many files one request lists.
const accountFilesPage = 50

// AccountFile is one file a person sent.
type AccountFile struct {
	// ID is the file's own, not an attachment's: the message it was sent in may be gone.
	ID        string `json:"id"`
	Name      string `json:"name"`
	Size      int64  `json:"size"`
	State     string `json:"state"`
	CreatedAt string `json:"createdAt"`
	// Where it was sent, when that message is still there and they can still open it.
	ConversationID string `json:"conversationId,omitempty"`
	MessageID      string `json:"messageId,omitempty"`
	Seq            int64  `json:"seq,omitempty"`
}

func (s *Server) registerAccountFileRoutes(service fiber.Router) {
	service.Get("/account/files", s.listAccountFiles)
	service.Delete("/account/files/:id", s.chatLimiter("delete", 60, time.Minute), s.deleteAccountFile)
}

// accountFileKey turns a file's public id, the last part of its key, back into the key.
func accountFileKey(id string) string {
	if len(id) < 2 {
		return ""
	}
	return chatFilePrefix() + "/" + id[:2] + "/" + id
}

func accountFileID(key string) string {
	for i := len(key) - 1; i >= 0; i-- {
		if key[i] == '/' {
			return key[i+1:]
		}
	}
	return key
}

func (s *Server) listAccountFiles(c *fiber.Ctx) error {
	user := currentUser(c)
	offset := max(0, c.QueryInt("offset"))
	caps, err := s.userCapabilities(user)
	if err != nil {
		return err
	}
	used, err := chatFilesUsed(s.db, user.ID)
	if err != nil {
		return err
	}
	rows, err := s.db.Query(
		`SELECT `+chatFileColumns+`, f.created_at FROM chat_files f
		 WHERE f.uploader_id = ? AND EXISTS (SELECT 1 FROM chat_attachment_variants v WHERE v.object_key = f.object_key)
		 ORDER BY f.size_bytes DESC, f.object_key LIMIT ? OFFSET ?`, user.ID, accountFilesPage+1, offset)
	if err != nil {
		return err
	}
	defer rows.Close()
	files, keys := []AccountFile{}, []string{}
	for rows.Next() {
		var file chatFile
		var createdAt string
		if err := rows.Scan(append(file.fields(), &createdAt)...); err != nil {
			return err
		}
		files = append(files, AccountFile{ID: accountFileID(file.Key), Size: file.Size, State: file.State, CreatedAt: createdAt})
		keys = append(keys, file.Key)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	_ = rows.Close()
	more := len(files) > accountFilesPage
	if more {
		files, keys = files[:accountFilesPage], keys[:accountFilesPage]
	}
	for i := range files {
		if err := s.placeAccountFile(&files[i], keys[i], user.ID); err != nil {
			return err
		}
	}
	answer := fiber.Map{"usedBytes": used, "allowed": caps.SendFiles, "files": files, "more": more}
	if caps.MaxFilesGB != nil {
		answer["limitBytes"] = int64(*caps.MaxFilesGB) << 30
	}
	return c.JSON(answer)
}

// placeAccountFile fills in a file's name and the message it was sent in. Where other
// people forwarded it is not said: that would show who kept it.
func (s *Server) placeAccountFile(file *AccountFile, key, userID string) error {
	var uploader, conversationID string
	var messageID sql.NullString
	var seq sql.NullInt64
	err := s.db.QueryRow(
		`SELECT a.name, a.uploader_id, a.conversation_id, a.message_id, m.seq
		 FROM chat_attachment_variants v JOIN chat_attachments a ON a.id = v.attachment_id
		 LEFT JOIN chat_messages m ON m.id = a.message_id
		 WHERE v.object_key = ?
		 ORDER BY CASE WHEN a.uploader_id = ? THEN 0 ELSE 1 END, a.created_at, a.id LIMIT 1`, key, userID,
	).Scan(&file.Name, &uploader, &conversationID, &messageID, &seq)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil || uploader != userID || !messageID.Valid || !seq.Valid {
		return err
	}
	access, err := s.chatAccessFor(s.db, conversationID, userID)
	var expected *fiber.Error
	if errors.As(err, &expected) {
		return nil
	}
	if err != nil || seq.Int64 < access.VisibleFromSeq {
		return err
	}
	if hidden, err := chatMessageHiddenBy(s.db, messageID.String, userID); err != nil || hidden {
		return err
	}
	file.ConversationID, file.MessageID, file.Seq = conversationID, messageID.String, seq.Int64
	return nil
}

// deleteAccountFile erases every message that holds one of the caller's files, the way
// "delete for everyone" does. It works after they have left the conversation: the file is
// theirs and counts for them.
func (s *Server) deleteAccountFile(c *fiber.Ctx) error {
	user := currentUser(c)
	key := accountFileKey(c.Params("id"))
	file, err := s.chatFileByKey(key)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && file.UploaderID != user.ID) {
		return fiber.NewError(404, "That file is already gone.")
	}
	if err != nil {
		return err
	}
	for attempt := 1; ; attempt++ {
		err := s.eraseChatFileOnce(key, user.ID, attempt < chatDeleteAttempts)
		if errors.Is(err, errChatCopiesMoved) {
			continue
		}
		if err != nil {
			return err
		}
		return c.SendStatus(204)
	}
}

// eraseChatFileOnce is one attempt. As in deleteChatMessageForEveryone, a message that
// appears in a conversation not locked here starts it again, unless strict is off.
func (s *Server) eraseChatFileOnce(key, userID string, strict bool) error {
	const holding = ` FROM chat_attachment_variants v JOIN chat_attachments a ON a.id = v.attachment_id WHERE v.object_key = ?`
	conversations, err := s.stringColumn(`SELECT DISTINCT a.conversation_id`+holding, key)
	if err != nil {
		return err
	}
	locked := map[string]bool{}
	ordered := chatSortedUnique(conversations...)
	for _, id := range ordered {
		defer s.chatLocks.lock(id)()
		locked[id] = true
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, id := range ordered {
		if _, err := tx.Exec(`UPDATE chat_conversations SET last_seq = last_seq WHERE id = ?`, id); err != nil {
			return err
		}
	}
	rows, err := tx.Query(
		`SELECT m.id, m.conversation_id, m.sender_id, c.kind, COALESCE(c.tree_id, '')
		 FROM chat_messages m JOIN chat_conversations c ON c.id = m.conversation_id
		 WHERE m.deleted_at IS NULL AND m.id IN (SELECT a.message_id`+holding+`)
		 ORDER BY m.conversation_id, m.seq`, key)
	if err != nil {
		return err
	}
	type holder struct {
		id, senderID string
		access       chatAccess
	}
	var holders []holder
	for rows.Next() {
		var item holder
		if err := rows.Scan(&item.id, &item.access.ConversationID, &item.senderID, &item.access.Kind, &item.access.TreeID); err != nil {
			rows.Close()
			return err
		}
		holders = append(holders, item)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}
	now := database.Now()
	var publishes []pendingChatPublish
	for _, item := range holders {
		if strict && !locked[item.access.ConversationID] {
			return errChatCopiesMoved
		}
		seq, err := chatNextSeq(tx, item.access.ConversationID, false, now)
		if err != nil {
			return err
		}
		recipients, err := s.chatEraseMessageTx(tx, item.access, item.id, userID, seq, now)
		if err != nil {
			return err
		}
		publishes = append(publishes, func(committedAt time.Time) {
			message, err := s.loadChatMessage(s.db, item.access.ConversationID, item.id, item.senderID, 0)
			if err != nil {
				log.Printf("chat: load message erased with its file: %v", err)
				return
			}
			s.publishChatMessage("message.updated", message, seq, nil, recipients, committedAt)
		})
	}
	// Declared but not sent.
	if err := chatQueuePurgesTx(tx, `message_id IS NULL AND id IN (SELECT attachment_id FROM chat_attachment_variants WHERE object_key = ?)`, key); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	committedAt := time.Now()
	for _, publish := range publishes {
		publish(committedAt)
	}
	return nil
}

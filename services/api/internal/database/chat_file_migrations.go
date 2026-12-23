package database

// chatFileStatements adds files of any type to chat. A file is a chat attachment of kind
// "file" with one variant, "original", whose object key names a row here. Copies of the
// message share that key, so a file is stored, and counted for its uploader, once.
// docs/chat.md explains the model.
//
// The SQL text is part of the migration's checksum: once a database has applied it, any
// change to these strings, whitespace included, stops the API from starting.
func chatFileStatements() []string {
	return []string{
		// uploader_id is who sent the file first; a forwarded copy's attachment row names
		// the forwarder instead. chunk_hashes is filled when the file is complete: the hex
		// SHA-256 of each chunk, in order, with nothing between them.
		`CREATE TABLE IF NOT EXISTS chat_files (
 object_key TEXT PRIMARY KEY,
 uploader_id TEXT NOT NULL,
 size_bytes BIGINT NOT NULL, chunk_bytes BIGINT NOT NULL,
 state TEXT NOT NULL,
 chunk_hashes TEXT NOT NULL DEFAULT '',
 created_at TEXT NOT NULL, last_chunk_at TEXT NOT NULL, completed_at TEXT
 )`,
		`CREATE INDEX IF NOT EXISTS idx_chat_files_uploader ON chat_files(uploader_id)`,
		`CREATE INDEX IF NOT EXISTS idx_chat_files_state ON chat_files(state, last_chunk_at)`,
		// The chunks stored so far. Rows live only while the file is being sent.
		`CREATE TABLE IF NOT EXISTS chat_file_chunks (
 object_key TEXT NOT NULL REFERENCES chat_files(object_key) ON DELETE CASCADE,
 chunk INTEGER NOT NULL, sha256 TEXT NOT NULL,
 PRIMARY KEY (object_key, chunk)
 )`,
		`CREATE INDEX IF NOT EXISTS idx_chat_attachment_variants_object ON chat_attachment_variants(object_key)`,
		// Five gigabytes of sent files each, until an administrator says otherwise.
		`INSERT INTO server_capability_defaults (capability, allowed, limit_value, updated_at)
 VALUES ('` + CapabilityFilesSend + `', TRUE, 5, '2026-12-23T00:00:00Z') ON CONFLICT(capability) DO NOTHING`,
	}
}

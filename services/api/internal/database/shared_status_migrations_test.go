package database

import (
	"path/filepath"
	"testing"
)

func TestSharedStatusMigrationStartsWithSpacesOff(t *testing.T) {
	path := filepath.Join(t.TempDir(), "raven.db")
	db, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, statement := range []string{
		`DROP TABLE user_status`,
		`ALTER TABLE tree_members DROP COLUMN share_status`,
		`ALTER TABLE tree_members DROP COLUMN share_activity`,
		`DELETE FROM schema_migrations WHERE version = '2026112801_shared_status'`,
		`INSERT INTO users (id, username, password_hash, role, created_at, updated_at) VALUES ('u', 'u', 'x', 'user', '', '')`,
		`INSERT INTO trees (id, name, description, join_policy, visibility, creator_user_id, status, created_at, updated_at) VALUES ('t', 'T', '', 'request', 'private', 'u', 'active', '', '')`,
		`INSERT INTO tree_members (tree_id, user_id, role, state, joined_at, created_at, updated_at) VALUES ('t', 'u', 'owner', 'joined', '', '', '')`,
	} {
		if _, err := db.Exec(statement); err != nil {
			t.Fatal(statement, err)
		}
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	db, err = Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var shareStatus, shareActivity bool
	if err := db.QueryRow(`SELECT share_status, share_activity FROM tree_members WHERE tree_id = 't' AND user_id = 'u'`).Scan(&shareStatus, &shareActivity); err != nil {
		t.Fatal(err)
	}
	if shareStatus || shareActivity {
		t.Fatal("an existing member should share neither their status nor their activity with the space")
	}
	if _, err := db.Exec(`INSERT INTO user_status (user_id, text, updated_at) VALUES ('u', 'hi', '')`); err != nil {
		t.Fatal(err)
	}
}

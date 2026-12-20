package database

// sharedStatusStatements adds the status line people may share and the per-space choice
// of who sees it. A row holds only the current status: nothing keeps earlier ones.
// activity_session_id and activity_at are the sign-in that reported the activity and when
// it last did, so one left behind can be told apart and dropped.
// share_status (the line) and share_activity (what they are using) start off in every
// space, so nothing of anyone's status reaches a space they did not pick.
func sharedStatusStatements() []string {
	return []string{
		`CREATE TABLE IF NOT EXISTS user_status (
			user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
			text TEXT NOT NULL DEFAULT '',
			emoji TEXT NOT NULL DEFAULT '',
			clears_at TEXT NULL,
			activity_kind TEXT NOT NULL DEFAULT '',
			activity_name TEXT NOT NULL DEFAULT '',
			activity_session_id TEXT NOT NULL DEFAULT '',
			activity_at TEXT NOT NULL DEFAULT '',
			updated_at TEXT NOT NULL
		)`,
		`ALTER TABLE tree_members ADD COLUMN share_status BOOLEAN NOT NULL DEFAULT FALSE`,
		`ALTER TABLE tree_members ADD COLUMN share_activity BOOLEAN NOT NULL DEFAULT FALSE`,
	}
}

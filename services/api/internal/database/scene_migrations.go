package database

// sceneStatements lets a room be drawn as a scene, where people take a place. A nest names
// one built-in scene, or none. A place is temporary session state like the raised hand: it
// is cleared when the person leaves, so nothing records where anyone sat. The index lets
// only one person hold a place in a call at a time.
func sceneStatements() []string {
	return []string{
		`ALTER TABLE nests ADD COLUMN scene TEXT`,
		`ALTER TABLE session_participants ADD COLUMN place TEXT`,
		`CREATE UNIQUE INDEX session_participants_place ON session_participants(session_id, place) WHERE left_at IS NULL AND place IS NOT NULL`,
	}
}

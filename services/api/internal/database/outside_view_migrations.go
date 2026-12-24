package database

// The default shows names, with every media signal off.
func outsideViewStatements() []string {
	return []string{
		`ALTER TABLE nests ADD COLUMN outside_view INTEGER NOT NULL DEFAULT 1 CHECK (outside_view BETWEEN 0 AND 31)`,
		`ALTER TABLE nests ADD COLUMN outside_pending INTEGER CHECK (outside_pending BETWEEN 0 AND 31)`,
	}
}
